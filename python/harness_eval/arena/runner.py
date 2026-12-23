"""The runner (plan §11.3, card M0.4 item 3).

Each (task, repetition, arm) cell is one attempt. The arms are shuffled once by the seed; each
cell then starts the rotation at (task index + repetition) mod number of arms, so every arm takes
every position equally often and the same settings give the same order.

The journal `attempts.jsonl` is the record of the run. Its first line is a header: the suite
digest, the arm versions and the settings. A later run with other values is refused. Each attempt
writes a start line before it begins, a pid line when its process group exists, and an end line
with the outcome. A run killed at any point is resumed from the journal: an attempt with a start
line and no end line is stopped if its group is known, kept as `crashed` with `interrupted`, and
its cell runs again under a new attempt number.
"""

from __future__ import annotations

import hashlib
import json
import os
import random
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from harness_protocol.arena_run_generated import ArenaAttempt, AttemptOutcome
from harness_protocol.decode import decode, encode_named
from harness_protocol.run_generated import Usage

from harness_eval.arena import accounting
from harness_eval.arena.adapters import NOT_PERMITTED, Arm, unknown_usage
from harness_eval.arena.isolate import (
    AttemptFolders,
    RunResult,
    build_env,
    changed_outside,
    isolated_attempt,
    place_grader,
    prepare_workspace,
    run_bounded,
    snapshot,
    stop_orphan,
)
from harness_eval.arena.task import ArenaError, Suite, Task

JOURNAL = "attempts.jsonl"
EVIDENCE = "evidence"
REPORT = "report.json"
DEFAULT_SEED = 1
DEFAULT_GRACE_S = 5.0
DEFAULT_OUTPUT_LIMIT = 1 << 20
MIN_OUTPUT_LIMIT = 1024
INTERRUPTED = "interrupted: the runner stopped during this attempt; the attempt is kept as crashed"


@dataclass(frozen=True)
class RunSettings:
    seed: int = DEFAULT_SEED
    repeat: int = 1
    grace_s: float = DEFAULT_GRACE_S
    output_limit: int = DEFAULT_OUTPUT_LIMIT

    def __post_init__(self) -> None:
        if self.repeat < 1 or self.grace_s < 0 or self.output_limit < MIN_OUTPUT_LIMIT:
            raise ArenaError(
                "ERR_SETTINGS",
                "repeat must be at least 1, grace must not be negative, "
                "the output limit must be at least 1 KiB",
            )

    def as_json(self) -> dict[str, Any]:
        return {
            "seed": self.seed,
            "repeat": self.repeat,
            "grace_s": self.grace_s,
            "output_limit": self.output_limit,
        }


@dataclass(frozen=True)
class Cell:
    task: Task
    repetition: int
    order: tuple[Arm, ...]


@dataclass(frozen=True)
class RunSummary:
    attempts_run: int
    attempts_total: int
    report: Path


@dataclass
class _State:
    done: set[tuple[str, int, str]] = field(default_factory=set)
    attempts: list[tuple[int, str, ArenaAttempt]] = field(default_factory=list)
    next_number: int = 1


@dataclass(frozen=True)
class _Context:
    settings: RunSettings
    out: Path
    journal: Path
    tmp_base: Path
    host_env: Mapping[str, str]
    watch: tuple[Path, ...]


def check_gate(arms: list[Arm], allow_live: frozenset[str]) -> None:
    """A foreign arm starts another agent's program. It runs only when its name is given with
    --allow-live and it states a permitted route. Nothing else turns it on."""
    for arm in arms:
        if not arm.foreign:
            continue
        if arm.name not in allow_live:
            raise ArenaError(
                "ERR_LIVE_NOT_ALLOWED",
                f"arm {arm.name} starts a foreign program; it runs only with --allow-live "
                f"{arm.name}",
            )
        if arm.permitted_route in (None, NOT_PERMITTED):
            raise ArenaError(
                "ERR_ROUTE_NOT_PERMITTED",
                f"arm {arm.name} has no permitted route ({NOT_PERMITTED}); see the arena guide",
            )


