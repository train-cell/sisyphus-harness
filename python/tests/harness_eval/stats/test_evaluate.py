"""The whole evaluation: what is named, what is counted and what is written (§11.3, H8, H11)."""

import json
import math
import os
import random
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.stats import AttemptRow, Evaluation, Metric, evaluate
from harness_eval.stats.bounds import DRAWS, SEED, UNSEEN_RATIO
from harness_protocol.decode import decode
from harness_protocol.eval_generated import EvalReceipt
from tests.harness_eval.stats.synthetic import (
    GREEK,
    OPEN_SUITE,
    SAME,
    Truth,
    change,
    fixed_rows,
    plan_for,
    row,
    rows_of,
    tasks_of,
)

SHAPE = (1, 2, 3, 1, 2, 3)
ARMS = {"ours": (0.75, 1.0), "ours again": (0.75, 1.0), "lean": (0.75, 0.8)}
RATIOS = (Metric.COST, Metric.TOKENS, Metric.TIME)


def judged(rows: list[AttemptRow], shape: tuple[int, ...] = SHAPE, **plan: Any) -> Evaluation:
    return evaluate(rows, plan_for(shape, **plan))


def named(evaluation: Evaluation) -> list[str]:
    return [problem.code for problem in evaluation.of("lean").problems]


def test_a_missing_pair_is_named_and_nothing_is_estimated() -> None:
    rows = fixed_rows(SHAPE, ARMS)
    gone = next(item for item in rows if item.arm == "lean" and item.repetition == 2)
    result = judged([item for item in rows if item is not gone])
    lean = result.of("lean")
    (problem,) = lean.problems
    assert problem.code == "ERR_STATS_PAIR_MISSING"
    assert [(p.arm, p.task, p.repetition) for p in problem.places] == [("lean", gone.task, 2)]
    assert lean.verdict == "undecided"
    assert lean.success is None
    assert all(lean.ratios[metric].per_solved is None for metric in RATIOS)
    assert result.arm("lean").attempts == 35
    assert result.arm("lean").values[Metric.TOKENS].total is not None


def test_fewer_than_three_repetitions_are_named_and_undecided() -> None:
    arms = {"ours": (0.0, 1.0), "ours again": (0.0, 1.0), "lean": (1.0, 0.1)}
    shape = (1,) * 36
    rows = fixed_rows(shape, arms, repetitions=2)
    result = judged(rows, shape, repetitions=2, primary=Metric.SUCCESS)
    assert named(result) == ["ERR_STATS_FEW_REPETITIONS"]
    assert result.of("lean").verdict == "undecided"
    success = result.of("lean").success
    assert success is not None and success.estimate == 1.0


def test_an_unknown_cost_is_not_zero() -> None:
    rows = fixed_rows(SHAPE, ARMS)
    one = next(item for item in rows if item.arm == "lean")
    result = judged(change(rows, {"arm": "lean", "attempt": one.attempt}, cost_usd=None))
    cost = result.arm("lean").values[Metric.COST]
    assert (cost.known, cost.unknown, cost.total, cost.per_solved) == (35, 1, None, None)
    assert cost.known_total == pytest.approx(
        math.fsum(i.cost_usd or 0 for i in rows if i.arm == "lean" and i is not one)
    )
    ratio = result.of("lean").ratios[Metric.COST]
    assert (ratio.per_task, ratio.per_solved, ratio.totals) == (None, None, None)
    assert ratio.problem is not None
    assert ratio.problem.code == "ERR_STATS_UNKNOWN_VALUE"
    assert [(p.arm, p.task) for p in ratio.problem.places] == [("lean", one.task)]
    assert result.of("lean").ratios[Metric.TOKENS].per_solved is not None
    assert result.of("lean").cost_usd is None


def test_an_unknown_primary_value_cannot_win() -> None:
    shape = (1,) * 125
    arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)}
    rows = fixed_rows(shape, arms)
    assert judged(rows, shape).of("lean").verdict == "better"
    holed = change(rows, {"arm": "lean", "attempt": 7}, tokens=None)
    result = judged(holed, shape).of("lean")
    assert result.verdict == "undecided"
    assert "ERR_STATS_UNKNOWN_VALUE" in [reason.code for reason in result.reasons]


