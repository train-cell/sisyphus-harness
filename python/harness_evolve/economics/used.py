"""What the comparison of a candidate has used, read from the journals of its runs. So it is right
also when somebody has stopped it in the middle, or has rejected the candidate meanwhile."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.finished import attempts_so_far
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.record import Attempt
from harness_eval.gate.evidence import tokens_of
from harness_eval.gate.trial import FILE, LABEL, read

# The folder of a trial that has no declaration yet.
OPEN: Final = "open-"
# The folder of a search that comes before a trial (`harness_evolve.flaglab`), with the name of the
# run that has its money.
SEARCH: Final = "search-"
# How many tokens one attempt may use. It is written down before the first one.
ROOM: Final = "room.json"


@dataclass(frozen=True, slots=True)
class Used:
    """None is unknown, and never zero. An attempt that nobody could count, because it was killed,
    is taken for as large as an attempt may be."""

    tokens: int | None
    cost_usd: float | None
    attempts: int = 0


def folder_for(app_home: Path, candidate_id: str) -> Path | None:
    """The folder of the trial of a candidate. Its name is the one of the experiment as soon as
    that is declared."""
    trials = app_home / "evals" / "trials"
    if (begun := trials / f"{OPEN}{candidate_id}").is_dir():
        return begun
    for place in sorted(trials.glob(f"{LABEL}*/{FILE}")):
        if read(place).candidate_id == candidate_id:
            return place.parent
    return None


def used_by(app_home: Path, candidate_id: str) -> Used:
    folder = folder_for(app_home, candidate_id)
    return Used(0, 0.0) if folder is None else used_in(folder)


def used_in(folder: Path) -> Used:
    """All runs of one trial together."""
    try:
        attempts = list(_attempts(folder))
    except ArenaError:
        # intentionally ignored: somebody has changed or damaged a journal. What it says does not
        # count, so nobody knows how much was used, and the budget of the day holds all of it.
        return Used(None, None)
    arms = folder / "arms.json"
    is_free = arms.is_file() and all(
        one.get("local") is True for one in json.loads(arms.read_text(encoding="utf-8"))
    )
    most = (
        json.loads(room.read_text())["tokens_each"] if (room := folder / ROOM).is_file() else None
    )
    found = [None if one is None else tokens_of(one) for one in attempts]
    tokens = [most if one is None else one for one in found]
    costs = [None if one is None else one.record.usage.cost_usd for one in attempts]
    return Used(
        None if None in tokens else sum(one for one in tokens if one is not None),
        0.0 if is_free else None if None in costs else sum(one for one in costs if one is not None),
        len(attempts),
    )


def _attempts(folder: Path) -> Iterator[Attempt | None]:
    """Every attempt of every run. None stands for one that has begun and has no end."""
    for place in sorted(folder.glob(f"*/{JOURNAL}")):
        attempts, is_open = attempts_so_far(place.parent)
        yield from attempts
        if is_open:
            yield None
