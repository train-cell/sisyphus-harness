"""The order of the search and what its verdicts mean. Pure rules: no kernel and no arm is
needed."""

from __future__ import annotations

from harness_evolve.flaglab.search import (
    Result,
    alone,
    best_of,
    eliminate,
    pool_after_alone,
    seeded,
    together,
)

GOOD = "lab.memory.hybrid"
BAD = "lab.context.trim"
DEAD = "lab.never.called"
ALPHA = "lab.pair.a"
BETA = "lab.pair.b"
GREEK = "λαβ.σύνθεση.γρήγορη"


def result(
    flags: frozenset[str], verdict: str, ran: set[str] | None = None, score: float = 0.0
) -> Result:
    return Result(flags, verdict, frozenset(ran if ran is not None else flags), score)


def test_alone_then_together() -> None:
    """Each flag alone, then the pairs of the pool."""
    flags = seeded([GOOD, BAD, DEAD], seed=7)
    singles = alone(flags)
    assert {next(iter(one)) for one in singles} == {GOOD, BAD, DEAD}
    assert all(len(one) == 1 for one in singles)

    pool = ["a", "b", "c"]
    assert together(pool) == (
        frozenset({"a", "b"}),
        frozenset({"a", "c"}),
        frozenset({"b", "c"}),
    )


def test_the_same_seed_gives_the_same_order() -> None:
    names = [GOOD, BAD, DEAD, ALPHA, BETA, GREEK]
    assert seeded(names, 41) == seeded(list(reversed(names)), 41)
    assert seeded(names, 41) == seeded(names, 41)


def test_another_seed_gives_another_order_and_no_flag_is_lost() -> None:
    names = [GOOD, BAD, DEAD, ALPHA, BETA, GREEK]
    first, second = seeded(names, 1), seeded(names, 2)
    assert first != second
    assert sorted(first) == sorted(second) == sorted(names)
    assert len(set(first)) == len(first)


def test_the_pool_keeps_what_ran_without_harm() -> None:
    """A flag with no effect alone can still help or harm together, so it stays in the pool. A flag
    that never ran is not in it, and neither is one that hurt."""
    alone_results = [
        result(frozenset({GOOD}), "better", ran={GOOD}),
        result(frozenset({ALPHA}), "undecided", ran={ALPHA}),
        result(frozenset({BAD}), "worse", ran={BAD}),
        result(frozenset({DEAD}), "undecided", ran=set()),
    ]
    assert set(pool_after_alone(alone_results, seed=3)) == {GOOD, ALPHA}


def test_the_best_set_is_the_largest_proven_gain_and_ties_go_to_the_smaller() -> None:
    better_one = result(frozenset({GOOD}), "better", score=0.10)
    better_pair = result(frozenset({GOOD, ALPHA}), "better", score=0.10)
    worse = result(frozenset({BAD}), "worse", score=0.50)
    assert best_of([better_one, better_pair, worse], seed=5) == better_one
    assert best_of([worse], seed=5) is None
    assert best_of([result(frozenset({GOOD}), "undecided", score=0.4)], seed=5) is None


def test_two_flags_that_do_the_same_thing_do_not_both_go() -> None:
    """Each of the two alone is enough for the gain. Taking away one leaves the gain, so it goes,
    and the other one is then the best set; taking that one away is worse, so it stays. Comparing
    every removal with the full set at once would take both away and lose the gain."""
    first, second = "lab.same.one", "lab.same.two"

    def judge(current: frozenset[str], without: frozenset[str]) -> str:
        has_gain = bool(current & {first, second})
        return "worse" if has_gain and not (without & {first, second}) else "undecided"

    kept = eliminate(frozenset({first, second}), seed=4, judge=judge)
    assert len(kept) == 1
    assert kept < {first, second}


def test_a_flag_that_is_needed_stays_and_the_rest_goes() -> None:
    def judge(current: frozenset[str], without: frozenset[str]) -> str:
        return "worse" if GOOD in current and GOOD not in without else "undecided"

    assert eliminate(frozenset({GOOD, ALPHA}), seed=2, judge=judge) == frozenset({GOOD})


def test_two_flags_that_help_only_together_both_stay() -> None:
    def judge(current: frozenset[str], without: frozenset[str]) -> str:
        return "worse" if current == {GOOD, ALPHA} and without != current else "undecided"

    assert eliminate(frozenset({GOOD, ALPHA}), seed=6, judge=judge) == frozenset({GOOD, ALPHA})


def test_each_removal_is_judged_against_what_is_left_after_the_last_one() -> None:
    """A removal that is not worse becomes the new best set: the next one is compared with it."""
    seen: list[tuple[frozenset[str], frozenset[str]]] = []

    def judge(current: frozenset[str], without: frozenset[str]) -> str:
        seen.append((current, without))
        return "undecided"

    assert eliminate(frozenset({GOOD, ALPHA}), seed=8, judge=judge) == frozenset()
    assert len(seen) == 2
    assert seen[0][0] == frozenset({GOOD, ALPHA})
    assert seen[1][0] == seen[0][1]
    assert seen[1][1] == frozenset()


def test_greek_flag_names_keep_their_order_like_english_ones() -> None:
    names = [GREEK, GOOD, BAD]
    assert sorted(seeded(names, 9)) == sorted(names)
    assert seeded(names, 9) == seeded(names, 9)
