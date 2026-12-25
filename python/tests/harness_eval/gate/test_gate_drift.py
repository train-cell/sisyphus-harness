"""All live parts together against the last good state (plan §10.4 "Drift check"): many losses that
each hide in the noise are found, luck does not take good changes back, and "not known" is no yes.

The attempts come from worlds whose truth is known, and the statistics are the real ones. The whole
way with the real arena and the real kernel is in `harness_evolve/rollout/test_drift.py`."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from functools import lru_cache
from itertools import combinations
from typing import Any

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.drift import settle
from harness_eval.gate.errors import GateError
from harness_eval.gate.evidence import CHANGED, KEPT_BACK, NO_WALL, SCORER, WAITS, Fault, Runs
from harness_eval.gate.facts import Registration, States, parse_states
from harness_eval.gate.paired import chance_of_loss
from harness_eval.gate.size import size_of_drift
from harness_eval.gate.trial import (
    AGAIN,
    BASELINE,
    CANDIDATE,
    EVERY_PART,
    REGRESSION,
    SEALED,
    STEADY,
    Stage,
    Trial,
    check,
    parse,
)
from harness_eval.stats import AttemptRow
from harness_protocol.canonical import canonical_sha256
from tests.harness_eval.gate.gate_kit import (
    JUDGE,
    POLICY,
    PYTHON,
    SHAPES,
    SURE,
    arm_with,
    attempts,
    limits_of,
    saving_trial,
    suite_of,
    with_trial,
)
from tests.harness_eval.stats.synthetic import (
    SAME,
    Truth,
    World,
    renumbered,
    run_named,
)

GOOD = {"rule.one": "a" * 64, "rule.two": "b" * 64}
LIVE = {"rule.one": "c" * 64, "rule.two": "b" * 64, "skill.new": "d" * 64}
# The open suites and one batch that was made for this comparison.
SHAPE = (*SHAPES[REGRESSION], *((1,) * 80))
PROTECTED = (0, 1, 2, 3)
OFTEN = size_of_drift(POLICY, sum(SHAPE)).repetitions[REGRESSION]


@lru_cache(maxsize=64)
def compared(truth: Truth = SAME, world: World = SURE, seed: str = "drift") -> Runs:
    suite = suite_of(REGRESSION, SHAPE, PROTECTED)
    stage = Stage((suite,), (limits_of(suite),), OFTEN, seed=7)
    earlier = f"{seed} usual"
    trial = Trial(
        candidate_id="good-1",
        artifact_id=EVERY_PART,
        candidate_sha256=canonical_sha256(LIVE),
        baseline_sha256=canonical_sha256(GOOD),
        benefit=STEADY,
        money_unknown=False,
        policy_sha256=POLICY.sha256,
        judge_sha256=JUDGE,
        python_sha256=PYTHON,
        arms={
            BASELINE: arm_with(canonical_sha256(GOOD)),
            AGAIN: arm_with(canonical_sha256(GOOD)),
            CANDIDATE: arm_with(canonical_sha256(LIVE)),
        },
        usual={REGRESSION: (run_named(earlier),)},
        stages={REGRESSION: stage},
    )
    return Runs(
        trial,
        {REGRESSION: _made(stage, {BASELINE: SAME, AGAIN: SAME, CANDIDATE: truth}, world, seed)},
        {REGRESSION: _made(stage, {BASELINE: SAME}, world, earlier)},
        (),
        ("e" * 64,),
    )


def _made(stage: Stage, arms: dict[str, Truth], world: World, seed: str) -> tuple[AttemptRow, ...]:
    return attempts(REGRESSION, stage, arms, world, seed, seed, shape=SHAPE)


def states(runs: Runs, **changes: Any) -> States:
    registration = Registration(
        experiment_id=runs.trial.experiment_id,
        primary_outcome=STEADY,
        margin=POLICY.drift.margin,
        max_attempts=10_000,
        scorer_sha256=JUDGE,
        registered_utc="2026-12-24T08:00:00.000Z",
        candidate_id=None,
    )
    return replace(States("good-1", GOOD, LIVE, registration, ()), **changes)


def said(runs: Runs) -> tuple[str, str]:
    found = settle(states(runs), runs, POLICY)
    return found.verdict, found.code


def with_rows(runs: Runs, change: Callable[[AttemptRow], AttemptRow | None]) -> Runs:
    changed = [change(row) for row in runs.rows[REGRESSION]]
    kept = tuple(renumbered(row for row in changed if row is not None))
    assert kept != runs.rows[REGRESSION]
    return replace(runs, rows={REGRESSION: kept})


def test_the_comparison_has_the_size_of_a_release() -> None:
    assert OFTEN * sum(SHAPE) >= POLICY.drift.pairs == 500
    assert POLICY.drift.margin == 0.05
    # With the open suites alone each task is done more often.
    assert size_of_drift(POLICY, 36).repetitions[REGRESSION] == 14


def test_the_same_quality_is_fine() -> None:
    found = settle(states(compared()), compared(), POLICY)
    assert (found.verdict, found.value) == ("fine", 0.0), found


def test_a_better_state_is_fine() -> None:
    assert said(compared(Truth(ratio=0.7)))[0] == "fine"


def test_ten_losses_that_each_hide_in_the_noise_are_found_together() -> None:
    """One of them is a loss of 2 in 100. No comparison of a single change can tell that."""
    world = World(success=0.98, spread=60.0, noise=0.2, taste=0.05, limit=4.0)
    one = compared(Truth(loss=0.02), world, "one loss")
    assert said(one)[0] != "worse"
    runs = compared(Truth(loss=0.2), world, "ten losses")
    ten = settle(states(runs), runs, POLICY)
    assert ten.verdict == "worse", ten
    assert ten.value is not None
    assert ten.value < -POLICY.drift.margin


def test_what_costs_more_on_every_task_is_worse() -> None:
    assert said(compared(Truth(ratio=1.4))) == ("worse", "REJECT_DEARER")


def test_a_protected_task_that_is_lost_is_worse_and_one_unlucky_try_is_not() -> None:
    protected = compared().trial.stages[REGRESSION].tasks[0].task

    def lost(times: int) -> Runs:
        def change(row: AttemptRow) -> AttemptRow:
            is_it = row.task == protected and row.arm == CANDIDATE and row.repetition < times
            return replace(row, outcome="failed") if is_it else row

        return with_rows(compared(), change)

    assert said(lost(1))[0] == "fine"
    assert said(lost(OFTEN)) == ("worse", "REJECT_PROTECTED_CASE")
    assert protected in settle(states(lost(OFTEN)), lost(OFTEN), POLICY).text


def test_luck_takes_nothing_back() -> None:
    """Tasks that are sometimes solved and sometimes not, with nothing changed at all."""
    world = World(success=0.9, spread=20.0, noise=0.35, taste=0.0, limit=4.0)
    words = [said(compared(SAME, world, f"luck {number}"))[0] for number in range(40)]
    assert words.count("worse") <= 4, words


def test_what_an_incident_hides_is_not_known() -> None:
    names = {task.task for task in compared().trial.stages[REGRESSION].tasks[10:30]}

    def change(row: AttemptRow) -> AttemptRow:
        is_it = row.task in names and row.arm == CANDIDATE
        return replace(row, outcome="crashed", incident=True) if is_it else row

    assert said(with_rows(compared(), change))[0] == "undecided"


def test_too_few_tasks_prove_nothing_but_can_show_a_loss() -> None:
    runs = compared()
    few = replace(runs.trial.stages[REGRESSION], repetitions=OFTEN - 1)
    trial = replace(runs.trial, stages={REGRESSION: few})
    shorter = with_rows(
        replace(runs, trial=trial), lambda row: row if row.repetition < OFTEN - 1 else None
    )
    assert said(shorter) == ("undecided", "DEFER_SAMPLE_TOO_SMALL")
    gone = with_rows(
        shorter, lambda row: replace(row, outcome="failed") if row.arm == CANDIDATE else row
    )
    assert said(gone)[0] == "worse"


@pytest.mark.parametrize("code", [CHANGED, KEPT_BACK])
def test_evidence_that_somebody_has_touched_decides_nothing(code: str) -> None:
    """Also when its numbers are good or bad."""
    for truth in (SAME, Truth(broken=0.5)):
        runs = replace(compared(truth), faults=(Fault("", code, "somebody was here"),))
        assert said(runs) == ("undecided", code)


@pytest.mark.parametrize("code", [WAITS, SCORER, NO_WALL])
def test_runs_that_say_nothing_are_made_again(code: str) -> None:
    runs = replace(compared(), faults=(Fault("", code, "the judge has changed"),))
    with pytest.raises(GateError, match="ERR_DRIFT_RUNS") as refused:
        said(runs)
    assert refused.value.detail == "the judge has changed"


@pytest.mark.parametrize(
    "changes",
    [
        {"state_id": "good-2"},
        {"good": LIVE},
        {"live": GOOD},
        {"live": {**LIVE, "rule.three": "f" * 64}},
        {"registration": None},
    ],
)
def test_it_is_about_these_two_states(changes: dict[str, Any]) -> None:
    runs = compared()
    with pytest.raises(GateError, match="ERR_DRIFT_RUNS"):
        settle(states(runs, **changes), runs, POLICY)


@pytest.mark.parametrize(
    "changes",
    [
        {"experiment_id": "plan-other"},
        {"primary_outcome": "tokens"},
        {"margin": 0.1},
        {"scorer_sha256": "0" * 64},
    ],
)
def test_it_was_registered_like_this(changes: dict[str, Any]) -> None:
    runs = compared()
    given = states(runs)
    assert given.registration is not None
    other = replace(given, registration=replace(given.registration, **changes))
    with pytest.raises(GateError, match="ERR_DRIFT_RUNS"):
        settle(other, runs, POLICY)


@pytest.mark.parametrize(
    ("arm", "wrong"),
    [
        (CANDIDATE, {"model_id": "local/other"}),
        (CANDIDATE, {"version": "ours-1+000000000000"}),
        (AGAIN, {"model_id": "local/other"}),
    ],
)
def test_two_states_differ_only_in_their_parts(arm: str, wrong: dict[str, Any]) -> None:
    runs = compared()
    arms = {**runs.trial.arms, arm: {**runs.trial.arms[arm], **wrong}}
    other = replace(runs, trial=replace(runs.trial, arms=arms))
    # It is registered as this very declaration, so only the difference of the arms counts.
    with pytest.raises(GateError, match="compares more than the parts"):
        settle(states(other), other, POLICY)


def test_the_trial_of_a_change_is_no_comparison_of_states_and_the_other_way_round() -> None:
    change = saving_trial()
    with pytest.raises(GateError, match="ERR_DRIFT_RUNS"):
        settle(states(change), change, POLICY)
    steady = with_trial(
        benefit=STEADY,
        stages={REGRESSION: change.trial.stages[REGRESSION]},
        usual={REGRESSION: change.trial.usual[REGRESSION]},
    )(change)
    word = decide(steady, POLICY)
    assert word.decision == "reject"
    [no] = [one for one in word.checks if one.check == "registration"]
    assert no.code == "REJECT_NOT_DECLARED"


def test_a_comparison_of_states_has_one_stage() -> None:
    trial = compared().trial
    assert parse(trial.text()) == trial
    assert trial.purpose == "drift"
    sealed = saving_trial().trial.stages[SEALED]
    with pytest.raises(GateError, match="one stage"):
        check(replace(trial, stages={**trial.stages, SEALED: sealed}))


@pytest.mark.parametrize(
    "data",
    [
        None,
        {"state_id": "good-1"},
        {"state_id": 1, "good": {}, "live": {}, "registration": None, "runs": []},
        {"state_id": "good-1", "good": [], "live": {}, "registration": None, "runs": []},
        {"state_id": "good-1", "good": {"a": 1}, "live": {}, "registration": None, "runs": []},
        {"state_id": "good-1", "good": {}, "live": {}, "registration": {}, "runs": []},
        {"state_id": "good-1", "good": {}, "live": {}, "registration": None, "runs": [1]},
    ],
)
def test_facts_that_are_no_states_are_refused(data: object) -> None:
    with pytest.raises(GateError, match="ERR_GATE_REQUEST"):
        parse_states(data)


def test_the_exact_test_for_one_task() -> None:
    # 5 tries now and 10 before. All 10 were good: how often are at most this many of 5 good?
    assert chance_of_loss(5, 5, 10, 10) == 1
    assert chance_of_loss(4, 5, 10, 10) == pytest.approx(1 / 3)
    assert chance_of_loss(0, 5, 10, 10) == pytest.approx(1 / 3003)
    assert chance_of_loss(0, 5, 0, 10) == 1
    assert chance_of_loss(2, 5, 4, 10) == 1 - chance_of_wins_above(2, 5, 6, 15)


def chance_of_wins_above(solved: int, tries: int, good: int, everything: int) -> float:
    """The same by counting every hand of cards."""
    hands = list(combinations(range(everything), tries))
    return sum(sum(card < good for card in hand) > solved for hand in hands) / len(hands)
