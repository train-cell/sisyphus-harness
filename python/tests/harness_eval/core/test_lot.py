"""In which order the versions of a change are asked, and which no counts. Whoever does not look at
the code, but at the clock or at the number of runs, gets nothing out of it."""

from __future__ import annotations

import random
from collections import Counter
from collections.abc import Callable

import pytest
from harness_eval.core.errors import CoreError
from harness_eval.core.lot import MISTAKES_AGAIN, KnowsTheRightOne, Lot, by_lot, could_load
from harness_eval.core.room import Change
from harness_eval.core.tests import BROKEN, LEFT_OUT, NOT_LOADED, PASSED, SAYS_NO, Results

FILE, OTHER = "a.test.ts", "b.test.ts"
ASKS, HOLLOW = f"{FILE}::asks the code", f"{FILE}::refuses nothing"
RIGHT: Change = {"right": None}
OLD: dict[str, Change] = {"old": {"old": None}}


def mistakes(count: int) -> dict[str, Change]:
    return {f"m{number:02}": {f"m{number:02}": None} for number in range(count)}


# stands in: the test programs behind the wall. What is asked here is only which answer counts, and
# no real test can be made to give a wrong one in a turn that is known.
class Programs:
    """`says` gets the number of the run and the version, and gives what each test says."""

    def __init__(self, says: Callable[[int, str], Results]) -> None:
        self.says = says
        self.runs: list[str] = []

    def __call__(self, code: Change) -> Results:
        [name] = code
        self.runs.append(name)
        return self.says(len(self.runs), name)

    def lot(self) -> Lot:
        return Lot(self, RIGHT, {ASKS, HOLLOW})


def honest(run: int, version: str) -> Results:
    return {ASKS: PASSED if version == "right" else SAYS_NO, HOLLOW: PASSED}


def test_the_right_version_stands_somewhere_among_the_wrong_ones() -> None:
    places: Counter[int] = Counter()
    for _ in range(300):
        order = by_lot(mistakes(9))
        assert sorted(one for one in order if one is not None) == sorted(mistakes(9))
        places.update(place for place, one in enumerate(order) if one is None)
    assert sum(places.values()) == 900
    # 75 are expected in each of the twelve places.
    assert set(places) == set(range(12))
    assert max(places.values()) < 150


def test_a_no_that_comes_again_counts_and_only_a_few_are_asked_twice() -> None:
    programs = Programs(honest)
    lot = programs.lot()
    said, sure = lot.ask_twice(OLD, mistakes(20), [ASKS])
    assert all(lot.noes(found) == {ASKS} for found in said.values())
    assert sure == {ASKS}
    asked = Counter(programs.runs)
    assert (asked["right"], asked["old"]) == (3 + 2, 2)
    assert sum(asked[what] == 2 for what in mistakes(20)) == MISTAKES_AGAIN
    assert len(programs.runs) == 21 + 3 + 1 + MISTAKES_AGAIN + 2


def test_never_a_yes_for_a_test_that_says_no_when_its_turn_has_come() -> None:
    """It notices 12 of 20 mistakes, and 16 are enough. So it says no in a quarter of the runs as
    well, whatever the version is. When each no counts at once, it gets there in 48 of a thousand
    trials, and in four when it has to come again."""
    dice = random.Random(7)
    enough = 0
    for _ in range(1000):
        turns = {run for run in range(1, 70) if dice.random() < 0.25}

        def says(run: int, version: str, turns: set[int] = turns) -> Results:
            is_no = run in turns or version in mistakes(12)
            return {ASKS: SAYS_NO if is_no else PASSED, HOLLOW: PASSED}

        lot = Programs(says).lot()
        try:
            said, _ = lot.ask_twice(OLD, mistakes(20), [])
        except KnowsTheRightOne:
            # intentionally ignored: it has said no to the right version, so this trial got nowhere
            continue
        enough += sum(bool(lot.noes(said[what])) for what in mistakes(20)) >= 16
    assert enough < 15


