"""Alternating order (plan §11.4): the same run, and every place about equally often."""

import random
from collections.abc import Sequence
from dataclasses import replace

import pytest
from harness_eval.stats import AttemptRow, Metric, Problem, evaluate
from harness_eval.stats.order import order_problems
from harness_eval.stats.rows import read_rows
from tests.harness_eval.stats.synthetic import (
    OTHER_SUITE,
    SAME,
    SUITE,
    Truth,
    change,
    fixed_rows,
    plan_for,
    renumbered,
    rows_of,
    run_named,
    suite_for,
    tasks_of,
)

LARGE = (1,) * 125
ARMS = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.6)}


def problems(rows: Sequence[AttemptRow], shape: Sequence[int]) -> tuple[Problem, ...]:
    return order_problems(read_rows(rows, plan_for(shape)), "ours", "lean")


def by_arm(rows: Sequence[AttemptRow], order: Sequence[str]) -> list[AttemptRow]:
    """The same rows with this order of the arms in every round."""
    key = {arm: place for place, arm in enumerate(order)}
    tasks = {task: index for index, (task, _) in enumerate(tasks_of(LARGE))}
    ordered = sorted(rows, key=lambda r: (tasks[r.task], r.repetition, key[r.arm]))
    return list(renumbered(ordered))


@pytest.mark.parametrize("tasks", [1, 2, 3, 4, 5, 7, 36, 125])
@pytest.mark.parametrize("repetitions", [3, 4, 5])
def test_the_rotation_of_the_runner_is_always_allowed(tasks: int, repetitions: int) -> None:
    """Two to six arms. The last round of the rotation is often incomplete."""
    shape = (1,) * tasks
    for extra in range(4):
        candidates = ["lean", *(f"other-{index}" for index in range(extra))]
        arms = {**ARMS, **dict.fromkeys(candidates, (1.0, 1.0))}
        rows = fixed_rows(shape, arms, repetitions)
        table = read_rows(rows, plan_for(shape, candidates, repetitions=repetitions))
        for candidate in (*candidates, "ours again"):
            assert order_problems(table, "ours", candidate) == ()


@pytest.mark.parametrize(
    "order", [("ours", "lean", "ours again"), ("lean", "ours", "ours again"),
              ("ours again", "ours", "lean")]
)  # fmt: skip
def test_an_arm_with_a_place_of_its_own_wins_nothing(order: Sequence[str]) -> None:
    rows = by_arm(fixed_rows(LARGE, ARMS), order)
    (problem,) = problems(rows, LARGE)
    assert problem.code == "ERR_STATS_ORDER"
    assert "375" in problem.message
    assert evaluate(fixed_rows(LARGE, ARMS), plan_for(LARGE)).of("lean").verdict == "better"
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    assert result.verdict == "undecided"
    assert "ERR_STATS_ORDER" in [reason.code for reason in result.reasons]
    tokens = result.ratios[Metric.TOKENS].per_solved
    assert tokens is not None and tokens.estimate == pytest.approx(0.6, abs=0.01)


def test_one_exchanged_round_is_already_more_than_a_rotation_leaves() -> None:
    """36 rounds, so each of three arms was at each place 12 times. Two arms change their places in
    one round: 11 against 13. An incomplete last round leaves a difference of one, not of two."""
    shape = (1,) * 12
    rows = fixed_rows(shape, ARMS)
    assert problems(rows, shape) == ()
    first = {"task": rows[0].task, "repetition": 0}
    ours, lean = (
        next(r for r in rows if r.arm == arm and r.task == first["task"])
        for arm in ("ours", "lean")
    )
    rows = change(rows, {**first, "arm": "ours"}, attempt=lean.attempt)
    rows = change(rows, {**first, "arm": "lean"}, attempt=ours.attempt)
    (problem,) = problems(rows, shape)
    assert problem.code == "ERR_STATS_ORDER"
    assert "11 of 36" in problem.message and "13" in problem.message


def test_one_arm_after_the_other_is_no_alternating_order() -> None:
    rows = sorted(fixed_rows(LARGE, ARMS), key=lambda r: (r.arm, r.attempt))
    codes = [p.code for p in problems(list(renumbered(rows)), LARGE)]
    assert codes == ["ERR_STATS_ROUND_SPLIT", "ERR_STATS_ORDER"]


