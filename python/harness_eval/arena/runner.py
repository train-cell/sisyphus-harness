"""The runner (plan §11.3, card M0.4 item 3): every cell of a run, in a journal, resumable.

The journal `attempts.jsonl` is the record of the run. Its first line is a header with everything
that must stay the same: the suite, the judge, the arms with their commands, the settings, the
prices and the computer. A later run with other values is refused. A run that was stopped at any
point goes on from its journal: the attempt that was open is stopped, kept as `crashed` with
`interrupted`, and its cell runs again under a new number.
"""

from __future__ import annotations

import contextlib
import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena import accounting
from harness_eval.arena.adapters import Arm
from harness_eval.arena.attempt import Run, run_attempt
from harness_eval.arena.bounded import MIN_FREE_BYTES, disk_is_low
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import EVIDENCE
from harness_eval.arena.gate import check_gate
from harness_eval.arena.guard import Guard
from harness_eval.arena.isolate import (
    check_layout,
    clean_path,
    close_run_folder,
    open_run_folder,
    run_folder_of,
)
from harness_eval.arena.journal import HEAD, JOURNAL, Journal, locked, write_atomically
from harness_eval.arena.plan import Cell, RunLabels, RunSettings, plan_cells
from harness_eval.arena.preflight import check_judge, check_tools
from harness_eval.arena.record import arena_runs, identity, new_run, utc_now
from harness_eval.arena.resume import State, check_evidence, close_open_attempt, read_state
from harness_eval.arena.task import Suite
from harness_eval.usage import PriceTable

REPORT = "report.json"
RUNS = "arena-runs.json"


class RunStoppedError(ArenaError):
    """The run stopped after it had begun. What it did until then is in the journal."""


@dataclass(frozen=True)
class RunSummary:
    """`warnings` say what a reader of the numbers must know, although the report is valid."""

    attempts_run: int
    attempts_total: int
    valid: bool
    report: Path
    journal: dict[str, Any]
    warnings: tuple[str, ...] = ()


def run_suite(
    suite: Suite,
    arms: Sequence[Arm],
    *,
    out: Path,
    settings: RunSettings,
    allow_live: frozenset[str],
    tmp_base: Path,
    host_env: Mapping[str, str],
    labels: RunLabels | None = None,
    prices: PriceTable | None = None,
    watch: tuple[Path, ...] = (),
    tell: Callable[[str], None] | None = None,
) -> RunSummary:
    """Run every cell that has no completed attempt, then write the report of all attempts.

    No journal is written when the run is refused. One runner at a time works in `out`. `tell` gets
    what the user should know before the first attempt starts, such as a missing sandbox."""
    if not arms or len({arm.name for arm in arms}) != len(arms):
        raise ArenaError("ERR_ARM_DUPLICATE", "a run needs arms with different names")
    check_gate(arms, allow_live, clean_path(host_env.get("PATH", "")))
    out, tmp_base = out.resolve(), tmp_base.resolve()
    check_layout(suite.root, out, tmp_base)
    check_tools()
    labels = labels or RunLabels(suite.root.name)
    guard = Guard(suite)
    same = identity(suite, arms, settings, labels, prices, guard.code_sha256, guard.python_sha256)
    cells = plan_cells(suite.tasks, arms, settings)
    with locked(out):
        journal = Journal(out)
        state = _read(journal, out, same, cells)
        if state is not None:
            _close(journal, out, folder_of(journal), state, settings.grace_s)
        if state is None or len(state.done) < len(cells) * len(arms):
            for text in check_judge(suite, out, tmp_base, host_env, settings.grace_s):
                if tell is not None:
                    tell(text)
        if state is None:
            journal.append("header", identity=same, run=new_run(arms, tmp_base))
            state = State()
        folder = folder_of(journal)
        open_run_folder(folder)
        run = Run(
            settings=settings,
            out=out,
            journal=journal,
            run_folder=folder,
            tmp_base=folder.parent,
            host_env=host_env,
            watch=tuple(path.resolve() for path in watch),
            guard=guard,
            prices=prices,
        )
        ended = False
        try:
            made = _run_cells(run, cells, state)
            ended = True
        finally:
            if not ended:
                # Ctrl-C, or a full disk. The arm is stopped already; close its attempt too, as
                # far as that is possible now. The next start of this run does the rest.
                with contextlib.suppress(OSError, ArenaError):
                    journal = Journal(out)
                    journal.load()
                    state = read_state(journal.lines[1:], _keys(cells))
                    _close(journal, out, folder, state, 0)
        state = read_state(journal.lines[1:], _keys(cells))
        _close(journal, out, folder, state, 0)
        return write_report(out, journal, state, made, len(cells) * len(arms))


