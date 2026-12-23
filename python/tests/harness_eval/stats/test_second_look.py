"""The ways to a wrong "better" that the second look of the review found (2026-12-23).

In each of them equal or worse arms won in ten of ten experiments, and every number in the rows was
a true one. What was wrong is which rows were handed in, in which order they were made, or what was
declared about them.
"""

import math
import random
from collections.abc import Callable, Sequence
from dataclasses import replace

import pytest
from harness_eval.stats import AttemptRow, Comparison, ComparisonPlan, Metric, evaluate
from tests.harness_eval.stats.synthetic import (
    SAME,
    Truth,
    World,
    change,
    cost_of,
    fixed_rows,
    plan_for,
    renumbered,
    rows_of,
    run_named,
    tasks_of,
    time_of,
    tokens_of,
)

LARGE = (1,) * 125
NAMES = [task for task, _ in tasks_of(LARGE)]
STOPPED = World(limit=4.0)
EQUAL = {"ours": SAME, "ours again": SAME, "lean": SAME}
SOLVED = (1.0, 1.0)
CHEAPER = {"ours": SOLVED, "ours again": SOLVED, "lean": (1.0, 0.7)}


def judged(rows: Sequence[AttemptRow], plan: ComparisonPlan | None = None) -> Comparison:
    return evaluate(rows, plan or plan_for(LARGE)).of("lean")


def codes(comparison: Comparison) -> list[str]:
    return [reason.code for reason in comparison.reasons]


def _with_tokens(row: AttemptRow, tokens: float) -> AttemptRow:
    most = 4 * tokens_of(NAMES.index(row.task))
    count = min(round(tokens), most)
    return replace(row, tokens=count, cost_usd=cost_of(count), time_ms=time_of(count))


@pytest.mark.parametrize("seed", range(2))
def test_the_best_of_several_runs_for_each_round(seed: int) -> None:
    """Three whole and honest runs of equal arms. For each task and repetition the run is handed in
    where the candidate looks best. Every pair is there, and both arms of it are from one run."""
    rng = random.Random(seed)
    runs = [
        [
            replace(row, run=run_named(f"run {number}"))
            for row in rows_of(rng, LARGE, EQUAL, STOPPED)
        ]
        for number in range(3)
    ]
    picked: list[AttemptRow] = []
    for start in range(0, len(runs[0]), 3):
        picked += max((run[start : start + 3] for run in runs), key=_looks_good)
    result = judged(picked)
    assert {"gain-proven", "not-worse-proven"} <= set(codes(result))
    assert result.verdict == "undecided"
    assert "ERR_STATS_CHOSEN_RUNS" in codes(result)


def _looks_good(rows: Sequence[AttemptRow]) -> tuple[int, float]:
    arms = {row.arm: row for row in rows}
    ours, lean = arms["ours"], arms["lean"]
    return lean.solved - ours.solved, (ours.tokens or 0) / (lean.tokens or 1)


@pytest.mark.parametrize("seed", range(2))
def test_failures_that_are_not_handed_in(seed: int) -> None:
    """The candidate loses 15 points. Each failure was run again at once, and only the second
    attempt is handed in. No pair is missing and no result is there twice, but the numbers have
    gaps."""
    arms = {**EQUAL, "lean": Truth(ratio=0.6, loss=0.15)}
    kept, number = [], 0
    for row in rows_of(random.Random(seed), LARGE, arms, STOPPED):
        number += 1
        if row.arm == "lean" and not row.solved:
            number += 1
            row = replace(row, outcome="solved")
        kept.append(replace(row, attempt=number))
    result = judged(kept)
    assert {"gain-proven", "not-worse-proven"} <= set(codes(result))
    assert result.verdict == "undecided"
    assert codes(result)[0] == "ERR_STATS_GAP"


def _cold(rng: random.Random) -> list[AttemptRow]:
    """The first two attempts on a task find a cold cache and take twice the tokens. The candidate
    is the third one there, and the later repetitions make its places even again."""
    order = {0: ("ours", "ours again", "lean"), 1: ("lean", "ours", "ours again"),
             2: ("ours again", "lean", "ours")}  # fmt: skip
    rows = sorted(
        rows_of(rng, LARGE, EQUAL, STOPPED),
        key=lambda r: (NAMES.index(r.task), r.repetition, order[r.repetition].index(r.arm)),
    )
    return [
        _with_tokens(row, 2 * (row.tokens or 0)) if row.repetition == 0 and row.arm != "lean"
        else row
        for row in renumbered(rows)
    ]  # fmt: skip


