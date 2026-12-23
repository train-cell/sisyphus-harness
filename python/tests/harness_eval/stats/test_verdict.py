"""Better, worse or undecided (plan §1.2, §4 rule 5, §10.3, §11.4, H11)."""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from functools import lru_cache

import pytest
from harness_eval.stats import AttemptRow, Claim, Comparison, Evaluation, Metric, evaluate
from harness_eval.stats.verdict import holm
from tests.harness_eval.stats.synthetic import (
    OPEN_SUITE,
    change,
    fixed_rows,
    plan_for,
    row,
    tasks_of,
)

LARGE = (1,) * 125
SAME = (0.96, 1.0)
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
    assert tokens.upper is not None and 0.8 < tokens.upper < 0.9


def test_the_same_arm_again_is_undecided() -> None:
    result = judged({"lean": SAME})
    assert result.verdict == "undecided"
    assert codes(result) == ["gain-inside-noise", "gain-not-proven", "not-worse-proven"]


def test_all_solved_against_all_solved_in_36_tasks_proves_nothing_yet() -> None:
    """36 of 36 meet 36 of 36 with a large saving. No loss was seen, but in families of one to
    three tasks a loss of ten points is not even excluded, and a promotion needs 125 pairs."""
    for shape in (OPEN_SUITE, (1, 2, 3) * 6, (1,) * 36):
        arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)}
        result = evaluate(fixed_rows(shape, arms), plan_for(shape)).of("lean")
        assert (result.wins, result.losses, result.ties) == (0, 0, 36)
        assert result.verdict == "undecided"
        assert codes(result)[0] == "sample-too-small"
        assert f"{len(shape)} independent pairs" in result.reasons[0].text
        assert "125" in result.reasons[0].text
        assert result.success is not None and result.success.lower is not None
        assert result.success.estimate == 0.0
        is_excluded = result.success.lower > -0.10
        assert is_excluded == (shape == (1,) * 36)
        assert ("loss-not-excluded" in codes(result)) != is_excluded


def test_siblings_and_repetitions_do_not_make_a_sample_larger() -> None:
    """126 tasks and 630 attempts for each arm, but only 42 families."""
    shape = (3,) * 42
    arms = {"ours": SAME, "ours again": SAME, "lean": (0.96, 0.5)}
    rows = fixed_rows(shape, arms, repetitions=5)
    result = evaluate(rows, plan_for(shape, repetitions=5)).of("lean")
    assert (result.tasks, result.families, result.repetitions) == (126, 42, 5)
    assert result.verdict == "undecided"
    assert codes(result)[0] == "sample-too-small"


def test_a_stronger_claim_needs_a_larger_sample() -> None:
    for claim in (Claim.RELEASE, Claim.PUBLIC_STATEMENT):
        result = judged({"lean": (0.96, 0.8)}, claim=claim)
        assert result.verdict == "undecided"
        assert codes(result)[0] == "sample-too-small"
        assert f"{claim.pairs:,}" in result.reasons[0].text


def test_the_target_of_the_claim_is_what_the_bound_must_reach() -> None:
    """17% less was seen, but the bound does not reach the promised 15%."""
    assert judged({"lean": (0.96, 0.83)}).verdict == "better"
    assert judged({"lean": (0.96, 0.83)}, target=0.85).verdict == "undecided"
    assert judged({"lean": (0.96, 0.7)}, target=0.85).verdict == "better"
    assert judged({"lean": (0.96, 0.7)}, target=0.70).verdict == "undecided"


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


def _family_rows(siblings: int) -> list[AttemptRow]:
    """Twelve families that differ in their ratio and in their success; siblings are alike."""
    found = []
    for arm in ("ours", "ours again", "lean"):
        number = 0
        for index, (task, family) in enumerate(tasks_of((siblings,) * 12)):
            kind = index // siblings
            factor = 0.5 + kind / 20 if arm == "lean" else 1.0
            for repetition in range(3):
                number += 1
                solved = arm != "lean" or repetition < 1 + kind % 3
                found.append(
                    row(task, family, arm, repetition, attempt=number, solved=solved,
                        tokens=round(100_000 * factor))
                )  # fmt: skip
    return found


def test_siblings_change_no_bound_of_any_metric() -> None:
    """Three equal siblings in each family say what one says, for success and for every ratio."""
    one, three = (
        evaluate(_family_rows(size), plan_for((size,) * 12)).of("lean") for size in (1, 3)
    )
    assert (one.tasks, three.tasks) == (12, 36)
    pairs = [(one.success, three.success)]
    for metric, ratio in one.ratios.items():
        pairs += [
            (ratio.per_task, three.ratios[metric].per_task),
            (ratio.per_solved, three.ratios[metric].per_solved),
        ]
    for single, many in pairs:
        assert single is not None and many is not None
        assert single.lower is not None and single.upper is not None
        assert single.lower < single.estimate < single.upper
        assert many.lower == pytest.approx(single.lower, abs=1e-9)
        assert many.upper == pytest.approx(single.upper, abs=1e-9)


