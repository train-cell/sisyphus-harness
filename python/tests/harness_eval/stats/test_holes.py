"""The ways to a wrong "better" that the independent review of M0.6 found (2026-12-23).

Each was "better" in the first version. The numbers are those of the review. Holes 3, 9, 10 and 11
stand with their rules in `test_evaluate.py`, `test_rows.py`, `test_order.py`, `test_verdict.py`.
"""

import random
from dataclasses import replace

import pytest
from harness_eval.stats import AttemptRow, ComparisonPlan, Metric, StatsError, evaluate
from tests.harness_eval.stats.synthetic import (
    OTHER_SUITE,
    SAME,
    Truth,
    World,
    change,
    fixed_rows,
    plan_for,
    renumbered,
    rows_of,
)

LARGE = (1,) * 125
SOLVED = (1.0, 1.0)
AGAIN = {"ours": SOLVED, "ours again": SOLVED}
CHEAPER = {**AGAIN, "lean": (1.0, 0.8)}


def verdict(rows: list[AttemptRow], plan: ComparisonPlan) -> str:
    try:
        return evaluate(rows, plan).of("lean").verdict
    except StatsError as error:
        return error.code


def test_hole_1_every_task_as_a_family_of_its_own() -> None:
    """126 tasks in 14 families. The rows call each task a family, and so 126 are independent."""
    shape = (9,) * 14
    rows = fixed_rows(shape, CHEAPER)
    split = [replace(row, family=row.task) for row in rows]
    assert verdict(rows, plan_for(shape)) == "undecided"
    assert verdict(split, plan_for(shape)) == "ERR_STATS_TASK_DIFFERS"


def test_hole_2_a_protected_task_that_is_lost_without_its_flag() -> None:
    task = plan_for(LARGE).tasks[3]
    plan = plan_for(LARGE, protected=[task])
    rows = change(fixed_rows(LARGE, CHEAPER), {"task": task, "arm": "lean"}, outcome="failed")
    assert verdict(rows, plan_for(LARGE)) == "better"
    assert verdict(change(rows, {"task": task}, protected=True), plan) == "undecided"
    assert verdict(rows, plan) == "ERR_STATS_TASK_DIFFERS"


@pytest.mark.parametrize("seed", range(4))
def test_hole_4_a_plan_that_is_written_after_the_data(seed: int) -> None:
    """170 tasks, 12% of the families are lost. Only 125 tasks that went well are declared."""
    shape = (1,) * 170
    truth = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.6, broken=0.12)}
    rows = rows_of(random.Random(seed), shape, truth, World(limit=4.0))
    before = plan_for(shape)
    assert verdict(rows, before) != "better"
    lost = {row.task for row in rows if row.arm == "lean" and not row.solved}
    good = [task for task in before.tasks if task not in lost][:125]
    picked = [row for row in rows if row.task in good]
    assert verdict(picked, before) == "undecided"
    after = replace(before, left_out={t: "?" for t in before.tasks if t not in good})
    result = evaluate(picked, after)
    assert result.of("lean").verdict == "undecided"
    assert "part-of-suite" in [reason.code for reason in result.of("lean").reasons]
    facts = replace(
        before.suites[0], tasks=tuple(t for t in before.suites[0].tasks if t.task in good)
    )
    values = {task: value for task, value in before.typical[Metric.TOKENS].values.items()
              if task in good}  # fmt: skip
    typical = {Metric.TOKENS: replace(before.typical[Metric.TOKENS], values=values)}
    forged = replace(before, suites=(facts,), typical=typical)
    # Whoever forges the facts of the suite cannot hide it from the registration.
    assert evaluate(picked, forged).to_json()["plan_sha256"] != before.digest()


def test_hole_5_what_is_unknown_or_huge() -> None:
    rows = fixed_rows(LARGE, CHEAPER)
    one = {"task": rows[0].task, "arm": "lean", "repetition": 0}
    assert verdict(rows, plan_for(LARGE)) == "better"
    assert verdict(change(rows, one, tokens=10**9), plan_for(LARGE)) == "undecided"
    assert verdict(change(rows, one, tokens=None), plan_for(LARGE)) == "undecided"


def test_holes_6_to_8_order_names_and_digests() -> None:
    rows = fixed_rows(LARGE, CHEAPER)
    assert verdict(list(reversed(rows)), plan_for(LARGE)) == "better"  # only the list is turned
    names = {"ours": "lean", "lean": "ours", "ours again": "ours again"}
    exchanged = [replace(row, arm=names[row.arm]) for row in rows]
    assert verdict(exchanged, plan_for(LARGE)) in ("worse", "undecided")
    other = change(rows, {"arm": "lean"}, suite_sha256=OTHER_SUITE)
    assert verdict(other, plan_for(LARGE)) == "ERR_STATS_SUITE"


def test_hole_9_a_noise_run_that_is_a_copy() -> None:
    """With the same numbers it is refused. With new numbers the order of the run is broken."""
    rows = [row for row in fixed_rows(LARGE, CHEAPER) if row.arm != "ours again"]
    copy = [replace(row, arm="ours again") for row in rows if row.arm == "ours"]
    assert verdict([*rows, *copy], plan_for(LARGE)) == "ERR_STATS_DOUBLE_ROW"
    assert verdict(list(renumbered([*rows, *copy])), plan_for(LARGE)) == "undecided"