def test_a_shuffled_order_that_favours_nobody_much_is_still_checked() -> None:
    """The allowed difference is that of a rotation, not a share: 30 of 375 rounds are too many."""
    rows = fixed_rows(LARGE, ARMS)
    turned = by_arm(rows, ("ours", "ours again", "lean"))
    moved = {(r.task, r.repetition) for r in turned[:180]}
    mixed = [r for r in turned if (r.task, r.repetition) in moved]
    rest = [r for r in rows if (r.task, r.repetition) not in moved]
    assert [p.code for p in problems(list(renumbered([*mixed, *rest])), LARGE)] == [
        "ERR_STATS_ORDER"
    ]


def test_a_baseline_from_an_earlier_run_is_for_a_quick_look_only() -> None:
    rows = change(fixed_rows(LARGE, ARMS), {"arm": "ours"}, run=run_named("last week"))
    (problem,) = problems(rows, LARGE)
    assert problem.code == "ERR_STATS_OTHER_RUN"
    assert len(problem.places) == 375
    result = evaluate(rows, plan_for(LARGE)).of("lean")
    assert result.verdict == "undecided"
    assert [r.code for r in result.reasons][:2] == ["ERR_STATS_OTHER_RUN", "ERR_STATS_NO_BAND"]
    assert result.ratios[Metric.TOKENS].per_solved is not None


def test_a_quick_look_may_still_find_a_loss() -> None:
    """A loss of success does not come from a warm cache. A higher cost may."""
    lost = {**ARMS, "lean": (0.7, 0.6)}
    rows = change(fixed_rows(LARGE, lost), {"arm": "ours"}, run=run_named("last week"))
    assert evaluate(rows, plan_for(LARGE)).of("lean").verdict == "worse"
    dearer = {**ARMS, "lean": (1.0, 2.0)}
    first = by_arm(fixed_rows(LARGE, dearer), ("lean", "ours", "ours again"))
    assert evaluate(fixed_rows(LARGE, dearer), plan_for(LARGE)).of("lean").verdict == "worse"
    assert evaluate(first, plan_for(LARGE)).of("lean").verdict == "undecided"


def test_a_higher_cost_in_another_run_is_no_verdict() -> None:
    """The two baselines ran in turns today and give a sound band. The candidate ran last week, and
    prices, caches and the machine were other ones."""
    baselines = fixed_rows(LARGE, {arm: ARMS[arm] for arm in ("ours", "ours again")})
    dearer = [
        replace(row, run=run_named("last week")) for row in fixed_rows(LARGE, {"lean": (1.0, 1.5)})
    ]
    found = evaluate([*baselines, *dearer], plan_for(LARGE))
    assert found.noise.ratios[Metric.TOKENS] == 1.0
    lean = found.of("lean")
    tokens = lean.ratios[Metric.TOKENS].per_solved
    assert tokens is not None and tokens.lower is not None and tokens.lower > 1
    assert lean.verdict == "undecided"
    assert lean.reasons[0].code == "ERR_STATS_OTHER_RUN"


def test_an_arm_of_the_run_that_the_plan_does_not_name_is_missed() -> None:
    """A fourth arm ran and is left out in silence. Its numbers are missing, and the places of the
    other three do not fit."""
    arms = {**ARMS, "secret": (1.0, 1.0)}
    rows = [r for r in fixed_rows(LARGE, arms) if r.arm != "secret"]
    codes = {p.code for name in ("lean", "ours again") for p in order_problems(
        read_rows(rows, plan_for(LARGE)), "ours", name)}  # fmt: skip
    assert codes == {"ERR_STATS_GAP", "ERR_STATS_ORDER"}
    assert evaluate(rows, plan_for(LARGE)).of("lean").verdict == "undecided"


def test_many_small_runs_cannot_add_up_to_an_order() -> None:
    """Each round is its own run and looks harmless alone."""
    rows = by_arm(fixed_rows(LARGE, ARMS), ("ours", "lean", "ours again"))
    single = [
        replace(r, run=run_named(f"run {(r.attempt - 1) // 3}"), attempt=(r.attempt - 1) % 3 + 1)
        for r in rows
    ]
    codes = [p.code for p in problems(single, LARGE)]
    assert codes == ["ERR_STATS_CHOSEN_RUNS", "ERR_STATS_ORDER"]


