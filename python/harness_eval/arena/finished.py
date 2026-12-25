"""Reads a run that came to its end, with its journal and all its evidence checked. The runner would
refuse the same things, but between its end and this somebody can have changed them."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import JOURNAL, Journal, locked
from harness_eval.arena.record import Attempt
from harness_eval.arena.resume import check_evidence, read_state

NOT_FINISHED = "ERR_RUN_NOT_FINISHED"


@dataclass(frozen=True)
class Finished:
    """`same` is what the header says about suite, judge, arms, settings and labels, and `run` what
    belongs to this one run. The digest is the one of the last line of the journal."""

    same: Mapping[str, Any]
    run: Mapping[str, Any]
    journal_sha256: str
    # When the first attempt began, by the clock of the runner.
    began_utc: str
    finished_utc: str
    attempts: tuple[Attempt, ...]


def read_finished(out: Path, tasks: Iterable[str]) -> Finished:
    """Every declared attempt is there, ended and graded, and nobody has marked the run invalid."""
    if not (out / JOURNAL).is_file():
        raise ArenaError(NOT_FINISHED, f"there is no run in {out.name}")
    with locked(out):
        journal = Journal(out)
        journal.load()
        if not journal.lines:
            raise ArenaError(NOT_FINISHED, f"the run in {out.name} has not begun")
        header, lines = journal.lines[0], journal.lines[1:]
        try:
            same, run = header["identity"], header["run"]
            repeat, arms = same["settings"]["repeat"], same["arms"]
            cells = {(task, turn, arm) for task in tasks for turn in range(repeat) for arm in arms}
        except (KeyError, TypeError) as error:
            raise ArenaError("ERR_JOURNAL_CORRUPT", "the journal has no header") from error
        state = read_state(lines, cells)
        check_evidence(out, state)
    attempts = state.ordered()
    is_whole = state.done == cells and not state.invalid and state.open is None
    if not is_whole or any(item.ungraded for item in attempts):
        raise ArenaError(NOT_FINISHED, f"the run in {out.name} is not complete")
    starts, ends = (
        [line["utc"] for line in lines if line["event"] == event] for event in ("start", "end")
    )
    return Finished(same, run, journal.head["sha256"], min(starts), ends[-1], tuple(attempts))


def attempts_so_far(out: Path) -> tuple[tuple[Attempt, ...], bool]:
    """Every attempt of a run that may still go on, and whether one has begun and has no end."""
    _, attempts, is_open = run_so_far(out)
    return attempts, is_open


def run_so_far(out: Path) -> tuple[Mapping[str, Any], tuple[Attempt, ...], bool]:
    """The same with the header of the journal before it."""
    journal = Journal(out)
    journal.load()
    lines = journal.lines[1:]
    cells = {
        (line["task"], line["repetition"], line["arm"])
        for line in lines
        if line["event"] == "start"
    }
    state = read_state(lines, cells)
    return journal.lines[0], tuple(state.ordered()), state.open is not None