def test_a_zero_has_no_ratio_and_is_named() -> None:
    rows = fixed_rows(SHAPE, ARMS)
    task = rows[0].task
    result = judged(change(rows, {"arm": "lean", "task": task}, tokens=0))
    ratio = result.of("lean").ratios[Metric.TOKENS]
    assert ratio.per_solved is None
    assert ratio.problem is not None and ratio.problem.code == "ERR_STATS_ZERO_VALUE"
    assert [(p.arm, p.task) for p in ratio.problem.places] == [("lean", task)]
    assert ratio.totals is not None
    some = change(rows, {"arm": "lean", "task": task, "repetition": 0}, tokens=0)
    assert judged(some).of("lean").ratios[Metric.TOKENS].per_solved is not None


def test_a_group_without_a_success_is_undefined_with_its_totals() -> None:
    arms = {**ARMS, "lean": (0.0, 0.1)}
    result = judged(fixed_rows(SHAPE, arms))
    lean = result.arm("lean")
    assert (lean.solved, lean.attempts) == (0, 36)
    assert lean.undefined == "no verified success"
    tokens = lean.values[Metric.TOKENS]
    assert tokens.per_solved is None
    assert tokens.total == math.fsum(
        i.tokens or 0 for i in fixed_rows(SHAPE, arms) if i.arm == "lean"
    )
    ratio = result.of("lean").ratios[Metric.TOKENS]
    assert ratio.problem is not None and ratio.problem.code == "ERR_STATS_NO_SUCCESS"
    assert ratio.per_solved is None and ratio.per_task is not None
    assert result.of("lean").verdict in {"worse", "undecided"}


def test_every_attempt_stays_in_the_count_and_in_the_cost() -> None:
    rows = fixed_rows(SHAPE, ARMS)
    before = judged(rows).arm("lean")
    for attempt, outcome in ((1, "failed"), (2, "timeout"), (3, "crashed")):
        rows = change(rows, {"arm": "lean", "attempt": attempt}, outcome=outcome)
    after = judged(rows).arm("lean")
    assert after.attempts == before.attempts == 36
    assert after.solved == before.solved - 3
    assert (after.outcomes["timeout"], after.outcomes["crashed"]) == (1, 1)
    assert sum(after.outcomes.values()) == 36
    old, new = before.values[Metric.COST], after.values[Metric.COST]
    assert new.total == old.total is not None
    assert old.per_solved == pytest.approx(old.total / 27)
    assert new.per_solved == pytest.approx(old.total / 24)


def test_an_incident_counts_as_not_solved_and_never_helps_a_claim() -> None:
    """The baseline was cut off by us in every first try. The candidate must not win by that."""
    shape = (1,) * 36
    arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 1.0)}
    rows = fixed_rows(shape, arms)
    clean = judged(rows, shape, primary=Metric.SUCCESS).of("lean")
    cut = change(rows, {"arm": "ours", "repetition": 0}, outcome="crashed", incident=True)
    result = judged(cut, shape, primary=Metric.SUCCESS)
    lean = result.of("lean")
    assert result.arm("ours").incidents == 36
    assert result.arm("ours").solved == 72
    assert clean.success is not None and lean.success is not None
    assert lean.success.estimate == pytest.approx(1 / 3)
    assert lean.success.lower == clean.success.lower
    assert lean.verdict == "undecided"
    assert "gain-not-proven" in [reason.code for reason in lean.reasons]
    for arm in ("ours", "ours again"):  # a crash of the arm itself does count
        rows = change(rows, {"arm": arm, "repetition": 0}, outcome="crashed")
    assert judged(rows, shape, primary=Metric.SUCCESS).of("lean").verdict == "better"


def test_the_cost_of_our_incidents_never_makes_the_candidate_cheaper() -> None:
    shape = (1,) * 36
    arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 1.0)}
    rows = fixed_rows(shape, arms)
    extra = [
        row(task, family, "ours", 0, attempt=1000 + index, solved=False, tokens=50_000)
        for index, (task, family) in enumerate(tasks_of(shape))
    ]
    extra = change(extra, {"arm": "ours"}, incident=True, outcome="crashed")
    clean = judged(rows, shape).of("lean").ratios[Metric.TOKENS].per_solved
    result = judged([*rows, *extra], shape).of("lean").ratios[Metric.TOKENS].per_solved
    assert clean is not None and result is not None
    assert clean.upper is not None and result.upper is not None
    assert result.estimate < 0.9
    assert result.upper >= clean.upper > 1


