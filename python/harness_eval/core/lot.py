"""The versions of a change, asked one after the other in an order that nobody knows.

Code behind the wall can find out how often it was started, and when: the system writes down when a
file was last read, and there is a clock. So a test could say no in every fifth run, and an old one
could fail as soon as the runs of the right version are over. Two things take the use out of that.
The right version stands a few times among the wrong ones, and a new test that says no to it ends
the check. And a no counts only when it comes again: the same test says it to the same version once
more, later and in another order. Whoever does not look at the code hits both only by luck.

To ask twice costs a start of the tests each time, and in Rust a build. So of the small mistakes
that were noticed only a few come again, drawn by lot. As soon as one of them is not noticed any
more, all others come again too.
"""

from __future__ import annotations

import secrets
from collections.abc import Callable, Collection, Iterable, Mapping
from dataclasses import dataclass
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.room import Change
from harness_eval.core.tests import BROKEN, NOT_LOADED, PASSED, SAYS_NO, Results, file_of

# So often the right version comes among the wrong ones, and so often when some of them come again.
RIGHT_ONES: Final = 3
RIGHT_AGAIN: Final = 2
# So many of the mistakes that were noticed come again.
MISTAKES_AGAIN: Final = 8

_LOT: Final = secrets.SystemRandom()
_NOTHING_SAID: Final = frozenset({"ERR_TESTS", "ERR_RUN"})


class KnowsTheRightOne(Exception):
    """These tests have said no to the right version."""

    def __init__(self, names: Iterable[str]) -> None:
        super().__init__()
        self.names = sorted(names)


def by_lot(wrong: Iterable[str], right_ones: int = RIGHT_ONES) -> list[str | None]:
    """The names of the wrong versions, with `None` so often for the right one."""
    order = [*[None] * right_ones, *wrong]
    _LOT.shuffle(order)
    return order


def could_load(said: Results) -> set[str]:
    """Without a file that could not be loaded nobody knows what its tests would have said."""
    closed = {file_of(name) for name in said if name.endswith(f"::{NOT_LOADED}")}
    return {file_of(name) for name in said} - closed


def of_a_mistake(asks: Callable[[Change], Results], code: Change) -> Results:
    """What the tests say about a wrong version. One that ends the first program of its run, or that
    breaks the report, has told nobody anything, and that says nothing about the right one."""
    try:
        return asks(code)
    except CoreError as error:
        if error.code not in _NOTHING_SAID:
            raise
        return {}


@dataclass(frozen=True, slots=True)
class Lot:
    """`tests` are the ones whose words count. `asks` starts them on a version."""

    asks: Callable[[Change], Results]
    right: Change
    tests: Collection[str]

    def noes(self, said: Results) -> set[str]:
        """Who has said no. One that is gone or left out says nothing: a run without it is good."""
        loaded = could_load(said)
        return {
            name
            for name in self.tests
            if file_of(name) in loaded and said.get(name) in (SAYS_NO, BROKEN)
        }

    def ask(self, wrong: Mapping[str, Change], right_ones: int = RIGHT_ONES) -> dict[str, Results]:
        """What the tests say about each wrong version."""
        said: dict[str, Results] = {}
        for what in by_lot(wrong, right_ones):
            if what is not None:
                said[what] = of_a_mistake(self.asks, wrong[what])
                continue
            found = self.asks(self.right)
            if knows := {name for name in self.tests if found.get(name) != PASSED}:
                raise KnowsTheRightOne(knows)
        return said

    def ask_twice(
        self, always: Mapping[str, Change], mistakes: Mapping[str, Change], needed: Collection[str]
    ) -> tuple[dict[str, Results], set[str]]:
        """What the tests say about each of these versions, without a no that did not come again.
        Asked twice are all of `always`, some of the `mistakes`, and enough of them that each
        `needed` test has its no among them. The names are those of the tests that have said no to
        one of these mistakes both times."""
        wrong = {**always, **mistakes}
        said = self.ask(wrong)
        noticed = {what for what in mistakes if self.noes(said[what])}
        chosen = {*always, *_LOT.sample(sorted(noticed), min(MISTAKES_AGAIN, len(noticed)))}
        chosen |= self._with_a_no_of(set(needed), {what: said[what] for what in noticed}, chosen)
        twice = set[str]()
        while chosen:
            again = self.ask({what: wrong[what] for what in chosen}, RIGHT_AGAIN)
            twice |= chosen
            is_sure = True
            for what, found in again.items():
                once = self.noes(said[what]) - self.noes(found)
                said[what] = said[what] | dict.fromkeys(once, PASSED)
                is_sure &= what in always or bool(self.noes(said[what]))
            chosen = set() if is_sure else noticed - twice
        return said, set[str]().union(*(self.noes(said[what]) for what in twice & noticed))

    def _with_a_no_of(
        self, needed: set[str], said: Mapping[str, Results], chosen: Collection[str]
    ) -> set[str]:
        """A few more of these versions, until each test that says no to one of them does it to one
        that was chosen."""
        against = {what: self.noes(found) & needed for what, found in said.items()}
        missing = set[str]().union(*against.values())
        missing -= set[str]().union(*(against.get(what, ()) for what in chosen))
        more = set[str]()
        while missing:
            best = max(sorted(against), key=lambda what: len(against[what] & missing))
            more.add(best)
            missing -= against[best]
        return more
