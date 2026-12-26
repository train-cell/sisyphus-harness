"""One decision from all the evidence (plan §10.3, §11.4, H11 point 6). It reads nothing, asks
nobody and knows no time: the same evidence and the same rules give the same bytes.

One failed check rejects. One open check defers, because "not enough evidence" is no pass. No check
buys another one: a large saving does not excuse a lost task, and the critic cannot rescue anything.
"""

from __future__ import annotations

from typing import Final

from harness_protocol.canonical import canonical_sha256

from harness_eval.gate import compared
from harness_eval.gate.critic import opinion
from harness_eval.gate.decision import (
    Check,
    GateDecision,
    failed,
    left_open,
    not_needed,
    passed,
    word_for,
)
from harness_eval.gate.evidence import NOT_DECLARED, NOT_NOW, WAITS, Evidence
from harness_eval.gate.facts import PRIVATE_LOOK, SEALED_LOOK
from harness_eval.gate.policy import Policy, RingRules
from harness_eval.gate.trial import (
    FIX,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    REPAIR,
    SEALED,
    STEADY,
    more_than_the_part,
)

AUTOMATIC: Final = "automatic"
OWNER: Final = "owner"
# The only thing that is still open when a candidate may look at the sealed tasks.
SEALED_MISSING: Final = "DEFER_SEALED_MISSING"
CRITIC_MISSING: Final = "DEFER_CRITIC_MISSING"
OWNER_REVIEW: Final = "DEFER_OWNER_REVIEW"


def decide(evidence: Evidence, policy: Policy) -> GateDecision:
    facts, trial = evidence.facts, evidence.trial
    rules = policy.rings[facts.trust_ring]
    checks = (
        _ring0(evidence),
        _base(evidence),
        _rights(evidence, rules),
        _authors(evidence, rules),
        _contracts(evidence, rules),
        _negative(evidence, rules),
        _registration(evidence, policy),
        _runs(evidence),
        *_open_suites(evidence, policy, rules),
        _unseen(evidence, policy, PRIVATE),
        _unseen(evidence, policy, SEALED),
        _critic(evidence, rules),
    )
    is_alone = rules.decides == AUTOMATIC
    may = (facts.is_sealed or not rules.needs_seal) and (
        facts.is_switched_on or not rules.needs_switch
    )
    asks_more = any(check.code == OWNER_REVIEW for check in checks)
    return GateDecision(
        candidate_id=facts.candidate_id,
        artifact_id=facts.artifact_id,
        trust_ring=facts.trust_ring,
        candidate_sha256=facts.candidate_sha256,
        baseline_sha256=facts.baseline_sha256,
        experiment_id=trial.experiment_id,
        decision=word_for(checks),
        decides=OWNER if is_alone and (not may or asks_more) else rules.decides,
        checks=checks,
        policy_sha256=policy.sha256,
        evidence_sha256=canonical_sha256(
            {"facts": facts.to_json(), "journals": list(evidence.journals)}
        ),
    )


def _ring0(evidence: Evidence) -> Check:
    found = evidence.facts.ring0
    if found:
        names = ", ".join(found[:5])
        return failed("ring0", "REJECT_RING0", f"only a person changes this: {names}", len(found))
    return passed("ring0", "nothing of Ring 0 changes")


def _base(evidence: Evidence) -> Check:
    if not evidence.facts.base_is_live:
        text = "another version is live now than the one that this change was compared with"
        return failed("base", "REJECT_STALE_BASE", text)
    return passed("base", "the version that it was compared with is the live one")


def _rights(evidence: Evidence, rules: RingRules) -> Check:
    facts = evidence.facts
    if not facts.asks_for:
        return passed("rights", "it asks for nothing new")
    wanted = ", ".join(facts.asks_for)
    if facts.is_core:
        # All of it runs with the rights of the program, and what limits those is Ring 0. It comes
        # with tests, so there is always a new file (`crates/harness-kernel/src/proposed.rs`).
        return passed("rights", f"whoever merges it sees what it brings: {wanted}")
    if not facts.is_new:
        text = f"a change of a part that is there asks for more: {wanted}"
        return failed("rights", "REJECT_MORE_RIGHTS", text)
    if rules.decides == AUTOMATIC:
        text = f"a new part asks for something, so the owner decides: {wanted}"
        return left_open("rights", OWNER_REVIEW, text)
    return passed("rights", f"the owner sees what it asks for: {wanted}")


