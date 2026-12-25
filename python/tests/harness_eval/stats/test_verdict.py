"""Better, worse or undecided (plan §1.2, §4 rule 5, §10.3, §11.4, H11)."""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from functools import lru_cache

import pytest
from harness_eval.stats import (
    AttemptRow,
    Claim,
    Comparison,
    Evaluation,
    Metric,
    Typical,
    evaluate,
)
from harness_eval.stats.verdict import holm
from tests.harness_eval.stats.synthetic import (
    EARLIER_RUN,
    OPEN_SUITE,
    change,
    fixed_rows,
    plan_for,
    row,
    tasks_of,
    tokens_of,
    typical_for,
)

LARGE = (1,) * 125
SAME = (0.96, 1.0)
SOLVED = (1.0, 1.0)
AGAIN = {"ours": SAME, "ours again": SAME}


@lru_cache(maxsize=32)
def _judged(
    shape: tuple[int, ...],
    arms: tuple[tuple[str, tuple[float, float]], ...],
    primary: Metric,
    claim: Claim,
    target: float,
) -> Evaluation:
    names = [name for name, _ in arms]
    rows = fixed_rows(shape, {**AGAIN, **dict(arms)})
    return evaluate(rows, plan_for(shape, names, primary=primary, claim=claim, target=target))


def judged(
    arms: Mapping[str, tuple[float, float]],
    shape: Sequence[int] = LARGE,
    primary: Metric = Metric.TOKENS,
    claim: Claim = Claim.PROMOTION,
    target: float = 1.0,
) -> Comparison:
    """The first of the arms, judged with `(share solved, factor of the tokens)` for each."""
    result = _judged(tuple(shape), tuple(arms.items()), primary, claim, target)
    return result.of(next(iter(arms)))


def codes(comparison: Comparison) -> list[str]:
    return [reason.code for reason in comparison.reasons]


def test_a_cheaper_arm_of_equal_quality_is_better() -> None:
    result = judged({"lean": (0.96, 0.8)})
    assert result.verdict == "better"
    assert codes(result) == ["not-worse-proven", "gain-proven"]
    tokens = result.ratios[Metric.TOKENS].per_solved
    assert tokens is not None
    assert tokens.estimate == pytest.approx(0.8, abs=0.001)
    assert tokens.upper is not None and 0.8 < tokens.upper < 0.95


def test_the_same_arm_again_is_undecided() -> None:
    result = judged({"lean": SAME})
    assert result.verdict == "undecided"
    assert codes(result) == ["gain-inside-noise", "gain-not-proven", "not-worse-proven"]


def test_all_solved_against_all_solved_in_36_tasks_proves_nothing_yet() -> None:
    """36 of 36 meet 36 of 36 with a large saving. No loss was seen, and in 18 families a loss of
    ten points is not even excluded. In 30 families it is, but 108 runs are not 125."""
    for shape, is_excluded in ((OPEN_SUITE, True), ((1, 2, 3) * 6, False), ((1,) * 36, True)):
        arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)}
        result = evaluate(fixed_rows(shape, arms), plan_for(shape)).of("lean")
        assert (result.wins, result.losses, result.ties) == (0, 0, 36)
        assert (result.pairs, result.tasks, result.families) == (108, 36, len(shape))
        assert result.verdict == "undecided"
        assert codes(result)[0] == "sample-too-small"
        assert "108 pairs" in result.reasons[0].text and "125" in result.reasons[0].text
        assert result.success is not None and result.success.lower is not None
        assert result.success.estimate == 0.0
        assert is_excluded == (result.success.lower > -0.10)
        assert ("loss-not-excluded" in codes(result)) != is_excluded