def test_no_wall_or_two_walls_are_no_ground_for_a_win() -> None:
    shape = (1,) * 125
    arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.5)}
    rows = fixed_rows(shape, arms)
    open_rows = change(rows, {"arm": "lean", "attempt": 5}, isolation="none")
    result = judged(open_rows, shape)
    assert named(result) == ["ERR_STATS_NO_WALL", "ERR_STATS_WALLS_DIFFER"]
    assert result.of("lean").verdict == "undecided"
    assert result.arm("lean").isolation == {"none": 1, "macos-sandbox-exec": 374}
    mixed = change(rows, {"arm": "lean"}, isolation="linux-bwrap")
    assert named(judged(mixed, shape)) == ["ERR_STATS_WALLS_DIFFER"]
    unjudged = change(rows, {"arm": "lean", "attempt": 5}, isolation=None)
    assert judged(unjudged, shape).of("lean").verdict == "better"


def test_wins_losses_and_ties_are_counted_by_task() -> None:
    rows = fixed_rows(SHAPE, {**ARMS, "lean": (0.75, 1.0)})
    first, last = plan_for(SHAPE).tasks[0], plan_for(SHAPE).tasks[-1]
    rows = change(rows, {"arm": "lean", "task": first, "repetition": 0}, outcome="failed")
    rows = change(rows, {"arm": "lean", "task": last, "repetition": 0}, outcome="solved")
    lean = judged(rows).of("lean")
    assert (lean.wins, lean.losses, lean.ties) == (1, 1, 10)
    assert (lean.tasks, lean.families, lean.repetitions) == (12, 6, 3)


def test_one_outlier_does_not_decide() -> None:
    """One attempt of the baseline costs a thousand times as much; the arms are equal."""
    shape = (1,) * 125
    arms = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 1.0)}
    rows = change(fixed_rows(shape, arms), {"arm": "ours", "attempt": 4}, tokens=10**9)
    lean = judged(rows, shape).of("lean")
    ratio = lean.ratios[Metric.TOKENS]
    assert ratio.totals is not None and ratio.totals < 0.1
    assert ratio.per_solved is not None and ratio.per_solved.estimate > 0.9
    assert lean.verdict == "undecided"
    other = change(fixed_rows(shape, arms), {"arm": "lean", "attempt": 4}, tokens=10**9)
    assert judged(other, shape).of("lean").verdict == "undecided"


def test_percentiles_need_enough_values() -> None:
    rows = fixed_rows((1,), ARMS)
    tokens = judged(rows, (1,)).arm("lean").values[Metric.TOKENS]
    assert (tokens.known, tokens.p50, tokens.p95) == (3, None, None)
    six = judged(fixed_rows((1, 1), ARMS), (1, 1)).arm("ours").values[Metric.TOKENS]
    assert (six.known, six.p50, six.p95) == (6, 1000, None)
    many = judged(fixed_rows((1,) * 7, ARMS), (1,) * 7).arm("ours").values[Metric.TOKENS]
    assert (many.known, many.p50, many.p95) == (21, 4000, 7000)


def test_the_order_of_the_rows_does_not_change_one_byte() -> None:
    truth = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.8), "bold": Truth(loss=0.2)}
    rows = rows_of(random.Random(8), OPEN_SUITE, truth)
    plan = plan_for(OPEN_SUITE, ["lean", "bold"])
    first = evaluate(rows, plan).text()
    for seed in range(3):
        random.Random(seed).shuffle(rows)
        assert evaluate(iter(rows), plan).text().encode() == first.encode()