def folder_of(journal: Journal) -> Path:
    """The temporary folder of the run that this journal belongs to."""
    info = journal.lines[0]["run"]
    return run_folder_of(Path(info["tmp_base"]), info["token"])


def _close(journal: Journal, out: Path, folder: Path, state: State, grace_s: float) -> None:
    """End the attempt that was left open, and remove the folder of the run."""
    close_open_attempt(journal, out, folder, state, grace_s)
    place = close_run_folder(folder)
    if place is not None and state.attempts:
        state.kept_folders.append(place)
        journal.append("aside", attempt=max(state.attempts), path=place)


def _keys(cells: Sequence[Cell]) -> set[tuple[str, int, str]]:
    return {(cell.task.spec.id, cell.repetition, arm.name) for cell in cells for arm in cell.order}


def _read(
    journal: Journal, out: Path, same: Mapping[str, Any], cells: Sequence[Cell]
) -> State | None:
    """The state of an earlier run in this folder, or None when the folder holds no run."""
    journal.load()
    if not journal.lines:
        if any((out / name).exists() for name in (HEAD, EVIDENCE, REPORT)):
            raise ArenaError(
                "ERR_JOURNAL_CHANGED", f"this folder holds results, but {JOURNAL} is gone or empty"
            )
        return None
    header = journal.lines[0]
    if header.get("event") != "header" or header.get("identity") != json.loads(json.dumps(same)):
        raise ArenaError(
            "ERR_RUN_MISMATCH",
            "this folder holds a run with other "
            f"{', '.join(_differences(header.get('identity'), same)) or 'values'}; "
            "use a new folder",
        )
    state = read_state(journal.lines[1:], _keys(cells))
    if state.invalid:
        raise ArenaError("ERR_RUN_INVALID", f"this run was stopped as invalid: {state.invalid[0]}")
    check_evidence(out, state)
    return state


def _differences(old: object, new: Mapping[str, Any]) -> list[str]:
    if not isinstance(old, dict):
        return []
    now = json.loads(json.dumps(new))
    return sorted(name for name in set(old) | set(now) if old.get(name) != now.get(name))


def _run_cells(run: Run, cells: Sequence[Cell], state: State) -> int:
    made = 0
    number = state.next_number
    for cell in cells:
        for arm in cell.order:
            if (cell.task.spec.id, cell.repetition, arm.name) in state.done:
                continue
            problem = run.guard.problem()
            broken = [problem] if problem is not None else []
            if not broken:
                if disk_is_low(run.run_folder) or disk_is_low(run.out):
                    raise RunStoppedError(
                        "ERR_DISK_LOW",
                        f"less than {MIN_FREE_BYTES >> 20} MiB are free; make room and run the "
                        "same command again",
                    )
                broken = run_attempt(run, number, cell.task, cell.repetition, arm)
                number += 1
                made += 1
            if broken:
                run.journal.append("invalid", reason=broken[0], utc=utc_now())
                return made
    return made


def write_report(out: Path, journal: Journal, state: State, made: int, planned: int) -> RunSummary:
    """Write the report and the `ArenaRun` records of every attempt in the journal."""
    attempts = state.ordered()
    complete = len(state.done) == planned
    ungraded = [item.record.attempt for item in attempts if item.ungraded]
    reasons = list(state.invalid)
    if ungraded:
        reasons.append(f"ERR_GRADER: attempts {ungraded} have no verdict; grade them again")
    if not complete:
        reasons.append(f"{planned - len(state.done)} of {planned} attempts were not made")
    groups = accounting.report(attempts).to_json()["groups"]
    warnings = accounting.isolation_warnings(attempts)
    data = {
        "valid": not reasons,
        "invalid_reasons": reasons,
        "warnings": warnings,
        "attempts": len(attempts),
        "interrupted": sum(1 for item in attempts if item.interrupted),
        "ungraded_attempts": ungraded,
        "regraded_attempts": sorted(state.grades),
        "kept_folders": state.kept_folders,
        "journal": journal.head,
        "groups": groups,
    }
    finished = journal.lines[-1].get("utc") if complete else None
    records = arena_runs(journal.lines[0], attempts, groups, finished)
    write_atomically(out / RUNS, _pretty(records))
    write_atomically(out / REPORT, _pretty(data))
    return RunSummary(made, len(attempts), not reasons, out / REPORT, journal.head, tuple(warnings))


def _pretty(data: object) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
