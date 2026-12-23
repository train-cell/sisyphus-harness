"""Reads a journal back into the state of its run, and closes an attempt that a runner left open.

The lines must tell one possible story: attempts numbered 1, 2, 3 without a gap, each with one start
and one end, each cell finished once. Anything else is refused, so a resumed run can neither lose
an attempt nor count one twice.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.errors import ContractError

from harness_eval.arena.adapters import unknown_usage
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import (
    EVIDENCE,
    evidence_folder,
    readable,
    tree_digest,
    write_incidents,
)
from harness_eval.arena.isolate import MARK
from harness_eval.arena.journal import Journal, Line
from harness_eval.arena.processes import Identity, stop_recorded
from harness_eval.arena.record import Attempt, utc_now

INTERRUPTED = "interrupted: the runner stopped during this attempt; the attempt is kept as crashed"
CellKey = tuple[str, int, str]


@dataclass
class OpenAttempt:
    number: int
    cell: CellKey
    mark: str
    since: int
    groups: list[Identity] = field(default_factory=list)


@dataclass
class State:
    attempts: dict[int, Attempt] = field(default_factory=dict)
    done: set[CellKey] = field(default_factory=set)
    open: OpenAttempt | None = None
    invalid: list[str] = field(default_factory=list)
    kept_folders: list[str] = field(default_factory=list)
    grades: dict[int, tuple[str, str]] = field(default_factory=dict)

    @property
    def next_number(self) -> int:
        return len(self.attempts) + 1

    def ordered(self) -> list[Attempt]:
        return [self.attempts[number] for number in sorted(self.attempts)]


def _whole(line: Line, name: str, least: int = 0) -> int:
    value = line[name]
    if isinstance(value, bool) or not isinstance(value, int) or value < least:
        raise ValueError(f"{name} is not a whole number")
    return value


def _cell(line: Line) -> CellKey:
    task, arm = line["task"], line["arm"]
    if not isinstance(task, str) or not isinstance(arm, str):
        raise TypeError("a task and an arm are names")
    return task, _whole(line, "repetition"), arm


def read_state(lines: Sequence[Line], cells: set[CellKey]) -> State:
    """The state after these lines (without the header). `cells` is what the run has to do."""
    state = State()
    for position, line in enumerate(lines, start=2):
        try:
            _apply(state, line, cells)
        except (KeyError, TypeError, ValueError, ContractError) as error:
            raise ArenaError(
                "ERR_JOURNAL_CORRUPT", f"line {position} of the journal does not fit: {error}"
            ) from error
    return state


def _apply(state: State, line: Line, cells: set[CellKey]) -> None:
    event = line["event"]
    if event == "invalid":
        state.invalid.append(str(line["reason"]))
        return
    number = _whole(line, "attempt", 1)
    if event == "start":
        cell = _cell(line)
        if state.open is not None or number != state.next_number:
            raise ValueError(f"attempt {number} starts out of order")
        if cell not in cells or cell in state.done:
            raise ValueError(f"attempt {number} is not one that this run has to make")
        if not isinstance(line["folder"], str) or not MARK.fullmatch(line["folder"]):
            raise ValueError("the attempt folder has no name of ours")
        state.open = OpenAttempt(number, cell, line["folder"], _whole(line, "since"))
    elif event == "pid":
        if state.open is None or state.open.number != number:
            raise ValueError(f"a process of attempt {number}, which is not running")
        started = None if line["started"] is None else _whole(line, "started")
        state.open.groups.append(Identity(_whole(line, "pgid", 2), started, line["boot"]))
    elif event == "end":
        _end(state, number, line)
    elif event == "grade":
        old = state.attempts[number]
        if not old.ungraded:
            raise ValueError(f"attempt {number} was graded already")
        state.attempts[number] = _attempt(line, number, (old.record.task_id, old.record.repetition))
        state.grades[number] = (line["evidence"], line["evidence_sha256"])
    elif event == "aside":
        if number not in state.attempts:
            raise ValueError(f"attempt {number} has not ended")
        state.kept_folders.append(str(line["path"]))
    else:
        raise ValueError("unknown kind of line")


def _end(state: State, number: int, line: Line) -> None:
    if state.open is None or state.open.number != number or state.open.cell != _cell(line):
        raise ValueError(f"attempt {number} ends, but it is not the one that is running")
    task, repetition, arm = state.open.cell
    attempt = _attempt(line, number, (task, repetition))
    if attempt.arm != arm:
        raise ValueError(f"attempt {number} has the record of another arm")
    state.attempts[number] = attempt
    if not attempt.interrupted:
        state.done.add(state.open.cell)
    state.open = None


def _attempt(line: Line, number: int, cell: tuple[str, int]) -> Attempt:
    attempt = Attempt.from_json(line["result"])
    record = attempt.record
    if (record.task_id, record.repetition, record.attempt) != (*cell, number):
        raise ValueError(f"the record of attempt {number} belongs to another attempt")
    return attempt


def check_evidence(out: Path, state: State) -> None:
    """Every ended attempt has the evidence that its record names, and no other evidence exists."""
    expected = {str(number): item.record.evidence_sha256 for number, item in state.attempts.items()}
    expected.update(dict(state.grades.values()))
    allowed = set(expected) | ({str(state.open.number)} if state.open is not None else set())
    base = out / EVIDENCE
    present = {path.name for path in base.iterdir()} if base.is_dir() else set()
    for name in sorted(present - allowed):
        # A second grading that broke off leaves its folder; it is written anew next time.
        if name.partition("-grade-")[0] not in expected:
            raise ArenaError(
                "ERR_EVIDENCE_CHANGED",
                f"there is evidence of an attempt {name} that the journal does not know",
            )
    for name, digest in expected.items():
        if name not in present or tree_digest(evidence_folder(out, name)) != digest:
            raise ArenaError(
                "ERR_EVIDENCE_CHANGED",
                f"the evidence {name} is missing or is not what was recorded; the results of this "
                "folder cannot be used",
            )


def close_open_attempt(
    journal: Journal, out: Path, run_folder: Path, state: State, grace_s: float
) -> None:
    """Stop what the open attempt left running, keep what it printed, and end it as crashed. Its
    cell runs again under a new number."""
    left = state.open
    if left is None:
        return
    # The random name of the run stands in the environment of the arm, of the grader and of every
    # program that the grader starts in a group of its own.
    mark = run_folder.name
    incidents = [INTERRUPTED, *stop_recorded(left.groups, mark, left.since, grace_s)]
    folder = evidence_folder(out, str(left.number))
    folder.mkdir(parents=True, exist_ok=True)
    for name in ("stdout", "stderr"):
        log = run_folder / left.mark / "log" / name
        if log.is_file() and not log.is_symlink() and not (folder / name).exists():
            (folder / name).write_bytes(log.read_bytes())
    incidents = readable(incidents)
    write_incidents(folder, incidents)
    task, repetition, arm = left.cell
    data: dict[str, Any] = {
        "task_id": task,
        "repetition": repetition,
        "attempt": left.number,
        "outcome": "crashed",
        "isolation": None,
        "turns": None,
        "tool_errors": None,
        "wall_ms": None,
        "evidence_sha256": tree_digest(folder),
        "usage": unknown_usage(),
    }
    attempt = Attempt(arm, ArenaAttempt(**data), interrupted=True)
    journal.append(
        "end",
        attempt=left.number,
        task=task,
        repetition=repetition,
        arm=arm,
        incidents=incidents,
        utc=utc_now(),
        result=attempt.as_json(),
    )
    _end(state, left.number, journal.lines[-1])
