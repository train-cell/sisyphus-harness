"""What stands next to every verdict for a reader who sees nothing else (plan §11.3, §11.4, D17)."""

import json
import random

import pytest
from harness_eval.stats import Evaluation, Metric, RunUsed, evaluate
from tests.harness_eval.stats.synthetic import (
    RUN,
    SAME,
    SUITE,
    Truth,
    World,
    fixed_rows,
    plan_for,
    rows_of,
)

LARGE = (1,) * 125
SOLVED = (1.0, 1.0)
CHEAPER = {"ours": SOLVED, "ours again": SOLVED, "lean": (1.0, 0.7)}
LIMIT, REACH, EQUAL = "only-with-the-limit", "only-for-such-tasks", "noise-band-without-width"


def remarks(evaluation: Evaluation) -> dict[str, str]:
    return {remark.code: remark.text for remark in evaluation.of("lean").remarks}


@pytest.mark.parametrize("limit", [4.0, 2.5])
def test_a_win_says_that_it_holds_only_where_the_limit_holds(limit: float) -> None:
    """Without a limit up to three of four such claims were false in the worst measured world."""
    evaluation = evaluate(fixed_rows(LARGE, CHEAPER), plan_for(LARGE, limit=limit))
    assert evaluation.of("lean").verdict == "better"
    text = remarks(evaluation)[LIMIT]
    assert f"stopped at {limit:g} times the typical value" in text
    assert "tokens" in text and "can be false" in text
    assert "125 task families" in remarks(evaluation)[REACH]


def test_the_remark_names_every_metric_that_is_judged() -> None:
    arms = {"ours": (0.4, 1.0), "ours again": (0.4, 1.0), "lean": (0.95, 1.1)}
    evaluation = evaluate(fixed_rows(LARGE, arms), plan_for(LARGE, primary=Metric.SUCCESS))
    assert "about cost and tokens holds" in remarks(evaluation)[LIMIT]


def test_a_band_without_a_width_is_named_and_a_usual_one_is_not() -> None:
    fixed = evaluate(fixed_rows(LARGE, CHEAPER), plan_for(LARGE))
    assert "no proof that there is no noise" in remarks(fixed)[EQUAL]
    arms = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.7)}
    rows = rows_of(random.Random(1), LARGE, arms, World(limit=4.0))
    usual = evaluate(rows, plan_for(LARGE))
    assert usual.of("lean").verdict == "better"
    assert list(remarks(usual)) == [LIMIT, REACH]


def test_the_remarks_are_there_also_when_nothing_could_be_judged() -> None:
    rows = fixed_rows(LARGE, CHEAPER)
    gone = next(row for row in rows if row.arm == "ours again")
    evaluation = evaluate([row for row in rows if row is not gone], plan_for(LARGE))
    assert evaluation.of("lean").verdict == "undecided"
    assert list(remarks(evaluation)) == [LIMIT, REACH]
    (written,) = json.loads(evaluation.text())["comparisons"]
    assert [remark["code"] for remark in written["remarks"]] == [LIMIT, REACH]


def test_the_result_names_its_runs() -> None:
    """Whoever knows the register of all runs can see that one is not there."""
    evaluation = evaluate(fixed_rows(LARGE, CHEAPER), plan_for(LARGE))
    assert evaluation.runs == (RunUsed(RUN, SUITE, 1125),)
    assert json.loads(evaluation.text())["runs"] == [
        {"run_sha256": RUN, "suite_sha256": SUITE, "attempts": 1125}
    ]
