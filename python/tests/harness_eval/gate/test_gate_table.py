"""The table of the gate (plan §10.3): one case for each thing that must not pass, starting from a
trial that passes. Every case has one change, so the code says which check has seen it."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.evidence import NOT_DECLARED, NOT_NOW, WAITS, Evidence, Fault
from harness_eval.gate.facts import Author, Look
from harness_eval.gate.trial import (
    AGAIN,
    ARMS,
    BASELINE,
    CANDIDATE,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    REPAIR,
    SEALED,
)
from harness_eval.stats import AttemptRow
from tests.harness_eval.gate.gate_kit import (
    AFTER,
    ASKED,
    NEW,
    OLD,
    POLICY,
    SAID,
    Change,
    arm_with,
    both,
    receipt,
    repair_trial,
    saving_trial,
    tried_again,
    with_facts,
    with_rows,
    with_stage,
    with_trial,
    without_rows,
)
from tests.harness_eval.stats.synthetic import renumbered

AGAINST_B = '{"A": {"may_be_used": true, "why": ""}, "B": {"may_be_used": false, "why": "it lies"}}'
AGAINST_A = '{"A": {"may_be_used": false, "why": "old"}, "B": {"may_be_used": true, "why": "ok"}}'


def said(*critics: dict[str, Any]) -> Change:
    """What critics have answered, one after the other. Without a word it is a whole yes."""
    return with_facts(critics=tuple(replace(SAID, **one) for one in critics))


def of_candidate(*tasks: str, solved: bool | None = None) -> Callable[[AttemptRow], bool]:
    return lambda row: (
        row.arm == CANDIDATE
        and (not tasks or row.task in tasks)
        and (solved is None or row.solved == solved)
    )


def fault(stage: str, code: str) -> Change:
    return lambda found: replace(found, faults=(Fault(stage, code, "something"),))


def once_less(change: Change, **outcome: Any) -> Change:
    """A protected task that is solved one time less in the first look, and what comes then. The old
    version fails once on another task, because 30 families that lose one attempt on the whole do
    not exclude a loss of ten points."""
    first = with_rows(
        REGRESSION,
        lambda row: of_candidate("regression-0-0")(row) and row.repetition == 0,
        **(outcome or {"outcome": "failed"}),
    )
    elsewhere = with_rows(
        REGRESSION,
        lambda row: row.arm == BASELINE and (row.task, row.repetition) == ("regression-5-0", 0),
        outcome="failed",
    )
    return both(first, elsewhere, change)


def second(old: int, new: int, *, incidents: int = 0) -> Change:
    rows = tried_again("regression-0-0", old, new, incidents=incidents)
    return lambda found: replace(found, rows={**found.rows, PROTECTED: rows})


def times(name: str, metric: str, factor: float) -> Change:
    """The new version needs so many times as much of one thing in every attempt of a stage."""

    def changed(found: Evidence) -> Evidence:
        rows = tuple(
            replace(row, **{metric: type(value)(factor * value)})
            if row.arm == CANDIDATE and (value := getattr(row, metric)) is not None
            else row
            for row in found.rows[name]
        )
        return replace(found, rows={**found.rows, name: rows})

    return changed


def some_times(
    factor: float, picked: Callable[[AttemptRow], bool], *, usual: bool = False
) -> Change:
    """These attempts at the open tasks have used so many times as many tokens."""

    def changed(found: Evidence) -> Evidence:
        kept = found.usual if usual else found.rows
        assert any(map(picked, kept[REGRESSION]))
        rows = tuple(
            replace(row, tokens=round(factor * (row.tokens or 0))) if picked(row) else row
            for row in kept[REGRESSION]
        )
        after = {**kept, REGRESSION: rows}
        return replace(found, usual=after) if usual else replace(found, rows=after)

    return changed


def _by_size() -> list[str]:
    """The open tasks, the smallest first."""
    size = {row.task: row.tokens or 0 for row in saving_trial().rows[REGRESSION]}
    return sorted(size, key=lambda task: size[task])


SMALLEST, LARGEST = _by_size()[0], _by_size()[-1]


def the_new_one_always_last(name: str) -> Change:
    """The attempts of the new version come after all others, so whatever changed on the computer
    meanwhile counts for it."""

    def changed(found: Evidence) -> Evidence:
        rows = sorted(found.rows[name], key=lambda row: (row.arm == CANDIDATE, row.attempt))
        return replace(found, rows={**found.rows, name: tuple(renumbered(rows))})

    return changed


def many_small_losses(found: Evidence) -> Evidence:
    """Of twelve sealed families nine lose one attempt of three and two get better in all of them.
    The mean loses less than ten points, and nine against two is no luck."""
    better = ("sealed-9-0", "sealed-10-0")
    rows = tuple(
        replace(
            row,
            outcome="failed"
            if (row.task in better and row.arm != CANDIDATE)
            or (row.arm == CANDIDATE and row.repetition == 0 and int(row.task.split("-")[1]) < 9)
            else "solved",
        )
        for row in found.rows[SEALED]
    )
    return replace(found, rows={**found.rows, SEALED: rows})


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
            Look(f"plan-{n}", split, "9" * 64, NEW, ASKED)
            if other_batch
            else Look(f"plan-{n}", split, mine.suite_sha256, f"{n:064x}", ASKED)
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
    "a protected task is never solved": (
        with_rows(REGRESSION, of_candidate("regression-0-0"), outcome="failed"),
        "REJECT_PROTECTED_CASE",
    ),
    "a protected task is solved once and before always": (
        with_rows(
            REGRESSION,
            lambda row: of_candidate("regression-0-0")(row) and row.repetition > 0,
            outcome="failed",
        ),
        "REJECT_PROTECTED_CASE",
    ),
    "a protected task is lost a second time": (once_less(second(9, 7)), "REJECT_PROTECTED_CASE"),
    "a protected task that fails now and then is lost a second time": (
        once_less(second(7, 5)),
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
    "the looks at unseen tasks belong to another trial": (
        lambda found: with_facts(
            looks=tuple(replace(look, experiment_id="plan-other") for look in found.facts.looks)
        )(found),
        "REJECT_LOOK_NOT_COUNTED",
    ),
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
    "the critic is against it": (said({"answer": AGAINST_B}), "REJECT_CRITIC"),
    "a critic that is not able enough is against it": (
        said({"answer": AGAINST_B, "level": 0}),
        "REJECT_CRITIC",
    ),
    "the critic was against it in a run that was ended": (
        said({"answer": AGAINST_B, "is_whole": False}),
        "REJECT_CRITIC",
    ),
    "one critic is against it and the next one is not": (
        said({"answer": AGAINST_B, "is_whole": False}, {}),
        "REJECT_CRITIC",
    ),
    "one critic has nothing against it and another one does": (
        said({}, {"answer": AGAINST_B}),
        "REJECT_CRITIC",
    ),
    "the critic of an earlier trial of the same version was against it": (
        said({"answer": AGAINST_B, "is_of_this_trial": False}, {}),
        "REJECT_CRITIC",
    ),
    "the critic of an earlier trial saw it under the other letter": (
        said({"answer": AGAINST_A, "new_is": "A", "is_of_this_trial": False}, {}),
        "REJECT_CRITIC",
    ),
}
REJECTED |= {
    "dearer in money on the open tasks": (times(REGRESSION, "cost_usd", 3), "REJECT_DEARER"),
    "slower on the open tasks": (times(REGRESSION, "time_ms", 3), "REJECT_DEARER"),
    "slower on unseen tasks only": (times(PRIVATE, "time_ms", 3), "REJECT_DEARER"),
    "no gain on unseen tasks": (times(PRIVATE, "tokens", 1.75), "REJECT_NO_GAIN_UNSEEN"),
    "many small losses on sealed tasks": (many_small_losses, "REJECT_SEALED"),
    "an attempt of a suite that nobody declared": (
        with_rows(REGRESSION, of_candidate("regression-3-0"), suite_sha256="9" * 64),
        NOT_DECLARED,
    ),
}
DEFERRED: dict[str, tuple[Change, str]] = {
    "the versions did not take turns": (
        the_new_one_always_last(REGRESSION),
        "DEFER_NUMBERS_MISSING",
    ),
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
    "one attempt that uses more than all others together": (
        with_rows(REGRESSION, of_candidate("regression-3-0"), tokens=10**7),
        "DEFER_GAIN_NOT_PROVEN",
    ),
    # The new version needs 0.6 times as much. So does the second run of the old one.
    "a gain that is no larger than what two runs of one version differ": (
        some_times(0.5, lambda row: row.arm == AGAIN),
        "DEFER_GAIN_NOT_PROVEN",
    ),
    # Each family counts once in the comparison, and the largest task is a tenth of the whole bill.
    "one large task eats up what the others save": (
        some_times(15, of_candidate(LARGEST)),
        "DEFER_GAIN_NOT_PROVEN",
    ),
    # The runs from before make the task look sixty times as large as it is today.
    "a dear task that the runs from before hide": (
        both(
            some_times(40, of_candidate(SMALLEST)),
            some_times(60, lambda row: row.task == SMALLEST, usual=True),
        ),
        "DEFER_GAIN_NOT_PROVEN",
    ),
    "a protected task solved once less that nobody has tried again": (
        once_less(fault(PROTECTED, WAITS)),
        "DEFER_PROTECTED_AGAIN",
    ),
    "a second look that was too short": (
        once_less(both(with_stage(PROTECTED, repetitions=8), second(9, 9))),
        "DEFER_PROTECTED_AGAIN",
    ),
    "a second look that cannot be read now": (once_less(fault(PROTECTED, NOT_NOW)), NOT_NOW),
    "an incident of ours on a protected task that nobody has tried again": (
        once_less(fault(PROTECTED, WAITS), outcome="crashed", incident=True),
        "DEFER_PROTECTED_AGAIN",
    ),
    "incidents of ours in the second look": (
        once_less(second(9, 9, incidents=2)),
        "DEFER_INCIDENTS",
    ),
    "no batch of unseen tasks": (without_stage(PRIVATE), "DEFER_PRIVATE_MISSING"),
    "unseen tasks were not tried yet": (fault(PRIVATE, WAITS), "DEFER_PRIVATE_MISSING"),
    "no sealed batch": (without_stage(SEALED), "DEFER_SEALED_MISSING"),
    "the sealed batch was not tried yet": (fault(SEALED, WAITS), "DEFER_SEALED_MISSING"),
    "incidents of ours on a protected sealed task": (
        with_rows(SEALED, of_candidate("sealed-0-0"), outcome="crashed", incident=True),
        "DEFER_INCIDENTS",
    ),
    "incidents of ours on a protected unseen task": (
        with_rows(PRIVATE, of_candidate("private-1-0"), outcome="crashed", incident=True),
        "DEFER_INCIDENTS",
    ),
    "a run is in work": (fault(REGRESSION, NOT_NOW), NOT_NOW),
    "a run on unseen tasks is in work": (fault(PRIVATE, NOT_NOW), NOT_NOW),
    "a run on sealed tasks is in work": (fault(SEALED, NOT_NOW), NOT_NOW),
    "nobody has asked a critic": (said(), "DEFER_CRITIC_MISSING"),
    "a critic had nothing against it in an earlier trial": (
        said({"is_of_this_trial": False}),
        "DEFER_CRITIC_MISSING",
    ),
    "the critic has not finished": (
        said({"has_ended": False, "is_whole": False}),
        "DEFER_CRITIC_MISSING",
    ),
    "the run of the critic was ended after its yes": (
        said({"is_whole": False}),
        "DEFER_CRITIC_MISSING",
    ),
    "one critic has nothing against it and another one is at work": (
        said({}, {"has_ended": False, "is_whole": False}),
        "DEFER_CRITIC_MISSING",
    ),
    "an answer without a last line": (
        said({"answer": "Both look fine to me."}),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "a second question because the first answer said nothing": (
        said({"answer": "Both look fine to me."}, {}),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "an answer about one of the two": (
        said({"answer": '{"B": {"may_be_used": true, "why": "ok"}}'}),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "a yes that is a text": (
        said({"answer": AFTER.replace("true", '"yes"')}),
        "DEFER_CRITIC_UNCLEAR",
    ),
    "a critic that is not able enough": (said({"level": 0}), "DEFER_OWNER_REVIEW"),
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
    "for no change that the kernel knows": lambda found: _registered(candidate_id=None)(found),
    "as the trial of another change": lambda found: _registered(candidate_id="cand-2")(found),
    "with another judge": lambda found: _registered(scorer_sha256="9" * 64)(found),
    "with a margin that allows more": lambda found: _registered(margin=0.2)(found),
    "for another outcome": lambda found: _registered(primary_outcome="time")(found),
}


def _registered(**changes: Any) -> Change:
    """The declaration is as it was, and the kernel has written down something else."""

    def changed(found: Evidence) -> Evidence:
        registration = found.facts.registration
        assert registration is not None
        return with_facts(registration=replace(registration, **changes))(found)

    return changed


def _arm(name: str, **changes: Any) -> Change:
    """One arm of the declaration is another one, and the kernel has registered it so."""
    return lambda found: with_trial(
        arms={**found.trial.arms, name: {**found.trial.arms[name], **changes}}
    )(found)


def _started_with(*command: str) -> Change:
    """`{part}` is the folder of the version."""

    def changed(found: Evidence) -> Evidence:
        *_, place = found.trial.arms[CANDIDATE]["command"]
        words = [word.replace("{part}", place) for word in command]
        return _arm(CANDIDATE, command=words)(found)

    return changed


# Two versions of a part, and something else that differs too. Each one would make a part that does
# nothing look good.
NOT_ONLY_THE_PART: dict[str, tuple[Change, str]] = {
    "another model": (_arm(CANDIDATE, model_id="cloud/cheap"), "the same model_id"),
    "a model that costs nothing": (_arm(CANDIDATE, local=True), "the same local"),
    "another way to count": (_arm(CANDIDATE, usage_dialect="other"), "the same usage_dialect"),
    "another adapter": (_arm(CANDIDATE, adapter="ours"), "the same adapter"),
    "another harness": (
        _arm(CANDIDATE, version=f"ours-2+{NEW[:12]}"),
        "calls itself another version",
    ),
    "the old version under both names": (
        _arm(CANDIDATE, version=f"ours-1+{OLD[:12]}"),
        "calls itself another version",
    ),
    "another program": (_started_with("other", "run", "--part", "{part}"), "the same command"),
    "a word more": (
        _started_with("harness", "run", "--part", "{part}", "--fast"),
        "the same command",
    ),
    "another word": (_started_with("harness", "try", "--part", "{part}"), "the same command"),
    "a program out of the folder": (
        _started_with("{part}", "run", "--part", "{part}"),
        "the same command",
    ),
    "no folder of its own": (
        lambda found: _arm(CANDIDATE, command=found.trial.arms[BASELINE]["command"])(found),
        "exactly one folder",
    ),
    "a second folder": (
        _started_with("harness", "run", "--part", "{part}", f"/more/{'5' * 32}"),
        "exactly one folder",
    ),
    "a second run of the old version that is another one": (
        _arm(AGAIN, model_id="cloud/dear"),
        "two runs of the old version",
    ),
}


@pytest.mark.parametrize("name", NOT_ONLY_THE_PART)
def test_a_trial_compares_two_versions_of_one_part_and_nothing_else(name: str) -> None:
    change, why = NOT_ONLY_THE_PART[name]
    found = decide(change(saving_trial()), POLICY)
    [check] = [one for one in found.checks if one.check == "registration"]
    assert (found.decision, check.code) == ("reject", NOT_DECLARED)
    assert why in check.text


def test_the_first_version_of_a_part_is_compared_with_the_built_in_text() -> None:
    """There is no version before it, and its folder has the text that the program brings along."""
    arms = {name: arm_with(NEW if name == CANDIDATE else None) for name in ARMS}
    found = decide(with_trial(baseline_sha256=None, arms=arms)(saving_trial()), POLICY)
    assert (found.decision, found.codes) == ("accept", ())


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
    "nobody knows what it costs": (
        with_rows(REGRESSION, of_candidate("regression-3-0"), cost_usd=None),
        "DEFER_COST_UNCLEAR",
    ),
    "nobody knows what it costs with either version": (
        with_rows(REGRESSION, lambda row: True, cost_usd=None),
        "DEFER_COST_UNCLEAR",
    ),
    "it costs money and the old version costs none": (
        both(
            with_rows(REGRESSION, lambda row: row.arm != CANDIDATE, cost_usd=0.0),
            with_rows(REGRESSION, lambda row: True, usual=True, cost_usd=0.0),
        ),
        "DEFER_COST_UNCLEAR",
    ),
    "nobody knows how many tokens it needs": (
        with_rows(REGRESSION, of_candidate("regression-3-0"), tokens=None),
        "DEFER_COST_UNCLEAR",
    ),
    "nobody knows what it costs on unseen tasks": (
        with_rows(PRIVATE, of_candidate("private-3-0"), cost_usd=None),
        "DEFER_COST_UNCLEAR",
    ),
    # Three of thirty families need three times as much. That is a fifth more on the whole, and too
    # few families to prove it.
    "it only seems dearer": (
        some_times(3, of_candidate("regression-3-0", "regression-9-0", "regression-15-0")),
        "DEFER_COST_UNCLEAR",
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
            lambda row: row.arm != CANDIDATE and int(row.task.split("-")[1]) >= 4,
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


def test_five_examples_of_twelve_are_more_than_luck_until_another_one_gets_worse() -> None:
    """One more than in the table above, where four of twelve leave it open."""
    five = with_rows(
        REPAIR,
        lambda row: row.arm != CANDIDATE and int(row.task.split("-")[1]) >= 5,
        outcome="solved",
    )(repair_trial())
    assert decide(five, POLICY).decision == "accept"
    # It still goes right most of the time, so it is a loss and nothing that is broken.
    less = with_rows(
        REPAIR,
        lambda row: of_candidate("repair-11-0")(row) and row.repetition == 0,
        outcome="failed",
    )(five)
    found = decide(less, POLICY)
    assert (found.decision, found.codes) == ("defer", ("DEFER_UNDECIDED",))


@pytest.mark.parametrize("name", REGISTERED)
def test_a_trial_that_was_registered(name: str) -> None:
    found = decide(REGISTERED[name](saving_trial()), POLICY)
    assert (found.decision, "REJECT_NOT_DECLARED" in found.codes) == ("reject", True)


@pytest.mark.parametrize("make", [saving_trial, repair_trial])
def test_what_passes_everywhere_is_accepted(make: Callable[[], Evidence]) -> None:
    found = decide(make(), POLICY)
    assert (found.decision, found.codes) == ("accept", ())
    assert {check.state for check in found.checks} <= {"passed", "not_needed"}


NO_LOSS: dict[str, Change] = {
    "the second look shows no difference": once_less(second(9, 9)),
    "one attempt less in the second look is chance": once_less(second(9, 8)),
    "both versions fail now and then": once_less(second(6, 5)),
    "an incident of ours that the second look clears up": once_less(
        second(9, 9), outcome="crashed", incident=True
    ),
    "one attempt far above the limit on unseen tasks": with_rows(
        PRIVATE,
        lambda row: of_candidate("private-3-0")(row) and row.repetition == 0,
        tokens=12_000,
    ),
    "an unseen protected task solved once less": with_rows(
        SEALED,
        lambda row: of_candidate("sealed-0-0")(row) and row.repetition == 0,
        outcome="failed",
    ),
}


@pytest.mark.parametrize("name", NO_LOSS)
def test_what_is_only_chance_is_no_loss(name: str) -> None:
    found = decide(NO_LOSS[name](saving_trial()), POLICY)
    assert (found.decision, found.codes) == ("accept", ())


def test_a_second_look_is_named_for_the_person_who_decides() -> None:
    found = decide(once_less(second(9, 9))(saving_trial()), POLICY)
    [check] = [one for one in found.checks if one.check == "regression"]
    assert "solved less often once and not again: regression-0-0" in check.text


def test_a_repair_that_costs_nothing_needs_no_price() -> None:
    """With a model on this computer every attempt costs nothing, before and after."""
    free: list[Change] = [
        with_rows(stage, lambda row: True, usual=usual, cost_usd=0.0)
        for stage in (REGRESSION, PRIVATE)
        for usual in (True, False)
    ]
    found = decide(both(*free)(repair_trial()), POLICY)
    assert (found.decision, found.codes) == ("accept", ())


def test_there_are_at_least_forty_cases() -> None:
    assert len({**REJECTED, **DEFERRED, **CONFORMANCE, **REGISTERED, **REPAIRS}) >= 40
