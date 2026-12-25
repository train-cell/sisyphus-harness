"""Typical values from an earlier run of the baseline (plan §11.3)."""

import math
import random
from dataclasses import replace

import pytest
from harness_eval.stats import (
    AttemptRow,
    Metric,
    StatsError,
    Typical,
    evaluate,
    typical_values,
)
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


def earlier(rows: list[AttemptRow], run: str = EARLIER_RUN) -> list[AttemptRow]:
    return change(rows, {}, run=run)


def test_the_values_name_every_run_that_they_come_from() -> None:
    """Each suite is a run of its own, so the typical values of two suites come from two runs. The
    rows say which: nobody can name another run than the one that was looked at."""
    names = [name for name, _ in tasks_of(SHAPE)]
    rows = earlier(fixed_rows(SHAPE, {"ours": (1.0, 1.0), "lean": (1.0, 1.0)}))
    for name in names[3:]:
        rows = change(rows, {"task": name}, run="b" * 64)
    # A run in which the arm did not take part gave no value.
    rows = change(rows, {"arm": "lean"}, run="c" * 64)
    found = typical_values(rows, "ours", Metric.TOKENS)
    assert found.runs == tuple(sorted((EARLIER_RUN, "b" * 64)))
    assert set(found.values) == set(names)


@pytest.mark.parametrize("which", [0, 1])
def test_none_of_the_earlier_runs_may_be_the_run_that_is_judged(which: int) -> None:
    rows = fixed_rows(SHAPE, {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)})
    values = typical_values(rows, "ours", Metric.TOKENS).values
    runs = (EARLIER_RUN, "b" * 64)
    plan = plan_for(SHAPE, typical={Metric.TOKENS: Typical(runs, values)})
    evaluate(rows, plan)
    with pytest.raises(StatsError, match="ERR_STATS_SAME_RUN"):
        evaluate(change(rows, {}, run=runs[which]), plan)


def test_the_typical_value_is_the_median_attempt_of_the_baseline() -> None:
    """One loop in the earlier run does not raise the limit, and other arms do not count."""
    rows = earlier(fixed_rows(SHAPE, {"ours": (1.0, 1.0), "lean": (1.0, 0.1)}))
    task = rows[0].task
    rows = change(rows, {"arm": "ours", "task": task, "repetition": 1}, tokens=10**8)
    rows = change(rows, {"arm": "ours", "task": task, "repetition": 2}, tokens=1)
    found = typical_values(rows, "ours", Metric.TOKENS)
    assert found.runs == (EARLIER_RUN,)
    expected = {name: tokens_of(index) for index, (name, _) in enumerate(tasks_of(SHAPE))}
    assert found.values == expected


def test_an_unknown_value_and_an_incident_are_not_typical() -> None:
    rows = fixed_rows(SHAPE, {"ours": (1.0, 1.0)})
    with pytest.raises(StatsError) as caught:
        typical_values(change(rows, {"attempt": 4}, cost_usd=None), "ours", Metric.COST)
    assert caught.value.code == "ERR_STATS_UNKNOWN_VALUE"
    cut = replace(rows[0], attempt=99, outcome="crashed", incident=True, tokens=5)
    values = typical_values([*rows, cut, cut], "ours", Metric.TOKENS).values
    assert values[rows[0].task] == rows[0].tokens
    with pytest.raises(StatsError):
        typical_values(rows, "nobody", Metric.TOKENS)


def test_a_wrong_typical_value_makes_no_false_win() -> None:
    """Values ten times too small make every attempt count as the limit, and values a hundred times
    too large make the limit so wide that nothing is proven. Neither helps an arm that saves
    nothing, and neither helps one that does."""
    shape = (1,) * 125
    before = earlier(rows_of(random.Random(1), shape, {"ours": SAME}))
    honest = typical_values(before, "ours", Metric.TOKENS)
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
    before = earlier(fixed_rows(OPEN_SUITE, {"ours": (1.0, 1.0)}))
    tokens = typical_values(before, "ours", Metric.TOKENS)
    result = evaluate(rows, plan_for(OPEN_SUITE, typical={Metric.TOKENS: tokens})).of("lean")
    time = result.ratios[Metric.TIME]
    assert time.per_solved is None
    assert time.totals is not None and math.isclose(time.totals, 0.5, rel_tol=0.01)
    assert time.problem is not None and time.problem.code == "ERR_STATS_NO_TYPICAL"
    assert result.ratios[Metric.TOKENS].per_solved is not None