def plan_cells(tasks: tuple[Task, ...], arms: list[Arm], settings: RunSettings) -> list[Cell]:
    base = list(arms)
    random.Random(f"{settings.seed}").shuffle(base)
    cells: list[Cell] = []
    for index, task in enumerate(tasks):
        for repetition in range(settings.repeat):
            start = (index + repetition) % len(base)
            order = base[start:] + base[:start]
            cells.append(Cell(task, repetition, tuple(order)))
    return cells


def run_suite(
    suite: Suite,
    arms: list[Arm],
    *,
    out: Path,
    settings: RunSettings,
    allow_live: frozenset[str],
    watch: tuple[Path, ...],
    tmp_base: Path,
    host_env: Mapping[str, str],
) -> RunSummary:
    """Run every cell that has no completed attempt, then write the report of all attempts."""
    check_gate(arms, allow_live)
    out.mkdir(parents=True, exist_ok=True)
    journal = (out / JOURNAL).resolve()
    header = _header(suite, arms, settings)
    state = _resume(journal, header, settings.grace_s)
    context = _Context(
        settings=settings,
        out=out.resolve(),
        journal=journal,
        tmp_base=tmp_base,
        host_env=host_env,
        watch=tuple(path.resolve() for path in watch),
    )
    attempts_run = 0
    for cell in plan_cells(suite.tasks, arms, settings):
        for arm in cell.order:
            if (cell.task.spec.id, cell.repetition, arm.name) in state.done:
                continue
            number = state.next_number
            state.next_number += 1
            record = _attempt(context, number, cell, arm)
            state.attempts.append((number, arm.name, record))
            attempts_run += 1
    ordered = sorted(state.attempts, key=lambda item: item[0])
    report = accounting.report([(arm, record) for _, arm, record in ordered])
    report_path = out / REPORT
    report_path.write_text(
        json.dumps(report.to_json(), ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return RunSummary(attempts_run, len(ordered), report_path)


def _header(suite: Suite, arms: list[Arm], settings: RunSettings) -> dict[str, Any]:
    return {
        "event": "header",
        "suite_sha256": suite.digest,
        "arms": {
            arm.name: {
                "version": arm.version,
                "adapter": arm.adapter.name,
                "version_command": arm.adapter.version_command(),
            }
            for arm in arms
        },
        "settings": settings.as_json(),
    }


def _resume(journal: Path, header: dict[str, Any], grace_s: float) -> _State:
    """Read the journal of an earlier run, or start one. Nothing is written when it is refused."""
    lines = _read(journal) if journal.exists() else []
    if not lines:
        _append(journal, header)
        return _State()
    if lines[0] != header:
        raise ArenaError(
            "ERR_RUN_MISMATCH",
            "this folder holds a run with another suite, arm versions or settings; "
            "use a new folder",
        )
    state = _State()
    started: dict[int, dict[str, Any]] = {}
    pids: dict[int, int] = {}
    ended: set[int] = set()
    for line in lines[1:]:
        number: int = line["attempt"]
        if line.get("event") == "start":
            started[number] = line
        elif line.get("event") == "pid":
            pids[number] = line["pgid"]
        elif line.get("event") == "end":
            ended.add(number)
            state.attempts.append((number, line["arm"], decode(ArenaAttempt, line["record"])))
            if not line.get("interrupted", False):
                state.done.add((line["task"], line["repetition"], line["arm"]))
        else:
            raise ArenaError("ERR_JOURNAL_CORRUPT", "the journal has a line of unknown kind")
    for number in sorted(set(started) - ended):
        if number in pids:
            stop_orphan(pids[number], grace_s)
        start = started[number]
        files = {"incidents.json": json.dumps([INTERRUPTED], ensure_ascii=False).encode("utf-8")}
        _write_evidence(journal.parent, number, files)
        record = _record(start["task"], start["repetition"], "crashed", files=files)
        end = _end_line(
            number,
            task_id=start["task"],
            arm=start["arm"],
            repetition=start["repetition"],
            outcome="crashed",
            incidents=[INTERRUPTED],
            record=record,
            interrupted=True,
        )
        _append(journal, end)
        state.attempts.append((number, start["arm"], record))
    state.next_number = max(set(started) | ended, default=0) + 1
    return state


def _read(path: Path) -> list[dict[str, Any]]:
    raw = path.read_bytes()
    complete = raw[: raw.rfind(b"\n") + 1]
    if len(complete) != len(raw):
        # The runner was killed while it wrote a line. That line was never complete.
        with path.open("r+b") as handle:
            handle.truncate(len(complete))
    records: list[dict[str, Any]] = []
    for number, line in enumerate(complete.decode("utf-8").splitlines(), start=1):
        try:
            value = json.loads(line)
        except ValueError as error:
            raise ArenaError(
                "ERR_JOURNAL_CORRUPT", f"line {number} of the journal is not JSON"
            ) from error
        if not isinstance(value, dict):
            raise ArenaError(
                "ERR_JOURNAL_CORRUPT", f"line {number} of the journal is not an object"
            )
        records.append(value)
    return records


def _append(path: Path, record: dict[str, Any]) -> None:
    line = json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n"
    with path.open("ab") as handle:
        handle.write(line.encode("utf-8"))
        handle.flush()
        os.fsync(handle.fileno())


def _attempt(context: _Context, number: int, cell: Cell, arm: Arm) -> ArenaAttempt:
    task = cell.task
    task_id = task.spec.id
    _append(
        context.journal,
        {
            "event": "start",
            "attempt": number,
            "task": task_id,
            "arm": arm.name,
            "repetition": cell.repetition,
            "utc": datetime.now(UTC).isoformat(),
        },
    )
    with isolated_attempt(context.tmp_base) as folders:
        prepare_workspace(task.repo_dir, folders)
        before = snapshot(context.watch)
        env = build_env(context.host_env, root=folders.root, extra={})
        limit = float(task.spec.time_limit_s)
        result = run_bounded(
            arm.adapter.command(task.prompt_text),
            cwd=folders.work,
            env=env,
            deadline_s=limit,
            grace_s=context.settings.grace_s,
            output_limit=context.settings.output_limit,
            log_dir=folders.log,
            stdin_text=arm.adapter.stdin_text(task.prompt_text),
            on_start=lambda pgid: _append(
                context.journal, {"event": "pid", "attempt": number, "pgid": pgid}
            ),
        )
        after = snapshot(context.watch)
        outside = [
            path
            for path in changed_outside(before, after, folders.root)
            if path != str(context.journal)
        ]
        stdout = (folders.log / "stdout").read_bytes()
        stderr = (folders.log / "stderr").read_bytes()
        report = arm.adapter.parse(
            stdout.decode("utf-8", errors="replace"),
            stderr.decode("utf-8", errors="replace"),
            result.exit_code,
        )
        files: dict[str, bytes] = {"stdout": stdout, "stderr": stderr}
        crash: list[str] = [f"ERR_OUTSIDE_WRITE: {path}" for path in outside]
        notes: list[str] = list(report.notes)
        if result.output_exceeded:
            crash.append("ERR_OUTPUT_LIMIT: the output was above the limit; the arm was stopped")
        if result.leftovers:
            crash.append(
                "ERR_LEFTOVER_PROCESSES: processes of the arm outlived it; they were stopped"
            )
        if result.stdin_refused:
            notes.append("ERR_STDIN_REFUSED: the arm closed its input before the prompt was read")
        if not result.timed_out and result.exit_code != 0:
            crash.append(f"ERR_EXIT: exit code {result.exit_code}")
        if not report.complete:
            crash.append("ERR_OUTPUT_UNREADABLE: " + "; ".join(report.notes))
        outcome = _outcome(context, task, folders, env, result, crash, files, notes)
        incidents = [*crash, *notes]
        files["incidents.json"] = json.dumps(incidents, ensure_ascii=False).encode("utf-8")
        record = _record(
            task_id,
            cell.repetition,
            outcome,
            files=files,
            turns=report.turns if report.complete else None,
            tool_errors=report.tool_errors if report.complete else None,
            wall_ms=round(result.seconds * 1000),
            usage=report.usage if report.complete else None,
        )
    _write_evidence(context.out, number, files)
    end = _end_line(
        number,
        task_id=task_id,
        arm=arm.name,
        repetition=cell.repetition,
        outcome=outcome,
        incidents=incidents,
        record=record,
        interrupted=False,
    )
    _append(context.journal, end)
    return record


def _outcome(
    context: _Context,
    task: Task,
    folders: AttemptFolders,
    env: Mapping[str, str],
    result: RunResult,
    crash: list[str],
    files: dict[str, bytes],
    notes: list[str],
) -> AttemptOutcome:
    """The outcome of the arm and, only when the arm finished cleanly, of the grader."""
    if result.timed_out:
        return "timeout"
    if crash:
        return "crashed"
    place_grader(task.grader_dir, folders)
    argv = [part.replace("{grader}", str(folders.grader)) for part in task.spec.grader_command]
    grade = run_bounded(
        argv,
        cwd=folders.work,
        env=env,
        deadline_s=float(task.spec.time_limit_s),
        grace_s=context.settings.grace_s,
        output_limit=context.settings.output_limit,
        log_dir=folders.root / "grader-log",
        stdin_text=None,
    )
    files["grader-stdout"] = (folders.root / "grader-log" / "stdout").read_bytes()
    files["grader-stderr"] = (folders.root / "grader-log" / "stderr").read_bytes()
    if grade.timed_out:
        notes.append("ERR_GRADER_TIMEOUT: the grader did not finish in time")
        return "timeout"
    if grade.exit_code == 0:
        return "solved"
    return "failed"


def _record(
    task_id: str,
    repetition: int,
    outcome: AttemptOutcome,
    *,
    files: Mapping[str, bytes],
    turns: int | None = None,
    tool_errors: int | None = None,
    wall_ms: int | None = None,
    usage: Usage | None = None,
) -> ArenaAttempt:
    """The attempt record. Unknown usage is recorded as unknown, never as zero."""
    return ArenaAttempt(
        task_id=task_id,
        repetition=repetition,
        outcome=outcome,
        turns=turns,
        tool_errors=tool_errors,
        wall_ms=wall_ms,
        evidence_sha256=_digest(files),
        usage=usage if usage is not None else unknown_usage(),
    )


def _end_line(
    number: int,
    *,
    task_id: str,
    arm: str,
    repetition: int,
    outcome: AttemptOutcome,
    incidents: list[str],
    record: ArenaAttempt,
    interrupted: bool,
) -> dict[str, Any]:
    return {
        "event": "end",
        "attempt": number,
        "task": task_id,
        "arm": arm,
        "repetition": repetition,
        "outcome": outcome,
        "incidents": incidents,
        "interrupted": interrupted,
        "record": encode_named("ArenaAttempt", record),
    }


def _write_evidence(out: Path, number: int, files: Mapping[str, bytes]) -> None:
    folder = out / EVIDENCE / str(number)
    folder.mkdir(parents=True, exist_ok=True)
    for name, body in files.items():
        (folder / name).write_bytes(body)


def _digest(files: Mapping[str, bytes]) -> str:
    digest = hashlib.sha256()
    for name in sorted(files):
        body = files[name]
        digest.update(f"{name}\0{len(body)}\0".encode())
        digest.update(body)
    return digest.hexdigest()
