"""A plan may say before the runs that the cost in money is unknown (plan §11.3, §11.4, H8, H11).

"Unknown cost stays unknown. Local work is never reported as free." A local model has no price. Its
claim about success is then guarded by tokens and by time together, and every result says so.
"""

import json
from collections.abc import Mapping, Sequence
from dataclasses import replace
from typing import Any

import pytest
from harness_eval.stats import (
    AttemptRow,
    Claim,
    Comparison,
    ComparisonPlan,
    Metric,
    StatsError,
    evaluate,
)
from tests.harness_eval.stats.synthetic import change, fixed_rows, plan_for, typical_for

LARGE = (1,) * 125
WEAK = (0.4, 1.0)
ARMS = {"ours": WEAK, "ours again": WEAK, "λιτό": (0.95, 1.1)}
GUARDS = {Metric.TOKENS: 1.2, Metric.TIME: 1.2}
PRICED = {Metric.TOKENS: 1.2, Metric.COST: 1.2}


def without_price(rows: Sequence[AttemptRow]) -> list[AttemptRow]:
    return [replace(row, cost_usd=None) for row in rows]


def plan(money_unknown: bool = True, **changes: Any) -> ComparisonPlan:
    typical = typical_for(LARGE)
    if money_unknown:
        del typical[Metric.COST]
    fields: dict[str, Any] = {
        "primary": Metric.SUCCESS,
        "allowed": GUARDS if money_unknown else PRICED,
        "typical": typical,
        "money_unknown": money_unknown,
    }
    return plan_for(LARGE, ["λιτό"], **{**fields, **changes})


def judged(rows: Sequence[AttemptRow], declared: ComparisonPlan) -> Comparison:
    return evaluate(rows, declared).of("λιτό")


def codes(comparison: Comparison) -> list[str]:
    return [reason.code for reason in comparison.reasons]


def remarks(comparison: Comparison) -> dict[str, str]:
    return {remark.code: remark.text for remark in comparison.remarks}


def test_a_declared_unknown_price_lets_tokens_and_time_guard_a_gain() -> None:
    rows = without_price(fixed_rows(LARGE, ARMS))
    result = judged(rows, plan())
    assert result.verdict == "better"
    assert codes(result) == ["gain-proven", "price-proven", "price-proven"]
    guards = " ".join(reason.text for reason in result.reasons)
    assert "tokens per solved task" in guards and "time per solved task" in guards
    assert remarks(result)["money-unknown"].startswith("cost in money unknown")
    assert "free" in remarks(result)["money-unknown"]
    assert result.cost_usd is None


def test_without_the_declaration_an_unknown_price_stays_undecided() -> None:
    rows = without_price(fixed_rows(LARGE, ARMS))
    result = judged(rows, plan(money_unknown=False))
    assert result.verdict == "undecided"
    assert codes(result)[0] == "ERR_STATS_UNKNOWN_VALUE"
    assert "money-unknown" not in remarks(result)
    assert judged(fixed_rows(LARGE, ARMS), plan(money_unknown=False)).verdict == "better"


@pytest.mark.parametrize(("metric", "field"), [(Metric.TOKENS, "tokens"), (Metric.TIME, "time_ms")])
def test_each_guard_can_stop_the_claim_alone(metric: Metric, field: str) -> None:
    """The candidate solves more than twice as much, and one of the two guards is far above its
    factor. It has to be a real guard: the other one is kept."""
    values: dict[str, Any]
    rows = []
    for row in without_price(fixed_rows(LARGE, ARMS)):
        values = {field: 3 * getattr(row, field)} if row.arm == "λιτό" else {}
        rows.append(replace(row, **values))
    result = judged(rows, plan())
    assert result.verdict == "undecided"
    (reason,) = [reason for reason in result.reasons if reason.code == "price-not-proven"]
    assert f"the {metric} per solved task" in reason.text
    unknown = change(rows, {"arm": "λιτό", "repetition": 1}, **{field: None})
    result = judged(unknown, plan())
    assert result.verdict == "undecided"
    assert "ERR_STATS_UNKNOWN_VALUE" in codes(result)


@pytest.mark.parametrize("price", [0.0, 0.02])
@pytest.mark.parametrize("arm", ["ours", "ours again", "λιτό"])
def test_one_attempt_with_a_price_refuses_the_declaration(arm: str, price: float) -> None:
    """Also a price of zero, and also in the noise run. Whoever knows a price has to use it."""
    rows = without_price(fixed_rows(LARGE, ARMS))
    one = next(row for row in rows if row.arm == arm)
    rows = change(rows, {"attempt": one.attempt}, cost_usd=price)
    with pytest.raises(StatsError) as caught:
        evaluate(rows, plan())
    assert caught.value.code == "ERR_STATS_PRICE_KNOWN"
    assert repr(arm) in str(caught.value) and repr(one.task) in str(caught.value)


