"""The order of the search against a truth that is known (plan §10.2, §4 rules 5 and 6, H11).

stands in: the attempts of a model. Whether a task is solved and how many tokens it needs come from
a formula with noise, because nobody knows the truth about a real model. The statistics, the words
and the search are the real ones, and `test_lab.py` has the same with real programs.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from random import Random

import pytest
from harness_eval.gate.trial import BASELINE
from harness_eval.stats import AttemptRow, Metric, typical_values
from harness_evolve.flaglab.bench import AGAIN, REPEAT
from harness_evolve.flaglab.catalogue import with_needs, without
from harness_evolve.flaglab.compared import compared
from harness_evolve.flaglab.search import (
    HARMS,
    HELPS,
    LAST,
    SAME,
    SOLVES_MORE,
    Found,
    NoRoom,
    Seen,
    search,
    seeded,
)
from harness_evolve.propose.standing import TRIED

FILTERS, CACHE, EVIDENCE = "context.output_filters", "context.read_cache", "context.evidence_lines"
CHECK, RULES, RECIPES = "runtime.input_check", "context.triggered_rules", "router.recipes"
DEFERRAL, SHORTLIST = "tools.deferral", "tools.shortlist"
SUITE = "5a" * 32
PLENTY = 10_000


def on(*flags: str) -> frozenset[str]:
    return frozenset(flags)


@dataclass(frozen=True)
class Truth:
    """`tokens`: with all of these on, a task needs so many times the tokens. `loses` and `cures`:
    with all of these on, these tasks fail, or are solved."""

    tokens: Mapping[frozenset[str], float] = field(default_factory=dict)
    loses: Mapping[frozenset[str], Collection[int]] = field(default_factory=dict)
    cures: Mapping[frozenset[str], Collection[int]] = field(default_factory=dict)
    unsolved: Collection[int] = ()
    never_fires: Collection[str] = ()
    tasks: int = 14
    noise: float = 0.1

    def factor(self, flags: frozenset[str]) -> float:
        return math.prod(value for some, value in self.tokens.items() if some <= flags)

    def solves(self, task: int, flags: frozenset[str]) -> bool:
        if any(some <= flags and task in lost for some, lost in self.loses.items()):
            return False
        is_cured = any(some <= flags and task in won for some, won in self.cures.items())
        return task not in self.unsolved or is_cured


# stands in: the attempts of a model in the Arena, because only made-up attempts have a truth with
# which the result of a search can be compared. The tests of the lab make real ones.
class Played:
    def __init__(self, truth: Truth, seed: int = 0, sets: int = PLENTY) -> None:
        self.truth, self.left = truth, sets
        self.fired: set[str] = set()
        self.batches: list[tuple[frozenset[str], list[frozenset[str]]]] = []
        self._random = Random(seed)
        alone = self._rows({BASELINE: on()})
        self._usual = typical_values(alone, BASELINE, Metric.TOKENS).values

    def room(self) -> int:
        return self.left

    def compare(self, against: frozenset[str], sets: Sequence[frozenset[str]]) -> list[Seen]:
        self.batches.append((against, list(sets)))
        self.left -= len(sets) + 2
        assert self.left >= 0, "the search began a comparison for which there was no room"
        others = {f"set-{number}": one for number, one in enumerate(sets)}
        arms = {BASELINE: against, AGAIN: against, **others}
        self.fired |= set().union(*arms.values()).difference(self.truth.never_fires)
        return compared(self._rows(arms), against, others, self._usual, 4.0, len(self.batches))

    def _rows(self, arms: Mapping[str, frozenset[str]]) -> list[AttemptRow]:
        run = hashlib.sha256(self._random.randbytes(8)).hexdigest()
        rows: list[AttemptRow] = []
        for repetition in range(REPEAT):
            for number in range(self.truth.tasks):
                for arm in self._random.sample(sorted(arms), len(arms)):
                    rows.append(self._row(run, len(rows) + 1, repetition, number, arm, arms[arm]))
        return rows

    def _row(
        self, run: str, attempt: int, repetition: int, task: int, arm: str, flags: frozenset[str]
    ) -> AttemptRow:
        needs = 2_000 * (1 + task) * self.truth.factor(flags)
        tokens = round(needs * math.exp(self._random.gauss(0, self.truth.noise)))
        return AttemptRow(
            task=f"task-{task}",
            family=f"task-{task}",
            protected=False,
            repetition=repetition,
            run=run,
            attempt=attempt,
            arm=arm,
            outcome="solved" if self.truth.solves(task, flags) else "failed",
            incident=False,
            cost_usd=0.0,
            tokens=tokens,
            time_ms=tokens,
            suite_sha256=SUITE,
            isolation=None,
        )


def found_in(
    truth: Truth,
    free: Collection[str],
    now: frozenset[str] = frozenset(),
    *,
    seed: int = 0,
    fixed: frozenset[str] = frozenset(),
) -> tuple[Found, Played]:
    bench, found = Played(truth, seed), Found()
    search(bench, free, now, seed, found, fixed=fixed)
    return found, bench


def test_one_that_helps_stays_and_one_that_breaks_tasks_goes() -> None:
    truth = Truth(tokens={on(FILTERS): 0.6}, loses={on(CACHE): (1, 2, 3, 4)})
    found, _ = found_in(truth, [FILTERS, CACHE, EVIDENCE])
    words = {flag: found.alone(flag) for flag in (FILTERS, CACHE, EVIDENCE)}
    assert {flag: seen and seen.word for flag, seen in words.items()} == {
        FILTERS: HELPS, CACHE: HARMS, EVIDENCE: SAME,
    }  # fmt: skip
    assert found.kept == on(FILTERS)
    assert found.last is not None and found.last.word == HELPS
    assert found.last.against == on()


def test_two_that_help_only_together_are_found() -> None:
    truth = Truth(tokens={on(FILTERS, EVIDENCE): 0.6})
    found, _ = found_in(truth, [FILTERS, CACHE, EVIDENCE])
    assert [found.alone(flag).word for flag in (FILTERS, EVIDENCE)] == [SAME, SAME]  # type: ignore[union-attr]
    assert found.kept == on(FILTERS, EVIDENCE)


def test_two_that_help_alone_and_not_together_leave_the_better_one() -> None:
    """Each one saves, and with both of them tasks are lost."""
    truth = Truth(
        tokens={on(FILTERS): 0.75, on(CACHE): 0.5}, loses={on(FILTERS, CACHE): (1, 2, 3, 4)}
    )
    found, _ = found_in(truth, [FILTERS, CACHE])
    assert found.kept == on(CACHE)


def test_the_second_of_two_that_do_the_same_is_needless() -> None:
    """Both save alone, but the second one adds nothing to the first."""
    truth = Truth(
        tokens={on(FILTERS): 0.6, on(CACHE): 0.6, on(FILTERS, CACHE): 1 / 0.6}, noise=0.05
    )
    found, _ = found_in(truth, [FILTERS, CACHE])
    assert found.kept is not None and len(found.kept) == 1


def test_one_that_never_changes_anything_is_not_tried_with_others() -> None:
    truth = Truth(tokens={on(FILTERS): 0.6}, never_fires=[RECIPES])
    found, bench = found_in(truth, [FILTERS, RECIPES, CACHE])
    assert found.alone(RECIPES) is not None
    assert RECIPES not in bench.fired
    after_the_first = [one for _, sets in bench.batches[1:] for one in sets]
    assert after_the_first and all(RECIPES not in one for one in after_the_first)


def test_one_that_needs_another_is_tried_with_it_and_goes_with_it() -> None:
    truth = Truth(tokens={on(DEFERRAL): 0.8, on(DEFERRAL, SHORTLIST): 0.6}, noise=0.05)
    found, bench = found_in(truth, [DEFERRAL, SHORTLIST])
    assert all(DEFERRAL in one for _, sets in bench.batches for one in sets if SHORTLIST in one)
    assert found.kept == on(DEFERRAL, SHORTLIST)
    # Without the first one the second does nothing, so both go together.
    assert without(on(DEFERRAL, SHORTLIST, CACHE), DEFERRAL) == on(CACHE)
    assert with_needs({SHORTLIST}) == on(DEFERRAL, SHORTLIST)
    assert all(needs <= set(TRIED) for needs in TRIED.values())


def test_more_solved_tasks_without_a_saving_is_a_word_of_its_own() -> None:
    truth = Truth(
        tokens={on(CHECK): 1.8}, unsolved=range(8), cures={on(CHECK): range(8)}, noise=0.05
    )
    found, _ = found_in(truth, [CHECK])
    # Eight tasks more, and still fewer tokens for each of them: the failed ones were for nothing.
    assert found.alone(CHECK).word == HELPS  # type: ignore[union-attr]
    dearer = Truth(
        tokens={on(CHECK): 4.0}, unsolved=range(8), cures={on(CHECK): range(8)}, noise=0.05
    )
    found, _ = found_in(dearer, [CHECK])
    assert found.alone(CHECK).word == SOLVES_MORE  # type: ignore[union-attr]


def test_what_is_switched_on_now_is_what_the_set_is_compared_with() -> None:
    """The same set again changes nothing, so nothing is compared any more."""
    truth = Truth(tokens={on(FILTERS): 0.6, on(CACHE): 1.6})
    found, bench = found_in(truth, [FILTERS, CACHE], now=on(CACHE))
    assert found.last is not None
    assert (found.last.on, found.last.against, found.last.word) == (on(FILTERS), on(CACHE), HELPS)
    found, bench = found_in(truth, [FILTERS, CACHE], now=on(FILTERS))
    assert (found.kept, found.last) == (on(FILTERS), None)
    assert all(against != on(FILTERS) or sets == [on()] for against, sets in bench.batches)


def test_what_the_person_has_switched_on_is_in_every_run() -> None:
    truth = Truth(tokens={on(FILTERS): 0.6, on(RULES): 1.3})
    found, bench = found_in(truth, [FILTERS, CACHE], fixed=on(RULES))
    assert all(RULES in one for against, sets in bench.batches for one in (against, *sets))
    assert found.kept == on(FILTERS)
    assert found.alone(FILTERS) is not None


def test_nothing_that_helps_leaves_everything_off() -> None:
    found, _ = found_in(Truth(), [FILTERS, CACHE, EVIDENCE])
    assert (found.kept, found.last) == (on(), None)
    # What is on now and brings nothing is compared with nothing at all.
    found, _ = found_in(Truth(tokens={on(CACHE): 1.6}), [FILTERS, CACHE], now=on(CACHE))
    assert found.kept == on()
    assert found.last is not None and found.last.word == HELPS


@pytest.mark.parametrize("sets", range(0, 40))
def test_a_small_budget_ends_the_search_and_never_begins_what_does_not_fit(sets: int) -> None:
    """`Played.compare` says no to a comparison without room. What was not tried has its name."""
    free = [FILTERS, CACHE, EVIDENCE, CHECK, RULES]
    truth = Truth(tokens={on(FILTERS): 0.6, on(CACHE, EVIDENCE): 0.7}, noise=0.05)
    bench, found = Played(truth, sets=sets), Found()
    try:
        search(bench, free, on(), 0, found)
    except NoRoom:
        assert found.last is None or found.kept is None
    if sets < 2 + LAST + 1:
        assert not found.tried and not bench.batches
    assert sorted(found.tried + found.not_tried) == sorted(free)
    assert all(found.alone(flag) is not None for flag in found.tried)
    if sets >= 2 + LAST + len(free):
        assert not found.not_tried


def test_the_order_is_chosen_by_nobody_and_is_the_same_again() -> None:
    orders = {tuple(seeded(TRIED, seed)) for seed in range(20)}
    assert len(orders) > 15
    assert seeded(TRIED, 7) == seeded(reversed(list(TRIED)), 7)
    truth = Truth(tokens={on(FILTERS): 0.6})
    one, other = (
        found_in(truth, [FILTERS, CACHE], seed=3),
        found_in(truth, [CACHE, FILTERS], seed=3),
    )
    assert one[0] == other[0]
    assert one[1].batches == other[1].batches


def test_hundreds_of_searches_seldom_find_what_is_not_there_and_mostly_what_is() -> None:
    """Six switches. In the first truth nothing helps. In the second one a switch saves 35 % and
    another one breaks a task."""
    free = [FILTERS, CACHE, EVIDENCE, CHECK, RULES, RECIPES]
    count = 20
    wrong = 0
    for seed in range(count):
        found, _ = found_in(Truth(noise=0.2), free, seed=seed)
        wrong += found.last is not None
    assert wrong <= 1
    truth = Truth(tokens={on(FILTERS): 0.65}, loses={on(CACHE): (3,)}, noise=0.2)
    hits = harmful = 0
    for seed in range(count):
        found, _ = found_in(truth, free, seed=seed)
        kept = found.kept or on()
        hits += FILTERS in kept and found.last is not None and found.last.word == HELPS
        harmful += CACHE in kept
    assert (hits >= 19, harmful) == (True, 0), (hits, harmful)
