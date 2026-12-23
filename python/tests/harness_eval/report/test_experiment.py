"""What the report declares before its main run (plan §11.4, H11, decision D17)."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from harness_eval.arena.adapters import load_arms
from harness_eval.arena.plan import RunSettings, plan_cells
from harness_eval.arena.task import load_suite
from harness_eval.report.arms import scripted_arms
from harness_eval.report.experiment import (
    ARMS,
    EARLIER_REPETITIONS,
    LEAST_TIME_S,
    LIMIT,
    REPETITIONS,
    SUITES,
    declare,
    limits_for,
)
from harness_eval.stats import AttemptRow, Claim, Metric, Typical, from_suites, typical_values

REPO = Path(__file__).resolve().parents[4]
SUITE_FOLDERS = tuple(REPO / "evals" / name for name in SUITES)


def attempts(tokens: tuple[int, ...] = (1000, 3000, 2000)) -> list[AttemptRow]:
    """Three attempts of the baseline on each task, in a run of its own for each suite."""
    rows = []
    for number, folder in enumerate(SUITE_FOLDERS):
        suite = load_suite(folder)
        for index, task in enumerate(suite.tasks):
            for repetition, used in enumerate(tokens):
                rows.append(
                    AttemptRow(
                        task=task.spec.id,
                        family=task.spec.family,
                        protected=task.spec.protected,
                        repetition=repetition,
                        run=f"{number:064x}",
                        attempt=index * len(tokens) + repetition + 1,
                        arm="baseline",
                        outcome="solved",
                        incident=False,
                        cost_usd=used / 1e6,
                        tokens=used,
                        time_ms=200,
                        suite_sha256=suite.digest,
                        isolation=None,
                    )
                )
    return rows


def test_the_comparison_is_the_one_that_the_plan_asks_for() -> None:
    plan = declare(from_suites(map(load_suite, SUITE_FOLDERS)), attempts(), REPETITIONS)

    assert plan.claim is Claim.PROMOTION
    assert (plan.baseline, *plan.candidates) == ("baseline", "equal", "cheaper", "worse")
    assert plan.noise == (("baseline", "baseline-again"),)
    assert plan.is_complete
    assert not plan.money_unknown
    assert (plan.target, plan.looks, plan.limit) == (1.0, 1, LIMIT)
    # The number of pairs that the claim needs, from the tasks that are there.
    assert len(plan.tasks) * REPETITIONS >= plan.claim.pairs == 125
    assert min(REPETITIONS, EARLIER_REPETITIONS) >= 3
    assert set(plan.typical[Metric.TOKENS].values.values()) == {2000}
    assert plan.typical[Metric.TOKENS].runs == (f"{0:064x}", f"{1:064x}")


def test_every_arm_takes_every_place_about_equally_often(tmp_path: Path) -> None:
    """Otherwise the statistics refuse the run, and that would show only at its end."""
    for folder in SUITE_FOLDERS:
        entries = tmp_path / "arms.json"
        entries.write_text(json.dumps(scripted_arms(REPO / "evals/dev/arms", folder)))
        arms = load_arms(entries)
        assert tuple(arm.name for arm in arms) == ARMS
        cells = plan_cells(load_suite(folder).tasks, arms, RunSettings(repeat=REPETITIONS))
        for repetition in range(REPETITIONS):
            orders = [cell.order for cell in cells if cell.repetition == repetition]
            for place in range(len(arms)):
                times = Counter(order[place].name for order in orders)
                assert max(times.values()) - min(times.values()) <= 1


def test_the_limits_come_from_the_typical_values_and_never_loosen() -> None:
    own = {
        "usual": {"time_limit_s": 600, "token_limit": 200_000},
        "slow": {"time_limit_s": 600, "token_limit": 200_000},
        "tight": {"time_limit_s": 40, "token_limit": 9_000},
    }
    tokens = Typical(("a" * 64,), {"usual": 4100.5, "slow": 10_000, "tight": 5_000})
    time_ms = Typical(("a" * 64,), {"usual": 210, "slow": 20_100.5, "tight": 30_000})

    assert limits_for(tokens, time_ms, own) == {
        "usual": {"time_limit_s": LEAST_TIME_S, "token_limit": 8201},
        "slow": {"time_limit_s": 41, "token_limit": 20_000},
        "tight": {"time_limit_s": 40, "token_limit": 9_000},
    }


def test_an_attempt_at_the_limit_of_the_runner_is_at_the_limit_of_the_statistics() -> None:
    """Both must stop at the same number: the runner fails an attempt above its token limit, and
    the statistics refuse the claim for an attempt above the declared limit."""
    rows = attempts((1001, 1002, 1001))
    typical = typical_values(rows, "baseline", Metric.TOKENS)
    time_ms = typical_values(rows, "baseline", Metric.TIME)
    own = {task: {"time_limit_s": 600, "token_limit": 200_000} for task in typical.values}
    for task, limit in limits_for(typical, time_ms, own).items():
        most = LIMIT * typical.values[task]
        assert limit["token_limit"] <= most < limit["token_limit"] + 1
