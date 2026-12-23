"""What is declared before the first run (plan §11.4, H11)."""

from typing import Any

import pytest
from harness_eval.stats import Claim, ComparisonPlan, Metric, StatsError, pairs_needed

SUITE = "a" * 64


def plan(**changes: Any) -> ComparisonPlan:
    fields: dict[str, Any] = {
        "claim": Claim.PROMOTION,
        "primary": Metric.TOKENS,
        "baseline": "ours",
        "candidates": ("lean",),
        "noise": (("ours", "ours again"),),
        "tasks": ("py-bug", "λίστα-αγορών"),
        "repetitions": 3,
        "suites": (SUITE,),
    }
    return ComparisonPlan(**{**fields, **changes})


def test_the_table_of_the_plan_follows_from_its_assumptions() -> None:
    """20% of the pairs differ, 5% one-sided, 80% power: about 125, 500 and 3,100."""
    assert [pairs_needed(claim.margin) for claim in Claim] == [124, 495, 3092]
    for claim, printed in zip(Claim, (125, 500, 3100), strict=True):
        assert claim.pairs == printed
        assert pairs_needed(claim.margin) <= printed <= pairs_needed(claim.margin) * 1.02


def test_the_margins_are_ten_five_and_two_points() -> None:
    margins = {claim.label: claim.margin for claim in Claim}
    assert margins == {"promotion": 0.10, "release": 0.05, "public statement": 0.02}


def test_more_pairs_that_differ_need_a_larger_sample() -> None:
    assert pairs_needed(0.10, differing=0.4) == 248
    assert pairs_needed(0.10, power=0.9) > pairs_needed(0.10)
    for wrong in ({"margin": 0.0}, {"margin": 0.1, "differing": 0.0}, {"margin": 0.1, "power": 1}):
        with pytest.raises(ValueError):
            pairs_needed(**wrong)


def test_a_plan_keeps_what_was_declared() -> None:
    declared = plan(candidates=("lean", "bold"), target=0.85, looks=2)
    assert declared.arms == ("ours", "lean", "bold", "ours again")
    assert declared.target == 0.85


@pytest.mark.parametrize(
    "changes",
    [
        {"candidates": ()},
        {"candidates": ("lean", "lean")},
        {"candidates": ("ours",)},
        {"candidates": ("",)},
        {"tasks": ()},
        {"tasks": ("α", "α")},
        {"repetitions": 0},
        {"repetitions": True},
        {"suites": ()},
        {"suites": ("abc",)},
        {"suites": (SUITE, SUITE)},
        {"target": 1.01},
        {"target": 0.0},
        {"target": float("nan")},
        {"target": 0.85, "primary": Metric.SUCCESS},
        {"looks": 0},
        {"looks": 1.5},
        {"noise": (("ours", "lean"),)},
        {"noise": (("ours", "ours"),)},
        {"noise": (("somebody", "somebody again"),)},
        {"noise": (("lean", "lean again"),)},
        {"noise": (("ours", "x"), ("lean", "x"))},
        {"claim": "promotion"},
        {"primary": "tokens"},
    ],
)
def test_a_wrong_plan_is_refused(changes: dict[str, Any]) -> None:
    with pytest.raises(StatsError) as caught:
        plan(**changes)
    assert caught.value.code == "ERR_STATS_PLAN"


def test_two_writings_of_one_greek_name_are_one_name() -> None:
    composed, split = "μνήμη", "μνη\u0301μη"
    assert plan(tasks=(split,)).tasks == (composed,)
    with pytest.raises(StatsError):
        plan(tasks=(composed, split))


def test_a_plan_without_a_noise_band_can_be_written_but_says_so() -> None:
    assert plan(noise=()).noise == ()
