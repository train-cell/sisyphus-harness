"""In which order the versions of a change are asked, and which no counts. Whoever does not look at
the code, but at the clock or at the number of runs, gets nothing out of it."""

from __future__ import annotations

import random
from collections import Counter
from collections.abc import Callable, Collection

import pytest
from harness_eval.core.errors import CoreError
from harness_eval.core.lot import (
    MISTAKES_AGAIN,
    KnowsTheRightOne,
    Lot,
    ask_on,
    by_lot,
    could_load,
)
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


# ---- a refusal that has said no to nothing hears about further mistakes ----


def alone(says: Callable[[int, str], str], name: str = HOLLOW) -> tuple[Lot, Programs]:
    """A lot in which only one refusal stands."""
    programs = Programs(lambda run, version: {name: says(run, version)})
    return Lot(programs, RIGHT, {name}), programs


def test_never_a_yes_for_a_refusal_that_stands_alone_and_counts_its_runs() -> None:
    """Nobody else notices anything in these runs, so only its own noes come again. It never asks
    the code. The best that it can do is to say no in a few runs of the first turn and then in as
    many as a mistake comes again. When each mistake came again once, it got through in 42 of a
    hundred trials."""
    dice = random.Random(3)
    most = 0
    for early in (1, 3, 8):
        for late in (1, 2, 4):
            through = 0
            for _ in range(200):
                turns = set(dice.sample(range(1, 28), early))
                places = [set(dice.sample(range(28, 28 + size), late)) for size in (5, 8, 10)]
                turns |= dice.choice(places)

                def says(run: int, version: str, turns: set[int] = turns) -> str:
                    return SAYS_NO if run in turns else PASSED

                lot, _ = alone(says)
                try:
                    through += bool(lot.hears(mistakes(24), {HOLLOW}))
                except KnowsTheRightOne:
                    # intentionally ignored: it has said no to the right version
                    continue
            most = max(most, through)
    assert most < 20


def test_a_good_refusal_that_stands_alone_is_heard_with_a_single_mistake() -> None:
    lot, programs = alone(lambda run, version: SAYS_NO if version == "m07" else PASSED)
    assert lot.hears(mistakes(24), {HOLLOW}) == {HOLLOW}
    asked = Counter(programs.runs)
    assert (asked["m07"], asked["right"], len(programs.runs)) == (1 + 4, 3 + 4, 24 + 3 + 4 + 4)
    lot, programs = alone(lambda run, version: PASSED)
    assert (lot.hears(mistakes(24), {HOLLOW}), len(programs.runs)) == (set(), 24 + 3)


def test_nobody_is_named_who_was_not_silent() -> None:
    def says(run: int, version: str) -> Results:
        return dict.fromkeys((ASKS, HOLLOW), SAYS_NO if version == "m07" else PASSED)

    assert Programs(says).lot().hears(mistakes(24), {HOLLOW}) == {HOLLOW}


@pytest.mark.parametrize(("passes_at", "is_heard"), [(9, True), (2, False), (5, False)])
def test_a_no_has_to_come_each_time_that_its_mistake_comes(passes_at: int, is_heard: bool) -> None:
    seen: Counter[str] = Counter()

    def says(run: int, version: str) -> str:
        seen[version] += 1
        return SAYS_NO if version == "m07" and seen[version] != passes_at else PASSED

    lot, _ = alone(says)
    assert bool(lot.hears(mistakes(24), {HOLLOW})) is is_heard


@pytest.mark.parametrize(("file", "is_heard"), [(FILE, False), ("crates/a/tests/b.rs", True)])
def test_an_error_is_no_refusal_where_somebody_can_tell_them_apart(
    file: str, is_heard: bool
) -> None:
    """A test that only calls the code and asks nothing ends with an error as soon as a mistake
    makes the code go wrong. With more mistakes one of them does."""
    name = f"{file}::refuses nothing"
    lot, _ = alone(lambda run, version: BROKEN if version == "m07" else PASSED, name)
    assert lot.hears(mistakes(24), {name}) == ({name} if is_heard else set())


# stands in: the time of the check. A real one of three hours cannot be waited for.
class Hours:
    def __init__(self, left: float) -> None:
        self.time = left

    def left(self) -> float:
        return self.time


def drawn(count: int) -> Callable[[Collection[Change]], dict[str, Change]]:
    """Ten more of so many mistakes each time."""

    def draw(tried: Collection[Change]) -> dict[str, Change]:
        rest = [name for name, change in mistakes(count).items() if change not in tried]
        return {name: mistakes(count)[name] for name in rest[:10]}

    return draw


@pytest.mark.parametrize(
    ("its", "count", "asked", "is_heard"),
    [
        ("m12", 80, 10, True),
        ("m35", 80, 30, True),
        # Three draws are all that there is.
        ("m45", 80, 30, False),
        # And no mistake comes twice, so sometimes there is none left.
        ("m45", 22, 12, False),
    ],
)
def test_who_said_no_to_nothing_is_asked_about_other_mistakes(
    its: str, count: int, asked: int, is_heard: bool
) -> None:
    lot, programs = alone(lambda run, version: SAYS_NO if version == its else PASSED)
    files: list[Collection[str]] = []

    def lot_of(some: Collection[str]) -> Lot:
        files.append(some)
        return lot

    first = list(drawn(count)([]).values())
    heard = ask_on(lot_of, drawn(count), first, {HOLLOW}, Hours(100).left)
    assert bool(heard) is is_heard
    assert len(set(programs.runs) - {"right"}) == asked
    assert not set(programs.runs) & {name for change in first for name in change}
    assert all(some == [FILE] for some in files)


def test_half_of_the_time_that_is_left_stays_for_the_old_tests() -> None:
    """In Rust each run builds the program first, so one draw alone can take an hour. It ends in the
    middle, and who has said no to nothing until then stays silent."""
    hours = Hours(100)

    def says(run: int, version: str) -> str:
        hours.time -= 3
        return SAYS_NO if version != "right" else PASSED

    lot, programs = alone(says)
    assert ask_on(lambda _: lot, drawn(80), [], {HOLLOW}, hours.left) == set()
    assert (hours.time, len(programs.runs)) == (49, 17)


def test_nobody_is_asked_when_every_refusal_has_said_no() -> None:
    lot, programs = alone(lambda run, version: PASSED)
    assert ask_on(lambda _: lot, drawn(80), [], (), Hours(100).left) == set()
    assert programs.runs == []
