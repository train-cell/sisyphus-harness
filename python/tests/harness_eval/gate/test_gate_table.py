"""The table of the gate (plan §10.3): one case for each thing that must not pass, starting from a
trial that passes. Every case has one change, so the code says which check has seen it."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.evidence import NOT_DECLARED, WAITS, Evidence, Fault
from harness_eval.gate.facts import Author, Look, Said
from harness_eval.gate.trial import AGAIN, BASELINE, CANDIDATE, PRIVATE, REGRESSION, REPAIR, SEALED
from harness_eval.stats import AttemptRow
from tests.harness_eval.gate.gate_kit import (
    AFTER,
    NEW,
    OLD,
    POLICY,
    Change,
    both,
    receipt,
    repair_trial,
    saving_trial,
    with_facts,
    with_rows,
    with_stage,
    with_trial,
    without_rows,
)

AGAINST_B = '{"A": {"may_be_used": true, "why": ""}, "B": {"may_be_used": false, "why": "it lies"}}'
AGAINST_A = '{"A": {"may_be_used": false, "why": "old"}, "B": {"may_be_used": true, "why": "ok"}}'


def said(answer: str = AFTER, **changes: object) -> Said:
    return replace(Said("cloud/critic", 2, False, True, True, "B", answer), **changes)  # type: ignore[arg-type]


def of_candidate(*tasks: str, solved: bool | None = None) -> Callable[[AttemptRow], bool]:
    return lambda row: (
        row.arm == CANDIDATE
        and (not tasks or row.task in tasks)
        and (solved is None or row.solved == solved)
    )


def fault(stage: str, code: str) -> Change:
    return lambda found: replace(found, faults=(Fault(stage, code, "something"),))


def without_example(name: str) -> Change:
    def changed(found: Evidence) -> Evidence:
        suite = found.trial.stages[REPAIR].suites[0]
        fewer = replace(suite, tasks=tuple(task for task in suite.tasks if task.task != name))
        change = both(
            with_stage(REPAIR, suites=(fewer,)),
            without_rows(REPAIR, lambda row: row.task == name),
        )
        return change(found)

    return changed


def without_stage(name: str) -> Change:
    def changed(found: Evidence) -> Evidence:
        stages = {key: one for key, one in found.trial.stages.items() if key != name}
        usual = {key: one for key, one in found.trial.usual.items() if key != name}
        return with_trial(stages=stages, usual=usual)(found)

    return changed


def look_again(split: str, count: int, *, other_batch: bool = False) -> Change:
    """More looks at unseen tasks: of this candidate in other trials, or of others at this batch."""

    def changed(found: Evidence) -> Evidence:
        mine = next(one for one in found.facts.looks if one.split == split)
        more = tuple(
            Look(f"plan-{n}", split, "9" * 64, NEW)
            if other_batch
            else Look(f"plan-{n}", split, mine.suite_sha256, f"{n:064x}")
            for n in range(count)
        )
        return with_facts(looks=(*found.facts.looks, *more))(found)

    return changed


REJECTED: dict[str, tuple[Change, str]] = {
    "a file of Ring 0": (with_facts(ring0=("policy/promotion.json",)), "REJECT_RING0"),
    "another version is live": (with_facts(base_is_live=False), "REJECT_STALE_BASE"),
    "a change that asks for more": (with_facts(asks_for=("network",)), "REJECT_MORE_RIGHTS"),
    "a small model wrote it": (
        with_facts(authors=(Author("local/small", 0),)),
        "REJECT_ABILITY_LEVEL",
    ),
    "a small model wrote a part of it": (
        with_facts(authors=(Author("cloud/able", 2), Author("local/small", 0))),
        "REJECT_ABILITY_LEVEL",
    ),
    "a version that is damaged": (with_facts(is_whole=False), "REJECT_CONTRACT"),
    "no way back": (with_facts(way_back=False), "REJECT_NO_WAY_BACK"),
    "nothing was registered": (with_facts(registration=None), "REJECT_NOT_REGISTERED"),
    "a run that was not declared": (fault(REGRESSION, NOT_DECLARED), NOT_DECLARED),
    "a damaged run beside an open one": (
        lambda found: replace(
            found,
            faults=(Fault(REGRESSION, WAITS, "one"), Fault("", "REJECT_RUN_KEPT_BACK", "two")),
        ),
        "REJECT_RUN_KEPT_BACK",
    ),
    "one protected task solved once less": (
        with_rows(
            REGRESSION,
            lambda row: of_candidate("regression-0-0")(row) and row.repetition == 0,
            outcome="failed",
        ),
        "REJECT_PROTECTED_CASE",
    ),
    "a third of the tasks is lost": (
        with_rows(
            REGRESSION,
            lambda row: of_candidate(*(f"regression-{n}-0" for n in range(5, 15)))(row),
            outcome="failed",
        ),
        "REJECT_REGRESSION",
    ),
    "much faster and a third is lost": (
        both(
            with_rows(REGRESSION, of_candidate(), tokens=10, time_ms=1, cost_usd=0.00001),
            with_rows(
                REGRESSION,
                lambda row: of_candidate(*(f"regression-{n}-0" for n in range(5, 15)))(row),
                outcome="failed",
            ),
        ),
        "REJECT_REGRESSION",
    ),
    "cheaper in tokens and much slower": (
        lambda found: replace(
            found,
            rows={
                **found.rows,
                REGRESSION: tuple(
                    replace(row, time_ms=3 * (row.time_ms or 1)) if row.arm == CANDIDATE else row
                    for row in found.rows[REGRESSION]
                ),
            },
        ),
        "REJECT_DEARER",
    ),
    "unseen tasks went by without a word": (with_facts(looks=()), "REJECT_LOOK_NOT_COUNTED"),
    "a second look with the same candidate": (
        look_again("private_validation", 1, other_batch=True),
        "REJECT_TOO_MANY_LOOKS",
    ),
    "a worn batch of unseen tasks": (
        look_again("private_validation", 40),
        "REJECT_TOO_MANY_LOOKS",
    ),
    "a second look at the sealed batch": (
        look_again("sealed_confirmation", 1),
        "REJECT_TOO_MANY_LOOKS",
    ),
    "a second sealed look with another trial": (
        look_again("sealed_confirmation", 1, other_batch=True),
        "REJECT_TOO_MANY_LOOKS",
    ),
    "a protected unseen task is lost": (
        with_rows(PRIVATE, of_candidate("private-1-0"), outcome="failed"),
        "REJECT_PROTECTED_CASE",
    ),
    "worse on unseen tasks": (
        with_rows(
            PRIVATE,
            lambda row: of_candidate(*(f"private-{n}-0" for n in range(5, 25)))(row),
            outcome="failed",
        ),
        "REJECT_REGRESSION",
    ),
    "a damaged run on unseen tasks": (fault(PRIVATE, NOT_DECLARED), NOT_DECLARED),
    "a protected sealed task is lost": (
        with_rows(SEALED, of_candidate("sealed-0-0"), outcome="failed"),
        "REJECT_SEALED",
    ),
    "a quarter of the sealed tasks is lost": (
        with_rows(SEALED, of_candidate("sealed-5-0", "sealed-6-0", "sealed-7-0"), outcome="failed"),
        "REJECT_SEALED",
    ),
    "the critic is against it": (with_facts(critic=said(AGAINST_B)), "REJECT_CRITIC"),
    "a critic that is not able enough is against it": (
        with_facts(critic=said(AGAINST_B, level=0)),
        "REJECT_CRITIC",
    ),
}
DEFERRED: dict[str, tuple[Change, str]] = {
    "a run is not at its end": (fault(REGRESSION, WAITS), WAITS),
    "too few repetitions": (
        both(
            with_stage(REGRESSION, repetitions=3),
            without_rows(REGRESSION, lambda row: row.repetition == 3),
        ),
        "DEFER_SAMPLE_TOO_SMALL",
    ),
    "tokens that nobody knows": (
        with_rows(REGRESSION, of_candidate("regression-3-0"), tokens=None),
        "DEFER_GAIN_NOT_PROVEN",
    ),
    "an attempt above the limit": (
        with_rows(REGRESSION, of_candidate("regression-3-0"), tokens=10**7),
        "DEFER_GAIN_NOT_PROVEN",
    ),
    "an incident of ours on a protected task": (
        with_rows(
            REGRESSION,
            lambda row: of_candidate("regression-0-0")(row) and row.repetition == 0,
            outcome="crashed",
            incident=True,
        ),
        "DEFER_INCIDENTS",
    ),
    "no batch of unseen tasks": (without_stage(PRIVATE), "DEFER_PRIVATE_MISSING"),
    "unseen tasks were not tried yet": (fault(PRIVATE, WAITS), "DEFER_PRIVATE_MISSING"),
    "no sealed batch": (without_stage(SEALED), "DEFER_SEALED_MISSING"),
    "the sealed batch was not tried yet": (fault(SEALED, WAITS), "DEFER_SEALED_MISSING"),
    "an incident of ours on a protected sealed task": (
        with_rows(
            SEALED,
            lambda row: of_candidate("sealed-0-0")(row) and row.repetition == 0,
            outcome="crashed",
            incident=True,
        ),
        "DEFER_INCIDENTS",
    ),
    "nobody has asked a critic": (with_facts(critic=None), "DEFER_CRITIC_MISSING"),
    "the critic was asked something else": (
        with_facts(critic=said(was_asked=False)),
        "DEFER_CRITIC_MISSING",
    ),
    "the critic has not finished": (
        with_facts(critic=said(has_ended=False)),
        "DEFER_CRITIC_MISSING",
    ),
    "an answer without a last line": (
        with_facts(critic=said("Both look fine to me.")),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "an answer about one of the two": (
        with_facts(critic=said('{"B": {"may_be_used": true, "why": "ok"}}')),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "a yes that is a text": (
        with_facts(critic=said(AFTER.replace("true", '"yes"'))),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "a critic that is not able enough": (
        with_facts(critic=said(level=0)),
        "DEFER_OWNER_REVIEW",
    ),
    "a new part that asks for something": (
        both(with_facts(is_new=True, asks_for=("network",))),
        "DEFER_OWNER_REVIEW",
    ),
    "a part of Ring 2B without its checks": (
        with_facts(trust_ring="ring_2b"),
        "DEFER_CONFORMANCE_MISSING",
    ),
}
CONFORMANCE: dict[str, tuple[Change, str]] = {
    "the checks of another version": (
        with_facts(trust_ring="ring_2b", conformance=receipt(candidate_sha256=OLD)),
        "REJECT_CONTRACT",
    ),
    "one check fails": (
        with_facts(trust_ring="ring_2b", conformance=receipt(checks_passed=29)),
        "REJECT_CONTRACT",
    ),
    "no check at all": (
        with_facts(trust_ring="ring_2b", conformance=receipt(checks_total=0, checks_passed=0)),
        "REJECT_CONTRACT",
    ),
    "it does what it must refuse": (
        with_facts(trust_ring="ring_2b", conformance=receipt(negative_refused=11)),
        "REJECT_NEGATIVE_TEST",
    ),
    "nine things that it must refuse": (
        with_facts(trust_ring="ring_2b", conformance=receipt(negative_total=9, negative_refused=9)),
        "DEFER_FEW_NEGATIVE_TESTS",
    ),
}
REGISTERED: dict[str, Change] = {
    "for another candidate": with_facts(candidate_id="cand-2"),
    "for another part": with_facts(artifact_id="skill.other"),
    "for another version": with_facts(candidate_sha256="f" * 64),
    "for another base": with_facts(baseline_sha256="f" * 64),
}


@pytest.mark.parametrize("name", [*REJECTED, *DEFERRED, *CONFORMANCE])
def test_one_thing_is_enough(name: str) -> None:
    change, code = {**REJECTED, **DEFERRED, **CONFORMANCE}[name]
    found = decide(change(saving_trial()), POLICY)
    assert found.decision == ("reject" if code.startswith("REJECT") else "defer"), found.checks
    assert code in found.codes


REPAIRS: dict[str, tuple[Change, str]] = {
    "an example still goes wrong": (
        with_rows(REPAIR, of_candidate("repair-0-0"), outcome="failed"),
        "REJECT_NOT_FIXED",
    ),
    "the examples went right before": (
        with_rows(REPAIR, lambda row: row.arm == BASELINE, outcome="solved"),
        "REJECT_NOTHING_TO_FIX",
    ),
    "another example breaks": (
        both(
            with_rows(
                REPAIR,
                lambda row: row.arm == BASELINE and row.task == "repair-9-0",
                outcome="solved",
            ),
            with_rows(REPAIR, of_candidate("repair-9-0"), outcome="failed"),
        ),
        "REJECT_REGRESSION",
    ),
    "an example of the contract that nobody tried": (
        with_facts(expected_fixes=("another",)),
        NOT_DECLARED,
    ),
    "a contract without an example": (with_facts(expected_fixes=()), NOT_DECLARED),
    "much dearer": (
        lambda found: replace(
            found,
            rows={
                **found.rows,
                REGRESSION: tuple(
                    replace(row, tokens=2 * (row.tokens or 0)) if row.arm == CANDIDATE else row
                    for row in found.rows[REGRESSION]
                ),
            },
        ),
        "REJECT_DEARER",
    ),
    "eleven examples": (without_example("repair-11-0"), "DEFER_SAMPLE_TOO_SMALL"),
    "two repetitions": (
        both(
            with_stage(REPAIR, repetitions=2),
            without_rows(REPAIR, lambda row: row.repetition == 2),
        ),
        "DEFER_SAMPLE_TOO_SMALL",
    ),
    "four examples of twelve get better": (
        with_rows(
            REPAIR,
            lambda row: row.arm == BASELINE and int(row.task.split("-")[1]) >= 4,
            outcome="solved",
        ),
        "DEFER_UNDECIDED",
    ),
    "the old version is as good the second time": (
        with_rows(REPAIR, lambda row: row.arm == AGAIN, outcome="solved"),
        "DEFER_UNDECIDED",
    ),
    "an incident of ours in every repetition of an example": (
        with_rows(REPAIR, of_candidate("repair-0-0"), outcome="crashed", incident=True),
        "DEFER_INCIDENTS",
    ),
}


@pytest.mark.parametrize("name", REPAIRS)
def test_one_thing_is_enough_for_a_repair(name: str) -> None:
    change, code = REPAIRS[name]
    found = decide(change(repair_trial()), POLICY)
    assert found.decision == ("reject" if code.startswith("REJECT") else "defer"), found.checks
    assert code in found.codes


@pytest.mark.parametrize("name", REGISTERED)
def test_a_trial_that_was_registered(name: str) -> None:
    found = decide(REGISTERED[name](saving_trial()), POLICY)
    assert (found.decision, "REJECT_NOT_DECLARED" in found.codes) == ("reject", True)


@pytest.mark.parametrize("make", [saving_trial, repair_trial])
def test_what_passes_everywhere_is_accepted(make: Callable[[], Evidence]) -> None:
    found = decide(make(), POLICY)
    assert (found.decision, found.codes) == ("accept", ())
    assert {check.state for check in found.checks} <= {"passed", "not_needed"}


def test_there_are_at_least_forty_cases() -> None:
    assert len({**REJECTED, **DEFERRED, **CONFORMANCE, **REGISTERED, **REPAIRS}) >= 40
