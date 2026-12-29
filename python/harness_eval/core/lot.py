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
from dataclasses import dataclass, replace
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.room import Change
from harness_eval.core.tests import (
    BROKEN,
    NOT_LOADED,
    PASSED,
    RUST,
    SAYS_NO,
    Results,
    file_of,
    language_of,
)

# So often the right version comes among the wrong ones, and so often when some of them come again.
RIGHT_ONES: Final = 3
RIGHT_AGAIN: Final = 2
# So many of the mistakes that were noticed come again.
MISTAKES_AGAIN: Final = 8
# So often more mistakes are drawn for a refusal that has not said no to any of the first ones.
MORE_DRAWS: Final = 3
# So often the mistake that shows such a refusal comes again then, and so often the right version.
ALONE: Final = 4

_LOT: Final = secrets.SystemRandom()
_NOTHING_SAID: Final = frozenset({"ERR_TESTS", "ERR_RUN"})


class _TimeIsOver(Exception):
    """Nobody asks about more mistakes now."""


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

    def hears(self, mistakes: Mapping[str, Change], silent: Collection[str]) -> set[str]:
        """Who of the silent ones says no to one of these mistakes. Nobody else stands beside them
        here, so whoever counts the runs could choose alone what comes again. So the mistake that
        shows it comes a few times more, among as many right ones: there are 70 ways to put them,
        and it has to say no to exactly the wrong ones."""
        said = self.ask(mistakes)
        against = {what: self._clear_noes(found) for what, found in said.items()}
        chosen = _enough_for(set(silent), against)
        turns = {
            f"{turn} {what}": (what, mistakes[what]) for what in chosen for turn in range(ALONE)
        }
        if not turns:
            return set()
        again = self.ask({name: code for name, (_, code) in turns.items()}, ALONE)
        for name, (what, _) in turns.items():
            against[what] &= self._clear_noes(again[name])
        return set(silent) & set[str]().union(*(against[what] for what in chosen))

    def _clear_noes(self, said: Results) -> set[str]:
        """A test that asks nothing ends with an error too, as soon as a mistake lets the code go
        wrong, and among many mistakes there is such a one. Only in Rust nobody can tell the two
        apart."""
        return {
            name
            for name in self.noes(said)
            if said[name] == SAYS_NO or language_of(file_of(name)) == RUST
        }

    def _with_a_no_of(
        self, needed: set[str], said: Mapping[str, Results], chosen: Collection[str]
    ) -> set[str]:
        """A few more of these versions, until each test that says no to one of them does it to one
        that was chosen."""
        against = {what: self.noes(found) for what, found in said.items()}
        there = set[str]().union(*(against.get(what, ()) for what in chosen))
        return _enough_for(needed - there, against)


def _enough_for(needed: Collection[str], against: Mapping[str, Collection[str]]) -> set[str]:
    """A few of these versions, until each `needed` test that says no to one of them does it to one
    that is chosen."""
    missing = set(needed) & set[str]().union(*against.values())
    chosen = set[str]()
    while missing:
        best = max(sorted(against), key=lambda what: len(missing.intersection(against[what])))
        chosen.add(best)
        missing.difference_update(against[best])
    return chosen


def ask_on(
    lot_of: Callable[[Collection[str]], Lot],
    draw: Callable[[Collection[Change]], Mapping[str, Change]],
    first: Iterable[Change],
    silent: Collection[str],
    left: Callable[[], float],
) -> set[str]:
    """Who of the silent ones says no to a mistake that is not one of the `first` ones. A long file
    has many more than are drawn, so a good refusal can miss its own by bad luck. `draw` gives some
    that were not tried yet, and `lot_of` the tests in some files. Half of the time that is `left`
    stays for the old tests, also when it is over in the middle of a draw."""
    heard, tried, until = set[str](), list(first), left() / 2
    for _ in range(MORE_DRAWS):
        still = set(silent) - heard
        more = draw(tried) if still else {}
        if not more:
            break
        tried += more.values()
        lot = lot_of(sorted(set(map(file_of, still))))
        try:
            heard |= replace(lot, asks=_in_time(lot.asks, left, until)).hears(more, still)
        except _TimeIsOver:
            # intentionally ignored: who has said no to nothing until now stays silent
            break
    return heard


def _in_time(
    asks: Callable[[Change], Results], left: Callable[[], float], until: float
) -> Callable[[Change], Results]:
    def ask(code: Change) -> Results:
        if left() <= until:
            raise _TimeIsOver
        return asks(code)

    return ask