def test_pairs_are_runs_and_the_families_decide_through_the_bound() -> None:
    """The same 126 tasks with 378 pairs. In 42 families the saving is proven, in 14 no loss of ten
    points can be excluded, however many pairs there are."""
    arms = {"ours": SOLVED, "ours again": SOLVED, "lean": (1.0, 0.4)}
    many, few = ((3,) * 42, (9,) * 14)
    good = evaluate(fixed_rows(many, arms), plan_for(many)).of("lean")
    assert (good.pairs, good.tasks, good.families, good.families_at_least) == (378, 126, 42, 29)
    assert good.verdict == "better"
    bad = evaluate(fixed_rows(few, arms), plan_for(few)).of("lean")
    assert (bad.pairs, bad.tasks, bad.families) == (378, 126, 14)
    assert bad.verdict == "undecided"
    assert codes(bad)[0] == "loss-not-excluded"
    assert "29 families" in bad.reasons[0].text


def test_more_repetitions_give_the_pairs_of_the_claim() -> None:
    arms = {"ours": SOLVED, "ours again": SOLVED, "lean": (1.0, 0.3)}
    shape = (1,) * 40
    three = evaluate(fixed_rows(shape, arms), plan_for(shape)).of("lean")
    five = evaluate(fixed_rows(shape, arms, 5), plan_for(shape, repetitions=5)).of("lean")
    assert (three.pairs, three.verdict) == (120, "undecided")
    assert (five.pairs, five.verdict) == (200, "better")


def test_a_stronger_claim_needs_a_larger_sample() -> None:
    for claim, families in ((Claim.RELEASE, 59), (Claim.PUBLIC_STATEMENT, 149)):
        result = judged({"lean": (0.96, 0.8)}, claim=claim)
        assert result.verdict == "undecided"
        assert codes(result)[0] == "sample-too-small"
        assert f"{claim.pairs:,}" in result.reasons[0].text
        assert result.families_at_least == families


def test_the_target_of_the_claim_is_what_the_bound_must_reach() -> None:
    """17% less was seen, but the bound does not reach the promised 15%."""
    assert judged({"lean": (0.96, 0.83)}).verdict == "better"
    assert judged({"lean": (0.96, 0.83)}, target=0.85).verdict == "undecided"
    assert judged({"lean": (0.96, 0.65)}, target=0.85).verdict == "better"
    assert judged({"lean": (0.96, 0.65)}, target=0.65).verdict == "undecided"


def test_a_loss_that_the_bound_supports_is_worse_whatever_was_saved() -> None:
    result = judged({"lean": (0.80, 0.3)})
    assert result.verdict == "worse"
    assert codes(result)[0] == "loss-proven"


def test_a_supported_loss_inside_the_margin_is_still_worse() -> None:
    """Five of 125 tasks are lost and none is won. A loss of ten points is excluded and the saving
    is proven, so every part of a win is there. The proven loss still decides."""
    result = judged({"lean": (0.92, 0.3)})
    assert (result.wins, result.losses) == (0, 5)
    assert result.success is not None
    assert result.success.lower is not None and result.success.lower > -0.10
    assert result.success.upper is not None and result.success.upper < 0
    assert codes(result) == ["loss-proven", "not-worse-proven", "gain-proven"]
    assert result.verdict == "worse"


def _family_rows(sizes: Sequence[int]) -> list[AttemptRow]:
    """Families that differ in their ratio and in their success; siblings are alike."""
    names = dict.fromkeys(family for _, family in tasks_of(sizes))
    families = {family: number for number, family in enumerate(names)}
    found = []
    for item in fixed_rows(sizes, {**AGAIN, "lean": SAME}):
        kind = families[item.family]
        factor = 0.5 + kind / 20 if item.arm == "lean" else 1.0
        solved = item.arm != "lean" or item.repetition < 1 + kind % 3
        found.append(
            row(item.task, item.family, item.arm, item.repetition, attempt=item.attempt,
                solved=solved, tokens=round(100_000 * factor))
        )  # fmt: skip
    return found


def _even(shape: Sequence[int]) -> dict[Metric, Typical]:
    tokens = Typical((EARLIER_RUN,), {task: 100_000 for task, _ in tasks_of(shape)})
    return {Metric.TOKENS: tokens}