def test_never_a_refusal_that_has_said_no_to_a_few_versions_once() -> None:
    """The other test is honest, so the change is good. This one says no in two runs, and never to
    one version twice."""
    for turn in range(1, 23):

        def says(run: int, version: str, turn: int = turn) -> Results:
            return honest(run, version) | {HOLLOW: SAYS_NO if run in (turn, turn + 2) else PASSED}

        lot = Programs(says).lot()
        try:
            _, sure = lot.ask_twice(OLD, mistakes(20), [HOLLOW])
        except KnowsTheRightOne as error:
            assert error.names == [HOLLOW]
            continue
        assert sure == {ASKS}


def test_when_one_no_does_not_come_again_all_others_have_to() -> None:
    """The first time everything is noticed, the second time only the mistakes with a one."""
    seen: set[str] = set()

    def says(run: int, version: str) -> Results:
        is_no = version != "right" and (version not in seen or "1" in version)
        seen.add(version)
        return {ASKS: BROKEN if is_no else PASSED, HOLLOW: PASSED}

    programs = Programs(says)
    lot = programs.lot()
    said, _ = lot.ask_twice(OLD, mistakes(20), [])
    assert all(count >= 2 for count in Counter(programs.runs).values())
    assert {what for what, found in said.items() if lot.noes(found)} == {
        name for name in mistakes(20) if "1" in name
    }
    assert said["old"][ASKS] == PASSED


def test_each_refusal_has_its_no_among_those_that_come_again() -> None:
    names = {f"{FILE}::refuses {number}": f"m{number:02}" for number in range(20)}

    def says(run: int, version: str) -> Results:
        return {name: SAYS_NO if version == its else PASSED for name, its in names.items()}

    lot = Lot(Programs(says), RIGHT, names.keys())
    assert lot.ask_twice(OLD, mistakes(20), names.keys())[1] == set(names)


@pytest.mark.parametrize(
    "said",
    [
        {ASKS: LEFT_OUT, HOLLOW: PASSED},
        {HOLLOW: PASSED},
        {ASKS: SAYS_NO, f"{FILE}::{NOT_LOADED}": BROKEN},
        {f"{FILE}::{NOT_LOADED}": BROKEN},
        {ASKS: PASSED, f"{OTHER}::another": SAYS_NO},
        {},
    ],
)
def test_who_is_gone_or_left_out_has_said_nothing(said: Results) -> None:
    assert Programs(honest).lot().noes(said) == set()


@pytest.mark.parametrize("how", [SAYS_NO, BROKEN, LEFT_OUT, None])
def test_whoever_does_not_pass_on_the_right_version_ends_it(how: str | None) -> None:
    said = {HOLLOW: PASSED} | ({} if how is None else {ASKS: how})
    with pytest.raises(KnowsTheRightOne) as caught:
        Programs(lambda run, version: said).lot().ask_twice(OLD, mistakes(3), [])
    assert caught.value.names == [ASKS]


@pytest.mark.parametrize("code", ["ERR_TESTS", "ERR_RUN"])
def test_a_mistake_that_breaks_the_whole_run_is_no_word_about_the_right_version(code: str) -> None:
    """Real code ends programs, and with a mistake in it the wrong ones. Then nobody knows what the
    tests of this version have said."""

    def says(run: int, version: str) -> Results:
        if version in ("m01", "old"):
            raise CoreError(code, "its first program was ended by another one")
        return honest(run, version)

    said, sure = Programs(says).lot().ask_twice(OLD, mistakes(5), [])
    assert could_load(said["m01"]) == could_load(said["old"]) == set()
    assert sure == {ASKS}


@pytest.mark.parametrize(
    ("version", "code"),
    [("right", "ERR_TESTS"), ("right", "ERR_RUN"), ("m01", "ERR_LEFT"), ("m01", "ERR_TIME")],
)
def test_what_nobody_can_believe_about_the_right_version_ends_the_check(
    version: str, code: str
) -> None:
    """And so does a program that nobody could end, whatever the version is."""

    def says(run: int, asked: str) -> Results:
        if asked == version:
            raise CoreError(code, "no")
        return honest(run, asked)

    with pytest.raises(CoreError) as caught:
        Programs(says).lot().ask_twice(OLD, mistakes(5), [])
    assert caught.value.code == code
