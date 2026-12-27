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
from harness_eval.arena.attempt import Ended, Run, run_attempt
from harness_eval.arena.bounded import MIN_FREE_BYTES, disk_is_low
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import EVIDENCE
from harness_eval.arena.gate import check_gate
from harness_eval.arena.guard import Guard
from harness_eval.arena.isolate import RunPlace, check_layout, clean_path
from harness_eval.arena.journal import HEAD, JOURNAL, Journal, locked, write_atomically
from harness_eval.arena.plan import Cell, RunLabels, RunSettings, plan_cells
from harness_eval.arena.preflight import changed_program, check_arms, check_judge, check_tools
from harness_eval.arena.record import arena_runs, identity, new_run, utc_now
from harness_eval.arena.resume import (
    State,
    Unstarted,
    check_evidence,
    close_open_attempt,
    read_state,
)
from harness_eval.arena.surroundings import Surroundings
from harness_eval.arena.task import Suite
from harness_eval.usage import PriceTable

REPORT = "report.json"
RUNS = "arena-runs.json"
# An attempt that could not be made is tried so often, and so many empty cells in a row end the run.
TRIES, MAX_EMPTY = 2, 3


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
    began: Callable[[Mapping[str, Any]], None] | None = None,
    stops: Callable[[], str | None] | None = None,
) -> RunSummary:
    """Run every cell that has no completed attempt, then write the report of all attempts.

    No journal is written when the run is refused. One runner at a time works in `out`. `tell` gets
    what the user should know before the first attempt starts, such as a missing sandbox. `began`
    gets the header of the journal before that too, also when the run goes on: whoever keeps a
    register writes the run down there, so a run that somebody keeps back is seen. `stops` is asked
    before each attempt. A reason stops the run, and the same call goes on with it later."""
    if not arms or len({arm.name for arm in arms}) != len(arms):
        raise ArenaError("ERR_ARM_DUPLICATE", "a run needs arms with different names")
    check_gate(arms, allow_live, clean_path(host_env.get("PATH", "")))
    out, tmp_base = out.resolve(), tmp_base.resolve()
    check_layout(suite.root, out, tmp_base)
    check_tools()
    labels = labels or RunLabels(suite.root.name)
    guard = Guard(suite)
    cells = plan_cells(suite.tasks, arms, settings)
    with locked(out):
        programs = check_arms(arms, out, tmp_base, host_env, settings.grace_s)
        same = identity(
            suite,
            arms,
            settings,
            labels,
            prices,
            guard.code_sha256,
            guard.python_sha256,
            programs,
        )
        journal = Journal(out)
        state = _read(journal, out, same, cells)
        if state is not None:
            check_layout(suite.root, out, place_of(journal).base)
            _close(journal, out, state, settings.grace_s)
        around = Surroundings(out, journal, guard, tuple(path.resolve() for path in watch))
        if state is None or len(state.done) < len(cells) * len(arms):
            around.check_readable()
            # The judge would be stopped on a full disk, and that would look like a missing tool.
            _check_room(tmp_base, out)
            for text in check_judge(suite, out, tmp_base, host_env, settings.grace_s):
                if tell is not None:
                    tell(text)
        if state is None:
            journal.append("header", identity=same, run=new_run(arms, tmp_base))
            state = State()
        if began is not None:
            began(journal.lines[0])
        before = len(state.attempts)
        run = Run(
            settings=settings,
            out=out,
            place=place_of(journal),
            around=around,
            host_env=host_env,
            prices=prices,
            stops=stops,
            changed=lambda: changed_program(
                arms, programs, out, tmp_base, host_env, settings.grace_s
            ),
        )
        ended = False
        stopped: RunStoppedError | None = None
        try:
            _run_cells(run, cells, state)
            ended = True
        except RunStoppedError as error:
            stopped, ended = error, True
        finally:
            if not ended:
                # Ctrl-C, or a full disk. The arm is stopped already; close its attempt too, as
                # far as that is possible now. The next start of this run does the rest.
                with contextlib.suppress(OSError, ArenaError):
                    journal = Journal(out)
                    journal.load()
                    state = read_state(journal.lines[1:], _keys(cells))
                    _close(journal, out, state, 0)
        state = read_state(journal.lines[1:], _keys(cells))
        _close(journal, out, state, 0)
        made, planned = len(state.attempts) - before, len(cells) * len(arms)
        if stopped is not None:
            # The report says why cells are empty. On a full disk there may be no room for it.
            with contextlib.suppress(OSError, ArenaError):
                write_report(out, journal, state, made, planned)
            raise stopped
        return write_report(out, journal, state, made, planned)