def test_every_family_counts_once_in_every_effect() -> None:
    """Three equal siblings say what one says. And a family of eight has the weight of a family of
    one, in the estimate, in both bounds and in the family that nobody saw."""
    shapes = ((1,) * 12, (3,) * 12, (8, 1, 1, 3, 1, 1, 1, 2, 1, 1, 1, 5))
    results = [
        evaluate(_family_rows(shape), plan_for(shape, typical=_even(shape))).of("lean")
        for shape in shapes
    ]
    assert [result.tasks for result in results] == [12, 36, 26]
    effects = [(r.success, r.ratios[Metric.TOKENS].per_solved) for r in results]
    for other in effects[1:]:
        for single, many in zip(effects[0], other, strict=True):
            assert single is not None and many is not None
            assert single.lower is not None and single.upper is not None
            assert single.lower < single.estimate < single.upper
            assert many.estimate == pytest.approx(single.estimate, abs=1e-9)
            assert many.lower == pytest.approx(single.lower, abs=1e-9)
            assert many.upper == pytest.approx(single.upper, abs=1e-9)
    means = [result.ratios[Metric.TOKENS].geometric_mean for result in results]
    assert means == pytest.approx([means[0]] * 3)


def test_a_large_family_that_is_lost_is_one_lost_family() -> None:
    """The review broke the old bound with it: one family of eight tasks in 25 is rare, and its
    loss was a loss of 25% of the tasks. Now it is what it is, one family of 30."""
    shape = (8, *(1,) * 29)
    rows = fixed_rows(shape, {**{k: SOLVED for k in AGAIN}, "lean": (1.0, 0.5)})
    family = tasks_of(shape)[0][1]
    lost = evaluate(change(rows, {"arm": "lean", "family": family}, outcome="failed"),
                    plan_for(shape)).of("lean")  # fmt: skip
    assert lost.losses == 8
    assert lost.success is not None
    assert lost.success.estimate == pytest.approx(-1 / 30)


def test_a_loss_that_cannot_be_excluded_is_undecided() -> None:
    """The candidate loses eleven of 125 tasks and wins five others: too few for a proof that it
    is worse, too many to exclude a loss of ten points."""
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.8)})
    tasks = [task for task, _ in tasks_of(LARGE)]
    for task in tasks[:11]:
        rows = change(rows, {"arm": "lean", "task": task}, outcome="failed")
    for task in tasks[-5:]:
        rows = change(rows, {"arm": "lean", "task": task}, outcome="solved")
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    assert (result.wins, result.losses) == (5, 11)
    assert result.verdict == "undecided"
    assert "loss-not-excluded" in codes(result)
    assert "gain-proven" in codes(result)


def test_an_arm_that_costs_more_is_worse_on_its_primary_outcome() -> None:
    result = judged({"lean": (0.96, 1.5)})
    assert result.verdict == "worse"
    assert codes(result)[0] == "cost-proven-higher"


def test_fewer_solved_tasks_raise_the_cost_of_a_solved_one() -> None:
    """10% less for each attempt, but half as many solved: 1.8 times as much for a solved task."""
    result = judged({"lean": (0.48, 0.9)})
    tokens = result.ratios[Metric.TOKENS]
    assert tokens.per_solved is not None
    assert tokens.geometric_mean == pytest.approx(0.9, abs=0.001)
    assert tokens.per_solved.estimate == pytest.approx(0.9 * 120 / 60, abs=0.01)
    assert result.verdict == "worse"


def test_cheaper_attempts_with_fewer_successes_are_not_cheaper() -> None:
    """Nine points are lost, which the margin may still allow, and 8% are saved for each attempt.
    For a solved task that is no saving."""
    result = judged({"lean": (0.87, 0.92)}, claim=Claim.PROMOTION)
    tokens = result.ratios[Metric.TOKENS].per_solved
    assert tokens is not None and tokens.estimate > 1
    assert "gain-not-proven" in codes(result)


