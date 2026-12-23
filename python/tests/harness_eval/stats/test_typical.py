"""Typical values from an earlier run of the baseline (plan §11.3)."""

import math
import random
from dataclasses import replace

import pytest
from harness_eval.stats import Metric, StatsError, evaluate, typical_values
from tests.harness_eval.stats.synthetic import (
    EARLIER_RUN,
    OPEN_SUITE,
    SAME,
    change,
    fixed_rows,
    plan_for,
    rows_of,
    tasks_of,
    tokens_of,
)

SHAPE = (1, 2, 3)


def test_the_typical_value_is_the_median_attempt_of_the_baseline() -> None:
    """One loop in the earlier run does not raise the limit, and other arms do not count."""
    rows = fixed_rows(SHAPE, {"ours": (1.0, 1.0), "lean": (1.0, 0.1)})
    task = rows[0].task
    rows = change(rows, {"arm": "ours", "task": task, "repetition": 1}, tokens=10**8)
    rows = change(rows, {"arm": "ours", "task": task, "repetition": 2}, tokens=1)
    found = typical_values(rows, "ours", Metric.TOKENS, EARLIER_RUN)
    assert found.run_sha256 == EARLIER_RUN
    expected = {name: tokens_of(index) for index, (name, _) in enumerate(tasks_of(SHAPE))}
    assert found.values == expected


def test_an_unknown_value_and_an_incident_are_not_typical() -> None:
    rows = fixed_rows(SHAPE, {"ours": (1.0, 1.0)})
    with pytest.raises(StatsError) as caught:
        typical_values(change(rows, {"attempt": 4}, cost_usd=None), "ours", Metric.COST, "e" * 64)
    assert caught.value.code == "ERR_STATS_UNKNOWN_VALUE"
    cut = replace(rows[0], attempt=99, outcome="crashed", incident=True, tokens=5)
    values = typical_values([*rows, cut, cut], "ours", Metric.TOKENS, EARLIER_RUN).values
    assert values[rows[0].task] == rows[0].tokens
    with pytest.raises(StatsError):
        typical_values(rows, "nobody", Metric.TOKENS, EARLIER_RUN)


def test_a_wrong_typical_value_makes_no_false_win() -> None:
    """Values ten times too small put every attempt above the limit, and values a hundred times too
    large make the limit so wide that nothing is proven. Neither helps an arm that saves nothing,
    and neither helps one that does."""
    shape = (1,) * 125
    earlier = rows_of(random.Random(1), shape, {"ours": SAME})
    honest = typical_values(earlier, "ours", Metric.TOKENS, EARLIER_RUN)
    rows = fixed_rows(shape, {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)})
    assert evaluate(rows, plan_for(shape, typical={Metric.TOKENS: honest})).of("lean").verdict == (
        "better"
    )
    for factor in (0.1, 100.0):
        wrong = replace(honest, values={k: v * factor for k, v in honest.values.items()})
        result = evaluate(rows, plan_for(shape, typical={Metric.TOKENS: wrong})).of("lean")
        assert result.verdict == "undecided"


def test_a_metric_without_typical_values_has_totals_and_no_bounds() -> None:
    rows = fixed_rows(
        OPEN_SUITE, {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)}
    )
    tokens = typical_values(
        fixed_rows(OPEN_SUITE, {"ours": (1.0, 1.0)}), "ours", Metric.TOKENS, EARLIER_RUN
    )
    result = evaluate(rows, plan_for(OPEN_SUITE, typical={Metric.TOKENS: tokens})).of("lean")
    time = result.ratios[Metric.TIME]
    assert time.per_solved is None
    assert time.totals is not None and math.isclose(time.totals, 0.5, rel_tol=0.01)
    assert time.problem is not None and time.problem.code == "ERR_STATS_NO_TYPICAL"
    assert result.ratios[Metric.TOKENS].per_solved is not None