def test_a_loss_that_cannot_be_excluded_is_undecided() -> None:
    """The candidate loses eleven of 125 tasks and wins five others: too few for a proof that it
    is worse, too many to exclude a loss of ten points."""
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.8)})
    tasks = plan_for(LARGE).tasks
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
    result = judged({"lean": (0.48, 0.9)}, shape=OPEN_SUITE)
    tokens = result.ratios[Metric.TOKENS]
    assert tokens.per_task is not None and tokens.per_solved is not None
    assert tokens.per_task.estimate == pytest.approx(0.9, abs=0.001)
    assert tokens.per_solved.estimate == pytest.approx(0.9 * 35 / 17, abs=0.01)


def test_more_solved_tasks_win_when_success_is_the_primary_outcome() -> None:
    arms = {"ours": (0.4, 1.0), "ours again": (0.4, 1.0), "bold": (0.95, 1.2)}
    plan = plan_for(OPEN_SUITE, ["bold"], primary=Metric.SUCCESS)
    result = evaluate(fixed_rows(OPEN_SUITE, arms), plan).of("bold")
    assert result.verdict == "better"
    assert "gain-proven" in codes(result)


def test_a_dearer_side_effect_is_named_with_the_win() -> None:
    arms = {"ours": (0.4, 1.0), "ours again": (0.4, 1.0), "bold": (0.95, 9.0)}
    plan = plan_for(OPEN_SUITE, ["bold"], primary=Metric.SUCCESS)
    result = evaluate(fixed_rows(OPEN_SUITE, arms), plan).of("bold")
    assert result.verdict == "better"
    assert codes(result).count("other-cost-higher") == 3


def test_a_saving_on_small_tasks_does_not_hide_a_loss_on_a_large_one() -> None:
    """The mean ratio falls by half, but the one giant task makes the whole work dearer."""
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.5)})
    giant = plan_for(LARGE).tasks[0]
    rows = change(rows, {"task": giant}, tokens=100_000_000)
    rows = change(rows, {"task": giant, "arm": "lean"}, tokens=150_000_000)
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    tokens = result.ratios[Metric.TOKENS]
    assert tokens.per_solved is not None and tokens.per_solved.upper is not None
    assert tokens.per_solved.upper < 0.7
    assert tokens.totals is not None and tokens.totals > 1.2
    assert result.verdict == "undecided"
    assert "totals-disagree" in codes(result)


def _with_protected(rows: list[AttemptRow], task: str) -> list[AttemptRow]:
    return change(rows, {"task": task}, protected=True)


def test_a_lost_protected_task_takes_the_win_away() -> None:
    task = plan_for(LARGE).tasks[3]
    rows = _with_protected(fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.8)}), task)
    kept = evaluate(rows, plan_for(LARGE)).of("lean")
    assert (kept.verdict, kept.protected_lost) == ("better", ())
    lost = change(rows, {"task": task, "arm": "lean", "repetition": 1}, outcome="failed")
    result = evaluate(lost, plan_for(LARGE)).of("lean")
    assert (result.verdict, result.protected_lost) == ("undecided", (task,))
    assert "protected-lost" in codes(result)


def test_holm_steps_down_over_the_declared_list() -> None:
    """Checked by hand: 0.01*4, then the largest so far of 0.02*3, 0.03*2 and 0.5*1."""
    corrected = holm({"c": 0.03, "a": 0.01, "d": 0.5, "b": 0.02})
    assert corrected == pytest.approx({"a": 0.04, "b": 0.06, "c": 0.06, "d": 0.5})
    assert holm({"a": 0.6, "b": 0.7}) == {"a": 1.0, "b": 1.0}


def test_a_win_among_many_candidates_needs_more_proof() -> None:
    """The gain alone would do. Among twenty declared candidates it does not, also when the
    others have no rows at all: they stay in the list."""
    shape = (1,) * 14
    arms = {"ours": (0.0, 1.0), "ours again": (0.0, 1.0), "bold": (0.65, 1.0)}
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
    rows = fixed_rows(LARGE, {**AGAIN, "lean": (0.96, 0.6)})
    tasks = plan_for(LARGE).tasks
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
    shape = (1,) * 14
    arms = {"ours": (0.0, 1.0), "ours again": (0.0, 1.0), "bold": (0.65, 1.0)}
    rows = fixed_rows(shape, arms)
    plan = plan_for(shape, ["bold"], primary=Metric.SUCCESS)
    once = evaluate(rows, plan).of("bold")
    often = evaluate(rows, replace(plan, looks=40)).of("bold")
    assert (once.verdict, once.level) == ("better", 0.05)
    assert (often.verdict, often.level) == ("undecided", 0.05 / 40)
    assert often.p == once.p