def _allowed(cost: float, tokens: float) -> dict[Metric, float]:
    return {Metric.COST: cost, Metric.TOKENS: tokens}


def test_more_solved_tasks_win_when_the_price_is_allowed() -> None:
    """Success is primary: 55 points more are solved, and each attempt takes 10% more. For a solved
    task that is even less."""
    arms = {"ours": (0.4, 1.0), "ours again": (0.4, 1.0), "bold": (0.95, 1.1)}
    rows = fixed_rows(LARGE, arms)
    plan = plan_for(LARGE, ["bold"], primary=Metric.SUCCESS, allowed=_allowed(1.0, 1.0))
    result = evaluate(rows, plan).of("bold")
    assert result.verdict == "better"
    assert codes(result) == ["gain-proven", "price-proven", "price-proven"]


def test_a_price_above_the_allowed_one_is_no_win_proven_or_not_excluded() -> None:
    arms = {"ours": (0.8, 1.0), "ours again": (0.8, 1.0), "bold": (0.95, 1.5)}
    rows = fixed_rows(LARGE, arms)

    def with_allowed(cost: float, tokens: float) -> Comparison:
        plan = plan_for(LARGE, ["bold"], primary=Metric.SUCCESS, allowed=_allowed(cost, tokens))
        return evaluate(rows, plan).of("bold")

    ratio = with_allowed(2.0, 2.0).ratios[Metric.TOKENS].per_solved
    assert ratio is not None and ratio.upper is not None
    assert ratio.estimate == pytest.approx(1.5 * 100 / 119, abs=0.001)
    assert with_allowed(2.0, 2.0).verdict == "better"
    not_excluded = with_allowed(2.0, (ratio.estimate + ratio.upper) / 2)
    assert not_excluded.verdict == "undecided"
    assert "price-not-proven" in codes(not_excluded)
    proven = with_allowed(1.0, 2.0)
    assert proven.verdict == "undecided"
    assert "totals-disagree" in codes(proven)


def test_nine_times_the_tokens_are_no_win_for_success() -> None:
    """Hole 11 of the review: five families, all solved where none was, at nine times the price. For
    the bound that is four times, and the totals say what it was."""
    arms = {"ours": (0.2, 1.0), "ours again": (0.2, 1.0), "bold": (1.0, 9.0)}
    for shape in ((1,) * 5, LARGE):
        plan = plan_for(shape, ["bold"], primary=Metric.SUCCESS)
        result = evaluate(fixed_rows(shape, arms), plan).of("bold")
        assert result.verdict == "undecided"
        assert "totals-disagree" in codes(result)


def test_a_dearer_side_effect_is_named_with_the_win() -> None:
    """Tokens fall, and the time doubles. The reader has to know."""
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.6)})
    slow = [
        replace(item, time_ms=(item.time_ms or 0) * 4) if item.arm == "lean" else item
        for item in rows
    ]
    result = evaluate(slow, plan_for(LARGE)).of("lean")
    assert result.verdict == "better"
    assert codes(result)[-1] == "other-cost-higher"
    assert result.reasons[-1].text.startswith("time")


def test_an_unknown_cost_is_named_also_when_tokens_are_primary() -> None:
    """No arm has a price. When only one has, nothing wins: `test_money_unknown.py`."""
    rows = [
        replace(item, cost_usd=None) for item in fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.6)})
    ]
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    assert result.verdict == "better"
    assert codes(result) == ["not-worse-proven", "gain-proven", "ERR_STATS_UNKNOWN_VALUE"]
    assert result.reasons[-1].text.startswith("cost is unknown in 750 attempts")
    success = evaluate(rows, plan_for(LARGE, primary=Metric.SUCCESS)).of("lean")
    assert success.verdict == "undecided"
    assert "ERR_STATS_UNKNOWN_VALUE" in codes(success)