@pytest.mark.parametrize("primary", [Metric.SUCCESS, Metric.TOKENS])
@pytest.mark.parametrize("priced", ["ours", "λιτό"])
def test_a_price_for_one_arm_only_is_always_undecided(primary: Metric, priced: str) -> None:
    """The local arm looks cheaper than it is, or the paid one does. Tokens of a model with a price
    and tokens of one without are not the same thing either."""
    arms: Mapping[str, tuple[float, float]] = {**ARMS, "λιτό": (0.95, 0.5)}
    rows = [
        row if row.arm.removesuffix(" again") == priced else replace(row, cost_usd=None)
        for row in fixed_rows(LARGE, arms)
    ]
    allowed = {Metric.SUCCESS: PRICED, Metric.TOKENS: {}}[primary]
    result = judged(rows, plan(money_unknown=False, primary=primary, allowed=allowed))
    assert result.verdict == "undecided"
    assert "price-known-for-one-arm" in codes(result)
    nobody = judged(without_price(rows), plan(False, primary=Metric.TOKENS, allowed={}))
    assert nobody.verdict == "better"
    assert codes(nobody)[-1] == "ERR_STATS_UNKNOWN_VALUE"


def _refused(**changes: Any) -> bool:
    with pytest.raises(StatsError) as caught:
        plan(**changes)
    return caught.value.code == "ERR_STATS_PLAN"


def test_the_declaration_needs_both_guards_and_no_price() -> None:
    assert _refused(allowed={})
    assert _refused(allowed={Metric.TOKENS: 1.2})
    assert _refused(allowed={Metric.TIME: 1.2})
    assert _refused(allowed=PRICED)
    assert _refused(allowed={**GUARDS, Metric.COST: 1.2})
    assert _refused(allowed={**GUARDS, Metric.TIME: 0.9})
    assert _refused(typical=typical_for(LARGE))
    assert _refused(typical={Metric.TOKENS: typical_for(LARGE)[Metric.TOKENS]})
    assert _refused(primary=Metric.COST, allowed={})
    with pytest.raises(StatsError):
        replace(plan(), money_unknown="yes")  # type: ignore[arg-type]
    with pytest.raises(StatsError):
        replace(plan(), money_unknown=False)


def test_the_declaration_is_part_of_the_registered_plan() -> None:
    """Said after the runs it makes another digest, and the registration shows it."""
    before = plan_for(LARGE, ["λιτό"], typical={
        metric: values for metric, values in typical_for(LARGE).items() if metric != Metric.COST
    })  # fmt: skip
    after = replace(before, money_unknown=True)
    assert (before.to_json()["money_unknown"], after.to_json()["money_unknown"]) == (False, True)
    assert before.digest() != after.digest()


@pytest.mark.parametrize("primary", [Metric.SUCCESS, Metric.TOKENS])
@pytest.mark.parametrize("candidate", [(0.95, 0.5), (0.4, 1.0), (0.1, 1.0)])
def test_every_result_says_it_whatever_the_verdict(
    primary: Metric, candidate: tuple[float, float]
) -> None:
    rows = without_price(fixed_rows(LARGE, {**ARMS, "λιτό": candidate}))
    allowed = GUARDS if primary is Metric.SUCCESS else {}
    declared = plan(primary=primary, allowed=allowed)
    for part in (rows, rows[:-1]):
        evaluation = evaluate(part, declared)
        assert "money-unknown" in remarks(evaluation.of("λιτό"))
        assert "ERR_STATS_UNKNOWN_VALUE" not in codes(evaluation.of("λιτό"))
        (written,) = json.loads(evaluation.text())["comparisons"]
        assert "money-unknown" in [remark["code"] for remark in written["remarks"]]
        cost = evaluation.of("λιτό").ratios[Metric.COST]
        assert cost.per_solved is None and cost.problem is not None


def test_a_loss_is_a_loss_also_without_a_price() -> None:
    rows = without_price(fixed_rows(LARGE, {**ARMS, "λιτό": (0.1, 0.1)}))
    assert judged(rows, plan()).verdict == "worse"
    assert judged(rows, plan(claim=Claim.RELEASE)).verdict == "worse"


def test_a_price_for_one_arm_only_leaves_nothing_but_a_loss_of_success() -> None:
    """More tokens of a local model are not dearer than fewer tokens of a paid one. Fewer solved
    tasks stay fewer, whatever they cost."""
    declared = plan(money_unknown=False, primary=Metric.TOKENS, allowed={})
    for candidate, both, one in (
        ((0.4, 2.0), "worse", "undecided"),
        ((0.1, 0.5), "worse", "worse"),
    ):
        rows = fixed_rows(LARGE, {**ARMS, "λιτό": candidate})
        assert judged(rows, declared).verdict == both
        assert judged(change(rows, {"arm": "λιτό"}, cost_usd=None), declared).verdict == one