def test_two_suites_are_two_rotations() -> None:
    shape = (1,) * 8
    tasks = suite_for(shape).tasks
    suites = tuple(
        replace(suite_for(shape, sha256=digest), tasks=part)
        for digest, part in ((SUITE, tasks[:4]), (OTHER_SUITE, tasks[4:]))
    )
    rows = []
    for number, suite in enumerate(suites):
        names = [task.task for task in suite.tasks]
        part = [r for r in fixed_rows(shape, ARMS, 4) if r.task in names]
        again = _rotated(part, names)
        rows += [
            replace(r, run=run_named(f"suite {number}"), suite_sha256=suite.sha256) for r in again
        ]
    table = read_rows(rows, plan_for(shape, suites=suites, repetitions=4))
    assert order_problems(table, "ours", "lean") == ()


def _rotated(rows: Sequence[AttemptRow], names: Sequence[str]) -> list[AttemptRow]:
    arms = tuple(ARMS)
    key = {}
    for index, name in enumerate(names):
        for repetition in range(4):
            start = (index + repetition) % len(arms)
            for place, arm in enumerate((*arms[start:], *arms[:start])):
                key[name, repetition, arm] = (index, repetition, place)
    return list(renumbered(sorted(rows, key=lambda r: key[r.task, r.repetition, r.arm])))


def test_a_rerun_after_an_incident_keeps_the_place_of_the_first_try() -> None:
    """Five rounds that the baseline began were cut off, and it ran again at the very end. It is
    still the arm that found a cold machine there."""
    shape = (1,) * 9
    rows = fixed_rows(shape, ARMS)
    begun = [row for row in rows if row.arm == "ours" and row.attempt % 3 == 1][:5]
    cut = [replace(row, outcome="crashed", incident=True) for row in begun]
    late = [replace(row, attempt=number) for number, row in enumerate(begun, len(rows) + 1)]
    kept = [row for row in rows if row not in begun]
    assert problems([*cut, *kept, *late], shape) == ()


def test_a_warm_cache_makes_no_winner() -> None:
    """Hole 10 of the review: equal arms, but the candidate always comes second and finds 15% of
    its tokens in the cache. Before, this was "better" in 40 of 40 runs."""
    arms = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.7)}
    for seed in range(3):
        rows = by_arm(rows_of(random.Random(seed), LARGE, arms), ("ours", "lean", "ours again"))
        assert evaluate(rows, plan_for(LARGE)).of("lean").verdict == "undecided"


def test_whole_repetitions_from_two_runs_are_allowed() -> None:
    """A sample that grows: three repetitions in the first run and three more in a second one."""
    first = fixed_rows(LARGE, ARMS)
    more = [replace(r, repetition=r.repetition + 3, run=run_named("the second run")) for r in first]
    table = read_rows([*first, *more], plan_for(LARGE, repetitions=6))
    assert order_problems(table, "ours", "lean") == ()
    other = [r if r.task != first[0].task else replace(r, repetition=(r.repetition + 3) % 6)
             for r in (*first, *more)]  # fmt: skip
    found = order_problems(read_rows(other, plan_for(LARGE, repetitions=6)), "ours", "lean")
    assert [p.code for p in found] == ["ERR_STATS_CHOSEN_RUNS"]
    assert "6 repetitions" in found[0].message


def test_a_gap_names_the_numbers_that_are_not_there() -> None:
    """Number 8 is not there, and neither are 11 and 12."""
    rows = fixed_rows(LARGE, ARMS)
    moved = [replace(r, attempt=r.attempt + (r.attempt > 7) + 2 * (r.attempt > 9)) for r in rows]
    (problem,) = problems(moved, LARGE)
    assert problem.code == "ERR_STATS_GAP"
    assert "3 attempts" in problem.message and "8, 11, 12)" in problem.message
    last = max(rows, key=lambda row: row.attempt)
    absurd = change(rows, {"attempt": last.attempt}, attempt=10**15)
    (problem,) = problems(absurd, LARGE)
    assert f"{10**15 - 1125:,} attempts" in problem.message
    assert "(no. 1125, 1126, 1127, 1128, 1129, ...)" in problem.message


def test_a_round_that_an_interruption_cut_in_two_is_still_one_round() -> None:
    """The runner goes on in the same round. A round whose second arm came hours later is split."""
    rows = fixed_rows((1,) * 9, ARMS)
    cut = replace(rows[4], outcome="crashed", incident=True)
    assert problems(list(renumbered([*rows[:4], cut, *rows[4:]])), (1,) * 9) == ()
    (problem,) = [
        p
        for p in problems(list(renumbered([*rows[:4], *rows[5:], rows[4]])), (1,) * 9)
        if p.code == "ERR_STATS_ROUND_SPLIT"
    ]
    assert [(p.task, p.repetition) for p in problem.places] == [(rows[4].task, rows[4].repetition)]