@pytest.mark.parametrize(
    ("families", "limit", "least"), [(30, 4.0, 52), (60, 4.0, 26), (125, 4.0, 13), (60, 2.0, 16)]
)
def test_few_families_can_prove_only_a_large_saving(
    families: int, limit: float, least: int
) -> None:
    """All is solved and every task saves the same share. A kind of family that nobody saw may cost
    the limit in every attempt and solve nothing, and by hand that leaves the saving `least`."""
    shape = (1,) * families
    unseen = 1 - 0.05 ** (1 / families)
    by_hand = 1 - ((1 - unseen) ** 2 - limit * unseen) / (1 - unseen)
    assert least - 1 < 100 * by_hand < least
    for saved, is_proven in ((least - 2, False), (least + 1, True)):
        arms = {"ours": SOLVED, "ours again": SOLVED, "lean": (1.0, 1 - saved / 100)}
        rows = fixed_rows(shape, arms, 5)
        result = evaluate(rows, plan_for(shape, repetitions=5, limit=limit)).of("lean")
        assert (result.verdict == "better") is is_proven
        assert ("gain-proven" in codes(result)) is is_proven


def test_an_attempt_above_the_limit_counts_as_the_limit_in_every_bound() -> None:
    """One of 375 attempts. It takes no claim away, whatever it has cost, and the reader learns of
    it. The estimate and the totals are the numbers as they are."""
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.6)})
    tasks = tasks_of(LARGE)
    attempt = next(r for r in rows if r.arm == "lean" and r.task == tasks[7][0])
    at_limit = change(rows, {"attempt": attempt.attempt}, tokens=4 * tokens_of(7))
    above = change(rows, {"attempt": attempt.attempt}, tokens=12 * tokens_of(7))
    capped, result = (evaluate(r, plan_for(LARGE)).of("lean") for r in (at_limit, above))
    assert (capped.verdict, result.verdict) == ("better", "better")
    limited, ratio = (one.ratios[Metric.TOKENS].per_solved for one in (capped, result))
    assert limited is not None and ratio is not None
    assert (ratio.lower, ratio.upper) == (limited.lower, limited.upper)
    assert ratio.upper is not None and limited.estimate < ratio.estimate < 0.7
    assert result.ratios[Metric.TOKENS].problem is None
    assert "attempts-above-limit" not in codes(capped)
    [remark] = [one.text for one in result.reasons if one.code == "attempts-above-limit"]
    assert remark.startswith("1 attempts used more than 4 times the typical tokens")
    assert tasks[7][0] in remark


def test_what_the_limit_hides_from_the_bound_the_totals_say() -> None:
    """The candidate runs away in one of twelve attempts, thirty times over. A bound with the limit
    still shows a saving, and all attempts together do not."""
    rows = fixed_rows(LARGE, {**{k: SOLVED for k in AGAIN}, "lean": (1.0, 0.5)})
    for index in range(0, 120, 4):
        one = {"arm": "lean", "task": tasks_of(LARGE)[index][0], "repetition": 1}
        rows = change(rows, one, tokens=30 * tokens_of(index))
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    ratio = result.ratios[Metric.TOKENS]
    assert ratio.per_solved is not None and ratio.per_solved.upper is not None
    assert ratio.per_solved.upper < 1 < ratio.per_solved.estimate
    assert result.verdict == "undecided"
    assert "totals-disagree" in codes(result)


def test_a_cheap_baseline_that_never_reaches_the_limit_can_prove_that_ours_is_dearer() -> None:
    """The candidate goes above the limit everywhere, and that is no way out of a loss."""
    rows = fixed_rows(LARGE, {**{k: SOLVED for k in AGAIN}, "wild": (1.0, 5.0)})
    result = evaluate(rows, plan_for(LARGE, ["wild"])).of("wild")
    assert result.verdict == "worse"
    ratio = result.ratios[Metric.TOKENS].per_solved
    assert ratio is not None and ratio.lower is not None and ratio.lower > 3