def place_of(journal: Journal) -> RunPlace:
    """Where the run that this journal belongs to makes its attempts."""
    info = journal.lines[0]["run"]
    return RunPlace(Path(info["tmp_base"]), info["token"])


def _close(journal: Journal, out: Path, state: State, grace_s: float) -> None:
    """End the attempt that was left open, and remove the folder of the run."""
    place = place_of(journal)
    close_open_attempt(journal, out, place.mark, state, grace_s)
    for kept in place.close():
        state.kept_folders.append(kept)
        if state.attempts:
            journal.append("aside", attempt=max(state.attempts), path=kept)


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


def _run_cells(run: Run, cells: Sequence[Cell], state: State) -> None:
    """Fill every empty cell. An attempt that says nothing about its arm is made once more. When
    that fails too, the next cell has its turn and this one stays empty. When one cell after the
    other stays empty, the machine is the reason, and the run stops."""
    first = number = state.next_number
    empty = 0
    for cell in cells:
        for arm in cell.order:
            if (cell.task.spec.id, cell.repetition, arm.name) in state.done:
                continue
            for _ in range(TRIES):
                noticed = run.around.ground.mend()
                ended = Ended(_problems(run))
                if not ended.broken:
                    ended = run_attempt(run, number, cell.task, cell.repetition, arm, noticed)
                    number += ended.started
                if ended.broken:
                    run.journal.append("invalid", reason=ended.broken[0], utc=utc_now())
                    return
                if not ended.again:
                    break
            empty = empty + 1 if ended.again else 0
            if empty == MAX_EMPTY:
                raise RunStoppedError(
                    "ERR_NOTHING_RUNS",
                    f"{MAX_EMPTY} attempts one after the other could not be made: {ended.again}; "
                    "repair the cause and run the same command again",
                )
    if number > first and (problem := _other_program(run)) is not None:
        run.journal.append("invalid", reason=problem, utc=utc_now())


def _problems(run: Run) -> tuple[str, ...]:
    """Why no attempt may be made any more. Raises when the run can go on later."""
    problem = run.around.guard.problem()
    if problem is not None:
        return (problem,)
    _check_room(run.place.base, run.out)
    if (problem := _other_program(run)) is not None:
        return (problem,)
    if run.stops is not None and (reason := run.stops()):
        raise RunStoppedError("ERR_RUN_STOPPED", reason)
    return ()


def _other_program(run: Run) -> str | None:
    """Why the attempts of an arm would be of two programs. A program that cannot say now which one
    it is stops the run: when it is built again, the same command goes on."""
    try:
        return None if run.changed is None else run.changed()
    except ArenaError as error:
        raise RunStoppedError(error.code, error.message) from error


def _check_room(*folders: Path) -> None:
    if any(map(disk_is_low, folders)):
        raise RunStoppedError(
            "ERR_DISK_LOW",
            f"less than {MIN_FREE_BYTES >> 20} MiB are free; make room and run the same command "
            "again",
        )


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
        last = {item.cell: item.reason for item in state.unstarted if item.cell not in state.done}
        reasons += [
            f"ERR_NOT_STARTED: {arm} on {task}: {why}" for (task, _, arm), why in last.items()
        ]
    found = accounting.report(attempts)
    groups = found.to_json()["groups"]
    warnings = [*accounting.isolation_warnings(attempts), *found.warnings]
    if complete and state.unstarted:
        warnings.append(
            f"ERR_NOT_STARTED: {len(state.unstarted)} times an attempt could not start because of "
            "us or of the machine; each was made again, see not_started"
        )
    data = {
        "valid": not reasons,
        "invalid_reasons": reasons,
        "warnings": warnings,
        "attempts": len(attempts),
        "interrupted": sum(1 for item in attempts if item.interrupted),
        "ungraded_attempts": ungraded,
        "regraded_attempts": sorted(state.grades),
        "not_started": [_unstarted_json(item) for item in state.unstarted],
        "kept_folders": state.kept_folders,
        "journal": journal.head,
        "groups": groups,
    }
    finished = journal.lines[-1].get("utc") if complete else None
    records = arena_runs(journal.lines[0], attempts, groups, finished)
    write_atomically(out / RUNS, _pretty(records))
    write_atomically(out / REPORT, _pretty(data))
    return RunSummary(made, len(attempts), not reasons, out / REPORT, journal.head, tuple(warnings))


def _unstarted_json(item: Unstarted) -> dict[str, Any]:
    task, repetition, arm = item.cell
    return {"task": task, "repetition": repetition, "arm": arm, "reason": item.reason}


def _pretty(data: object) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