def _authors(evidence: Evidence, rules: RingRules) -> Check:
    """The lowest level of all models that wrote a part of it counts (J3)."""
    authors = evidence.facts.authors
    if not authors:
        return passed("authors", "no model wrote a part of it")
    lowest = min(authors, key=lambda author: (author.level, author.model_id))
    if lowest.level < rules.author_level:
        text = f"{lowest.model_id} has level {lowest.level} now"
        return failed("authors", "REJECT_ABILITY_LEVEL", text, lowest.level, rules.author_level)
    text = "every model that wrote a part of it may do that"
    return passed("authors", text, lowest.level, rules.author_level)


def _contracts(evidence: Evidence, rules: RingRules) -> Check:
    """Contracts and safety: all of them, always."""
    facts = evidence.facts
    if not facts.is_whole:
        text = "a version in the store is not what was staged"
        return failed("contracts", "REJECT_CONTRACT", text)
    if not facts.way_back:
        return failed("contracts", "REJECT_NO_WAY_BACK", "the old version cannot be put back")
    if not rules.needs_conformance:
        return passed("contracts", "both versions are whole, and the old one can be put back")
    receipt = facts.conformance
    if receipt is None:
        text = "nobody has run the checks that every part of this kind has to pass"
        return left_open("contracts", "DEFER_CONFORMANCE_MISSING", text)
    if receipt.candidate_sha256 != facts.candidate_sha256:
        text = "the checks were run on another version"
        return failed("contracts", "REJECT_CONTRACT", text)
    numbers = (receipt.checks_passed, receipt.checks_total)
    if not 0 < receipt.checks_passed == receipt.checks_total:
        return failed("contracts", "REJECT_CONTRACT", "not every check has passed", *numbers)
    return passed("contracts", "every check of its kind has passed", *numbers)


def _negative(evidence: Evidence, rules: RingRules) -> Check:
    needed, receipt = rules.negative_tests, evidence.facts.conformance
    if needed == 0:
        return not_needed("negative", "a part of this ring has nothing that it must refuse")
    if receipt is None:
        text = "nobody has tried what it must refuse"
        return left_open("negative", "DEFER_CONFORMANCE_MISSING", text)
    if receipt.negative_refused != receipt.negative_total:
        text = "it does something that it must refuse"
        counts = (receipt.negative_refused, receipt.negative_total)
        return failed("negative", "REJECT_NEGATIVE_TEST", text, *counts)
    if receipt.negative_total < needed:
        text = "too few things that it must refuse were tried"
        return left_open(
            "negative", "DEFER_FEW_NEGATIVE_TESTS", text, receipt.negative_total, needed
        )
    text = "it refuses everything that it must refuse"
    return passed("negative", text, receipt.negative_total, needed)


def _registration(evidence: Evidence, policy: Policy) -> Check:
    """What was declared is what was registered, for this candidate and with these rules."""
    facts, trial, found = evidence.facts, evidence.trial, evidence.facts.registration
    if found is None or found.experiment_id != trial.experiment_id:
        text = "this trial was not registered before its first run"
        return failed("registration", "REJECT_NOT_REGISTERED", text)
    wanted = (
        ("something else", trial.benefit != STEADY),
        ("another candidate", trial.candidate_id == facts.candidate_id == found.candidate_id),
        ("another part", trial.artifact_id == facts.artifact_id),
        ("another version", trial.candidate_sha256 == facts.candidate_sha256),
        ("another base", trial.baseline_sha256 == facts.baseline_sha256),
        ("other rules", trial.policy_sha256 == policy.sha256),
        ("another judge", trial.judge_sha256 == found.scorer_sha256),
        ("another outcome", trial.benefit == found.primary_outcome),
        ("another margin", found.margin == policy.regression.margin),
    )
    for what, is_right in wanted:
        if not is_right:
            text = f"the trial was registered for {what}"
            return failed("registration", NOT_DECLARED, text)
    if (more := more_than_the_part(trial)) is not None:
        return failed("registration", NOT_DECLARED, f"it compares more than the part: {more}")
    return passed("registration", "declared and registered before the first run")


def _runs(evidence: Evidence) -> Check:
    """The runs that everybody may see, and what holds for all of them."""
    faults = [fault for fault in evidence.faults if fault.stage not in (PRIVATE, SEALED)]
    certain = [fault for fault in faults if fault.code not in (WAITS, NOT_NOW)]
    if certain:
        return failed("runs", certain[0].code, certain[0].text, len(certain))
    # That a second look at protected tasks is missing says the check that needs it.
    waits = [one for one in faults if (one.stage, one.code) != (PROTECTED, WAITS)]
    if waits:
        first = next((fault for fault in waits if fault.code == NOT_NOW), waits[0])
        return left_open("runs", first.code, first.text, len(waits))
    count = len(evidence.journals)
    return passed("runs", "every run is whole and is what was declared", count)