def test_a_loop_of_the_baseline_counts_with_the_limit_only() -> None:
    """The candidate must not win because the baseline ran away once."""
    rows = fixed_rows(LARGE, {**{k: SOLVED for k in AGAIN}, "lean": SOLVED})
    tasks = tasks_of(LARGE)
    looped, capped = rows, rows
    for index in range(20):
        one = {"arm": "ours", "task": tasks[index][0], "repetition": 1}
        looped = change(looped, one, tokens=100 * tokens_of(index))
        capped = change(capped, one, tokens=4 * tokens_of(index))
    results = [evaluate(r, plan_for(LARGE)).of("lean") for r in (looped, capped)]
    uppers = [r.ratios[Metric.TOKENS].per_solved for r in results]
    assert uppers[0] is not None and uppers[1] is not None
    assert uppers[0].upper == uppers[1].upper is not None
    assert uppers[0].estimate < 0.3 < uppers[1].estimate
    assert results[0].verdict == "undecided"


def test_a_rare_expensive_family_is_not_hidden_by_a_usual_saving() -> None:
    """The usual task takes 15% less, and six of 125 families take 3.9 times as much. The geometric
    mean still shows a saving; the total does not."""
    rows = fixed_rows(LARGE, {**{k: SOLVED for k in AGAIN}, "lean": (1.0, 0.85)})
    for index in range(0, 120, 20):
        rows = change(rows, {"arm": "lean", "task": tasks_of(LARGE)[index][0]},
                      tokens=round(3.9 * tokens_of(index)))  # fmt: skip
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    tokens = result.ratios[Metric.TOKENS]
    assert tokens.geometric_mean is not None and tokens.geometric_mean < 0.95
    assert tokens.per_solved is not None
    assert tokens.per_solved.estimate == pytest.approx(0.85 + 6 / 125 * 3.05, abs=0.001)
    assert result.verdict == "undecided"
    assert "gain-not-proven" in codes(result)


def test_a_saving_on_small_tasks_does_not_hide_a_loss_on_a_large_one() -> None:
    """Every other task takes half, but the one giant task makes the whole work dearer."""
    giant = tasks_of(LARGE)[0][0]
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.5)})
    rows = change(rows, {"task": giant}, tokens=100_000_000)
    rows = change(rows, {"task": giant, "arm": "lean"}, tokens=150_000_000)
    typical = typical_for(LARGE)
    values = {**typical[Metric.TOKENS].values, giant: 100_000_000}
    plan = plan_for(LARGE, typical={Metric.TOKENS: Typical((EARLIER_RUN,), values)})
    result = evaluate(rows, plan).of("lean")
    tokens = result.ratios[Metric.TOKENS]
    assert tokens.per_solved is not None and tokens.per_solved.upper is not None
    assert tokens.per_solved.upper < 0.7
    assert tokens.totals is not None and tokens.totals > 1.2
    assert result.verdict == "undecided"
    assert "totals-disagree" in codes(result)


def test_a_lost_protected_task_takes_the_win_away() -> None:
    task = plan_for(LARGE).tasks[3]
    plan = plan_for(LARGE, protected=[task])
    rows = fixed_rows(LARGE, {**{k: SOLVED for k in AGAIN}, "lean": (1.0, 0.8)})
    rows = change(rows, {"task": task}, protected=True)
    kept = evaluate(rows, plan).of("lean")
    assert (kept.verdict, kept.protected_lost) == ("better", ())
    lost = change(rows, {"task": task, "arm": "lean", "repetition": 1}, outcome="failed")
    result = evaluate(lost, plan).of("lean")
    assert (result.verdict, result.protected_lost) == ("undecided", (task,))
    assert "protected-lost" in codes(result)


