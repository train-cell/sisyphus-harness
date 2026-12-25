"""What the comparison of a candidate has used, read from the journals of its runs. So it is right
also when somebody has stopped it in the middle, or has rejected the candidate meanwhile. And
whether the rest of it still fits into what was set aside."""

from __future__ import annotations

import json
import math
from collections import Counter
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.finished import attempts_so_far
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.record import Attempt
from harness_eval.gate.evidence import tokens_of
from harness_eval.gate.trial import CANDIDATE, FILE, LABEL, read

from harness_evolve.observe.record import Json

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
        attempts = [one for place in _runs(folder) for one in _attempts(place)]
    except ArenaError:
        # intentionally ignored: somebody has changed or damaged a journal. What it says does not
        # count, so nobody knows how much was used, and the budget of the day holds all of it.
        return Used(None, None)
    tokens = _tokens(attempts, _part_of_each(folder))
    costs = _costs(folder, attempts)
    return Used(
        None if None in tokens else sum(one for one in tokens if one is not None),
        None if None in costs else math.fsum(one for one in costs if one is not None),
        len(attempts),
    )


class Spending:
    """Asked before each attempt of a trial. No attempt is stopped at its part of the money: an arm
    says at its end what it has used. So an attempt can go over its part, and then the others have
    to have used less. A journal is read again only when it has grown."""

    def __init__(self, app_home: Path, candidate_id: str, caps: Json, attempts: int) -> None:
        """`caps` are the limits of the run that holds the money, for so many attempts."""
        self._home = app_home
        self._candidate_id = candidate_id
        self._tokens: int = caps["max_tokens"]
        self._dollars: float | None = caps.get("max_cost_usd")
        self._attempts = attempts
        self._folder: Path | None = None
        self._read: dict[Path, tuple[int, list[Attempt | None]]] = {}

    def is_too_much(self) -> str | None:
        """Why no further attempt begins, or None. A journal that cannot be read is for the runner
        to say."""
        if (folder := self._folder) is None or not folder.is_dir():
            # It gets another name when the trial is declared.
            folder = self._folder = folder_for(self._home, self._candidate_id)
        each = None if folder is None else _part_of_each(folder)
        if folder is None or each is None:
            return None
        try:
            attempts = [one for place in _runs(folder) for one in self._attempts_in(place)]
        except ArenaError:
            return None
        # One that was cut off is made again.
        left = self._attempts - sum(
            one is not None and not one.interrupted and not one.ungraded for one in attempts
        )
        tokens = _tokens(attempts, each)
        if _does_not_fit(tokens, each, self._tokens, left):
            who = _who(attempts, tokens, each)
            used = f"{sum(one or 0 for one in tokens):,}"
            return _why(who, used, f"{self._tokens:,} tokens", left)
        if self._dollars is not None:
            costs, part = _costs(folder, attempts), self._dollars / self._attempts
            if _does_not_fit(costs, part, self._dollars, left):
                who = _who(attempts, costs, part)
                used = f"{math.fsum(one or 0 for one in costs):.2f}"
                return _why(who, used, f"{self._dollars:.2f} dollars", left)
        return None

    def _attempts_in(self, place: Path) -> list[Attempt | None]:
        size = place.stat().st_size
        if (known := self._read.get(place)) is None or known[0] != size:
            known = self._read[place] = (size, list(_attempts(place)))
        return known[1]


def _does_not_fit(used: Sequence[float | None], each: float, set_aside: float, left: int) -> bool:
    """As long as nobody goes over the part there is enough for all of them. An attempt that was cut
    off and made again is not counted there, and that is a few parts at most."""
    known = [one for one in used if one is not None]
    return any(one > each for one in known) and set_aside - math.fsum(known) < left * each


def _who(
    attempts: Sequence[Attempt | None], used: Sequence[float | None], each: float
) -> dict[str, int]:
    """How many attempts of each version have gone over their part. When the old one does, the
    trial needs more money, and when only the new one does, that says something about the change."""
    above = Counter(
        "new" if attempt is not None and attempt.arm == CANDIDATE else "old"
        for attempt, one in zip(attempts, used, strict=True)
        if one is not None and one > each
    )
    return {name: above[name] for name in ("old", "new") if above[name]}


def _why(who: Mapping[str, int], used: str, set_aside: str, left: int) -> str:
    names = [
        f"{count} attempt{'s' * (count > 1)} of the {name} version" for name, count in who.items()
    ]
    return (
        f"{' and '.join(names)} used more than one attempt may: {used} of the {set_aside} that "
        f"were set aside are gone, and the rest is not enough for {left} more attempts"
    )


def _part_of_each(folder: Path) -> int | None:
    place = folder / ROOM
    found: int | None = json.loads(place.read_text())["tokens_each"] if place.is_file() else None
    return found


def _tokens(attempts: Iterable[Attempt | None], most: int | None) -> list[int | None]:
    found = [None if one is None else tokens_of(one) for one in attempts]
    return [most if one is None else one for one in found]


def _costs(folder: Path, attempts: Iterable[Attempt | None]) -> list[float | None]:
    """A model on this computer costs nothing."""
    arms = folder / "arms.json"
    is_free = arms.is_file() and all(
        one.get("local") is True for one in json.loads(arms.read_text(encoding="utf-8"))
    )
    if is_free:
        return []
    return [None if one is None else one.record.usage.cost_usd for one in attempts]


def _runs(folder: Path) -> list[Path]:
    return sorted(folder.glob(f"*/{JOURNAL}"))


def _attempts(place: Path) -> Iterator[Attempt | None]:
    """Every attempt of a run. None stands for one that has begun and has no end."""
    attempts, is_open = attempts_so_far(place.parent)
    yield from attempts
    if is_open:
        yield None