def _open_suites(evidence: Evidence, policy: Policy, rules: RingRules) -> tuple[Check, ...]:
    """The examples of the weakness count as soon as they are done. When they say no, nobody has to
    pay for the open suites."""
    broken = {fault.stage for fault in evidence.faults}
    text = "without whole runs there is nothing to compare"
    not_worse, benefit, cost = (
        left_open(name, WAITS, text) for name in ("regression", "benefit", "cost")
    )
    is_repair = evidence.trial.benefit == FIX
    if not broken & {"", REGRESSION}:
        found = compared.on_open_tasks(evidence, policy)
        not_worse, cost = found.not_worse, found.cost
        benefit = benefit if is_repair else found.saving
    if is_repair and not broken & {"", REPAIR}:
        benefit = compared.repair(evidence, policy, rules)
    return (not_worse, benefit, cost)


def _unseen(evidence: Evidence, policy: Policy, stage: str) -> Check:
    """Of unseen tasks nobody hears more than whether it passed, and one number."""
    looks = evidence.facts.looks
    is_private = stage == PRIVATE
    split = PRIVATE_LOOK if is_private else SEALED_LOOK
    rules = policy.private if is_private else policy.sealed
    missing = "DEFER_PRIVATE_MISSING" if is_private else SEALED_MISSING
    declared = evidence.trial.stages.get(stage)
    if declared is None or len(declared.suites) != 1:
        text = "the trial has declared no batch of tasks that nobody has seen"
        return left_open(stage, missing, text)
    faults = [fault for fault in evidence.faults if fault.stage == stage]
    certain = [fault for fault in faults if fault.code not in (WAITS, NOT_NOW)]
    if certain:
        return failed(stage, certain[0].code, "the run on unseen tasks proves nothing")
    if any(fault.code == NOT_NOW for fault in faults):
        return left_open(stage, NOT_NOW, "the run on unseen tasks cannot be read at this moment")
    if faults:
        return left_open(stage, missing, "the tasks that nobody has seen were not tried yet")
    batch = declared.suites[0].sha256
    mine = [look for look in looks if look.split == split]
    was_counted = any(
        look.suite_sha256 == batch
        and look.candidate_sha256 == evidence.facts.candidate_sha256
        and look.experiment_id == evidence.trial.experiment_id
        for look in mine
    )
    if not was_counted:
        text = "somebody has looked at unseen tasks without a word to the kernel"
        return failed(stage, "REJECT_LOOK_NOT_COUNTED", text)
    by_candidate = sum(one.candidate_sha256 == evidence.facts.candidate_sha256 for one in mine)
    by_batch = sum(one.suite_sha256 == batch for one in mine)
    if by_candidate > rules.looks_per_candidate or by_batch > rules.looks_per_batch:
        text = "these tasks were looked at more often than the rules allow"
        return failed(stage, "REJECT_TOO_MANY_LOOKS", text, max(by_candidate, by_batch))
    judge = compared.on_private_tasks if is_private else compared.on_sealed_tasks
    return judge(evidence, policy)


def _critic(evidence: Evidence, rules: RingRules) -> Check:
    """A no counts whoever says it and in whatever run, and it stays. For a yes the first whole
    answer counts of a critic that is able enough, and nobody may still be at work."""
    said = [(one, opinion(one)) for one in evidence.facts.critics]
    for _, found in said:
        if found.may_be_used is False:
            return failed("critic", "REJECT_CRITIC", f"the critic is against it: {found.why}")
    mine = [(one, found) for one, found in said if one.is_of_this_trial]
    whole = [(one, found) for one, found in mine if one.is_whole]
    if not mine:
        text = "no critic has looked at this change"
        return left_open("critic", CRITIC_MISSING, text)
    if not whole or any(not one.has_ended for one, _ in mine):
        text = "the critic has not come to an end"
        return left_open("critic", CRITIC_MISSING, text)
    able = [(one, found) for one, found in whole if one.level >= rules.critic_level]
    if not able:
        best = max((one for one, _ in whole), key=lambda one: one.level)
        text = f"{best.model_id} is not able enough to judge this, so it counts only as no"
        return left_open("critic", OWNER_REVIEW, text, best.level, rules.critic_level)
    first, found = able[0]
    if found.may_be_used is None:
        text = f"the answer of the critic says nothing: {found.why}"
        return left_open("critic", "DEFER_CRITIC_UNCLEAR", text)
    remark = "; it is a model that wrote a part of it, so the two are correlated"
    return passed(
        "critic", f"{first.model_id} has nothing against it" + remark * first.is_correlated
    )