def test_a_part_of_a_suite_is_never_better() -> None:
    rows = fixed_rows(LARGE, {**{k: SOLVED for k in AGAIN}, "lean": (1.0, 0.6)})
    task = tasks_of(LARGE)[-1][0]
    whole = evaluate(rows, plan_for(LARGE)).of("lean")
    plan = plan_for(LARGE, left_out={task: "its grader is broken"})
    evaluation = evaluate([r for r in rows if r.task != task], plan)
    part = evaluation.of("lean")
    assert (whole.verdict, part.verdict) == ("better", "undecided")
    assert (part.tasks, part.pairs) == (124, 372)
    assert "part-of-suite" in codes(part)
    assert "its grader is broken" in evaluation.text()


def test_holm_steps_down_over_the_declared_list() -> None:
    """Checked by hand: 0.01*4, then the largest so far of 0.02*3, 0.03*2 and 0.5*1."""
    corrected = holm({"c": 0.03, "a": 0.01, "d": 0.5, "b": 0.02})
    assert corrected == pytest.approx({"a": 0.04, "b": 0.06, "c": 0.06, "d": 0.5})
    assert holm({"a": 0.6, "b": 0.7}) == {"a": 1.0, "b": 1.0}


def test_a_win_among_many_candidates_needs_more_proof() -> None:
    """The gain alone would do. Among twenty declared candidates it does not, also when the
    others have no rows at all: they stay in the list."""
    shape = (1,) * 42
    arms = {"ours": (0.5, 1.0), "ours again": (0.5, 1.0), "bold": (0.70, 0.5)}
    rows = fixed_rows(shape, arms)
    alone = evaluate(rows, plan_for(shape, ["bold"], primary=Metric.SUCCESS)).of("bold")
    others = [f"other-{index}" for index in range(39)]
    plan = plan_for(shape, ["bold", *others], primary=Metric.SUCCESS)
    many = evaluate(rows, plan)
    assert alone.verdict == "better"
    assert alone.p == alone.p_corrected == many.of("bold").p
    assert many.of("bold").p_corrected == pytest.approx(40 * alone.p)
    assert many.of("bold").verdict == "undecided"
    assert "several-candidates" in codes(many.of("bold"))
    assert many.of("other-3").verdict == "undecided"
    assert codes(many.of("other-3"))[0] == "ERR_STATS_PAIR_MISSING"


def test_the_weakest_part_of_a_claim_sets_its_chance() -> None:
    """The saving is beyond doubt, but seven lost and five won tasks leave some doubt about the
    margin. The correction for several candidates must start from that doubt."""
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.4)})
    tasks = [task for task, _ in tasks_of(LARGE)]
    for task in tasks[:7]:
        rows = change(rows, {"arm": "lean", "task": task}, outcome="failed")
    for task in tasks[-5:]:
        rows = change(rows, {"arm": "lean", "task": task}, outcome="solved")
    alone = evaluate(rows, plan_for(LARGE))
    (evidence,) = alone.evidence
    saving = evidence.bounds(Metric.TOKENS)
    assert evidence.success is not None and saving is not None
    margin, gain = evidence.success.p_above(-0.10), saving.p_below(0.0)
    assert gain < 0.001 < margin < 0.05
    assert alone.of("lean").p == margin
    assert alone.of("lean").verdict == "better"
    plan = plan_for(LARGE, ["lean", *(f"other-{index}" for index in range(30))])
    many = evaluate(rows, plan).of("lean")
    assert many.p_corrected == pytest.approx(31 * margin)
    assert many.verdict == "undecided"


def test_each_look_at_a_growing_sample_gets_its_share() -> None:
    shape = (1,) * 42
    arms = {"ours": (0.5, 1.0), "ours again": (0.5, 1.0), "bold": (0.70, 0.5)}
    rows = fixed_rows(shape, arms)
    plan = plan_for(shape, ["bold"], primary=Metric.SUCCESS)
    once = evaluate(rows, plan).of("bold")
    often = evaluate(rows, replace(plan, looks=40)).of("bold")
    assert (once.verdict, once.level) == ("better", 0.05)
    assert (often.verdict, often.level) == ("undecided", 0.05 / 40)
    assert often.p == once.p