def test_another_process_gives_the_same_bytes() -> None:
    """The draws are kept in memory, so only a new start shows whether the seed is really fixed."""
    code = (
        "import sys\n"
        "from harness_eval.stats import evaluate\n"
        "from tests.harness_eval.stats.synthetic import OPEN_SUITE, fixed_rows, plan_for\n"
        f"rows = fixed_rows(OPEN_SUITE, {ARMS!r})\n"
        "sys.stdout.buffer.write(evaluate(rows, plan_for(OPEN_SUITE)).text().encode())\n"
    )
    python = Path(__file__).parents[3]
    texts = [
        subprocess.run(
            [sys.executable, "-c", code],
            env={**os.environ, "PYTHONPATH": str(python), "PYTHONHASHSEED": seed},
            capture_output=True,
            check=True,
        ).stdout
        for seed in ("1", "2")
    ]
    assert texts[0] == texts[1]
    assert texts[0] == judged(fixed_rows(OPEN_SUITE, ARMS), OPEN_SUITE).text().encode()


def test_the_result_names_its_method_seed_and_assumptions() -> None:
    data = json.loads(judged(fixed_rows(SHAPE, ARMS)).text())
    method = data["method"]
    assert (method["seed"], method["draws"]) == (SEED, DRAWS)
    assert method["unseen_family_ratio"] == UNSEEN_RATIO
    assert (method["level"], method["minimum_families"]) == (0.05, 5)
    assert data["plan"]["claim"] == {"label": "promotion", "margin": 0.1, "pairs": 125}
    assert data["plan"]["suites"] == list(plan_for(SHAPE).suites)
    assert data["noise"]["pairs"] == [["ours", "ours again"]]


def test_the_text_has_no_value_that_json_cannot_hold() -> None:
    """Four families have no bound. The result says null there, not a number and not infinity."""
    shape = (1,) * 4
    data = json.loads(judged(fixed_rows(shape, ARMS), shape).text())
    success = data["comparisons"][0]["success"]
    assert (success["lower"], success["upper"]) == (None, None)
    assert "few-families" in [reason["code"] for reason in data["comparisons"][0]["reasons"]]


def test_greek_and_english_names_stand_in_the_result() -> None:
    rows = fixed_rows(SHAPE, ARMS)
    gone = next(item for item in rows if item.arm == "lean" and item.task.startswith(GREEK))
    text = judged([item for item in rows if item is not gone]).text()
    assert gone.task in text
    assert "retry-limit" in judged(rows).text()


def test_exchanged_arms_mirror_the_whole_comparison() -> None:
    truth = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.6, loss=0.1)}
    rows = rows_of(random.Random(2), OPEN_SUITE, truth)
    there = judged(rows, OPEN_SUITE).of("lean")
    names = {"ours": "lean", "lean": "ours"}
    turned = [i for i in rows if i.arm == "ours again"]
    for old, new in names.items():
        turned += change([i for i in rows if i.arm == old], {"arm": old}, arm=new)
    back = judged(turned, OPEN_SUITE).of("lean")
    assert there.success is not None and back.success is not None
    assert (back.wins, back.losses) == (there.losses, there.wins)
    assert back.success.lower == -(there.success.upper or 0)
    one, two = (c.ratios[Metric.TOKENS].per_solved for c in (there, back))
    assert one is not None and two is not None
    assert (one.upper or 0) * (two.lower or 0) == pytest.approx(1, abs=1e-12)


def test_the_result_fills_the_receipt_of_the_contract() -> None:
    lean = judged(fixed_rows(SHAPE, ARMS)).of("lean")
    effect = lean.ratios[Metric.TOKENS].per_solved
    assert effect is not None
    receipt = decode(
        EvalReceipt,
        {
            "receipt_id": "receipt-1",
            "experiment_id": "experiment-1",
            "candidate_sha256": "1" * 64,
            "baseline_sha256": "2" * 64,
            "scorer_sha256": "3" * 64,
            "verdict": lean.verdict,
            "primary_outcome": lean.primary.value,
            "margin": 0.10,
            "effect": effect.estimate,
            "ci_low": effect.lower,
            "ci_high": effect.upper,
            "unique_tasks": lean.tasks,
            "repetitions": lean.repetitions,
            "wins": lean.wins,
            "losses": lean.losses,
            "ties": lean.ties,
            "cost_usd": lean.cost_usd,
            "created_utc": "2026-01-01T00:00:00Z",
        },
    )
    assert receipt.verdict == "undecided"