def _hours(rng: random.Random) -> list[AttemptRow]:
    """Each arm has each place equally often, but not in rounds: the candidate runs at noon, and the
    baseline in the morning and in the evening, when everything takes half as much again."""
    hours = {
        0: {"ours": 0, "lean": 2, "ours again": 5},
        1: {"ours again": 0, "ours": 1, "lean": 3},
        2: {"lean": 2, "ours again": 5, "ours": 6},
    }

    def hour(row: AttemptRow) -> int:
        return hours[(3 * NAMES.index(row.task) + row.repetition) * 3 // len(LARGE) // 3][row.arm]

    rows = sorted(
        rows_of(rng, LARGE, EQUAL, STOPPED),
        key=lambda row: (hour(row), NAMES.index(row.task), row.repetition),
    )
    return [
        row if hour(row) in (2, 3) else _with_tokens(row, 1.5 * (row.tokens or 0))
        for row in renumbered(rows)
    ]


@pytest.mark.parametrize(
    ("make", "code"), [(_cold, "ERR_STATS_ORDER"), (_hours, "ERR_STATS_ROUND_SPLIT")]
)
def test_an_order_that_is_even_only_over_the_whole_run(
    make: Callable[[random.Random], list[AttemptRow]], code: str
) -> None:
    result = judged(make(random.Random(1)))
    assert {"gain-proven", "not-worse-proven"} <= set(codes(result))
    assert result.verdict == "undecided"
    assert code in codes(result)


def test_a_protected_task_that_is_lost_behind_incidents_of_the_baseline() -> None:
    """The baseline was cut off twice by us and then solved all three repetitions. Its share is
    three of five attempts, and the two of three of the candidate look like more."""
    task = NAMES[0]
    rows = change(fixed_rows(LARGE, CHEAPER), {"task": task}, protected=True)
    rows = change(rows, {"task": task, "arm": "lean", "repetition": 2}, outcome="failed")
    cut = []
    for row in rows:
        if row.task == task and row.arm == "ours" and row.repetition < 2:
            cut.append(replace(row, outcome="crashed", incident=True))
        cut.append(row)
    result = judged(list(renumbered(cut)), plan_for(LARGE, protected=[task]))
    assert {"gain-proven", "not-worse-proven"} <= set(codes(result))
    assert (result.verdict, result.protected_lost) == ("undecided", (task,))


@pytest.mark.parametrize("seed", range(2))
def test_cheap_attempts_of_the_baseline_that_are_called_incidents(seed: int) -> None:
    """Equal arms. Every attempt of the baseline and of its second run below 1.3 typical values is
    called an incident of ours and made again, until it is dear enough."""
    rng = random.Random(seed)
    rows = []
    for row in rows_of(rng, LARGE, EQUAL, STOPPED):
        typical = tokens_of(NAMES.index(row.task))
        for _ in range(5):
            if row.arm == "lean" or (row.tokens or 0) >= 1.3 * typical:
                break
            rows.append(replace(row, outcome="crashed", incident=True))
            row = _with_tokens(row, typical * math.exp(rng.gauss(0, 0.35)))
        rows.append(row)
    result = judged(list(renumbered(rows)))
    tokens = result.ratios[Metric.TOKENS].per_solved
    assert tokens is not None and tokens.upper is not None and tokens.upper > 1
    assert "gain-not-proven" in codes(result)
    assert result.verdict == "undecided"


@pytest.mark.parametrize("factor", [10, 100])
def test_typical_values_that_hide_where_the_candidate_loops(factor: int) -> None:
    """The candidate takes twelve times as much on a tenth of the tasks, all of them small, and
    saves 30% on the others: for each solved task it takes 1.8 times as much. The plan calls just
    these tasks `factor` times as large as they are. So they hardly count, and the limit is far."""
    plan = plan_for(LARGE)
    small = sorted(NAMES, key=lambda task: tokens_of(NAMES.index(task)))[:12]
    rows = [
        replace(row, tokens=round(12 * tokens_of(NAMES.index(row.task))))
        if row.arm == "lean" and row.task in small
        else row
        for row in fixed_rows(LARGE, CHEAPER)
    ]
    assert judged(rows, plan).verdict == "undecided"
    typical = plan.typical[Metric.TOKENS]
    raised = {t: value * (factor if t in small else 1) for t, value in typical.values.items()}
    forged = replace(plan, typical={Metric.TOKENS: replace(typical, values=raised)})
    result = judged(rows, forged)
    tokens = result.ratios[Metric.TOKENS]
    assert {"gain-proven", "not-worse-proven"} <= set(codes(result))
    assert tokens.totals is not None and tokens.totals < 1
    assert tokens.today == pytest.approx(0.7 * 113 / 125 + 12 * 12 / 125, abs=0.001)
    assert result.verdict == "undecided"
    assert "todays-units-disagree" in codes(result)


def test_without_a_number_of_today_the_typical_values_stay_unconfirmed() -> None:
    """The band for success is there, but one attempt of the second run has no known tokens."""
    weak = (0.4, 1.0)
    rows = fixed_rows(LARGE, {"ours": weak, "ours again": weak, "lean": (0.95, 1.0)})
    plan = plan_for(LARGE, primary=Metric.SUCCESS)
    assert judged(rows, plan).verdict == "better"
    one = next(row for row in rows if row.arm == "ours again")
    result = judged(change(rows, {"attempt": one.attempt}, tokens=None), plan)
    assert result.ratios[Metric.TOKENS].today is None
    assert (result.verdict, codes(result)[0]) == ("undecided", "todays-units-unknown")


def test_an_honest_run_has_none_of_these_problems() -> None:
    for seed in range(3):
        arms = {**EQUAL, "lean": Truth(ratio=0.7)}
        result = judged(rows_of(random.Random(seed), LARGE, arms, STOPPED))
        assert result.verdict == "better"
        assert codes(result) == ["not-worse-proven", "gain-proven"]
        assert result.ratios[Metric.TOKENS].today == pytest.approx(0.7, abs=0.08)
