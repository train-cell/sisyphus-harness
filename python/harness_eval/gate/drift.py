"""Whether all live parts together are as good as the last good state (plan §10.4 "Drift check").

Each change was compared with the version before it, and a small loss can hide in the noise there.
Many of them together cannot hide here: this comparison has the margin of a release and all suites.
It is made once for the same two states. Whoever could make it again until it says yes would get a
yes by luck.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

from harness_protocol.canonical import canonical_sha256

from harness_eval.gate.compared import DEARER, LOST, Needed, comparison, dearer, within
from harness_eval.gate.decision import Check, failed, rounded
from harness_eval.gate.errors import GateError
from harness_eval.gate.evidence import NO_WALL, NOT_NOW, SCORER, WAITS, Runs
from harness_eval.gate.facts import States
from harness_eval.gate.paired import chance_of_loss, shares_of
from harness_eval.gate.policy import Policy
from harness_eval.gate.trial import EVERY_PART, REGRESSION, STEADY, more_than_the_part
from harness_eval.stats import Claim

# These runs say nothing about the two states, and nobody could choose that: other ones are made.
AGAIN: Final = "ERR_DRIFT_RUNS"
_OF_THE_WORLD: Final = frozenset({WAITS, SCORER, NO_WALL})
FINE, WORSE, UNDECIDED = "fine", "worse", "undecided"
_WORD: Final = {"passed": FINE, "failed": WORSE, "open": UNDECIDED}


@dataclass(frozen=True, slots=True)
class Settled:
    verdict: str
    code: str
    text: str
    # The difference in success, now less then. Below zero is worse.
    value: float | None

    def to_json(self) -> dict[str, Any]:
        return {
            "verdict": self.verdict,
            "code": self.code,
            "text": self.text,
            "value": self.value,
        }


def settle(states: States, runs: Runs, policy: Policy) -> Settled:
    _check_declaration(states, runs, policy)
    for fault in runs.faults:
        if fault.code in _OF_THE_WORLD:
            raise GateError(AGAIN, fault.text)
    if unread := [fault for fault in runs.faults if fault.code == NOT_NOW]:
        # The same runs can be read later, so nothing is said about them for good.
        raise GateError(NOT_NOW, unread[0].text)
    if runs.faults:
        fault = runs.faults[0]
        return Settled(UNDECIDED, fault.code, fault.text, None)
    found = comparison(runs, policy, REGRESSION)
    if isinstance(found, Check):
        return Settled(UNDECIDED, found.code, found.text, None)
    rules = policy.drift
    needed = Needed(rules.pairs, Claim.RELEASE.families_at_least(), policy.regression.repetitions)
    lost = _lost(runs, policy)
    said = within(found, needed, rules.margin) if lost is None else lost
    if said.state != "failed":
        cost = dearer(runs, REGRESSION, found, policy.regression.most_growth)
        said = cost if cost.code == DEARER else said
    points = None if found.success is None else rounded(found.success.estimate)
    return Settled(_WORD[said.state], said.code, said.text, points)


def _lost(runs: Runs, policy: Policy) -> Check | None:
    """A protected task that was solved and is not any more. One time less can be luck, and taking
    everything back for that would undo good changes. So luck alone has to be excluded, for all
    protected tasks together."""
    stage = runs.trial.stages[REGRESSION]
    often = stage.repetitions
    protected = [
        one for one in shares_of(stage, runs.rows[REGRESSION], at_best=True) if one.protected
    ]
    for one in protected:
        solved = round(one.candidate * often)
        before = round((one.baseline + one.again) * often)
        chance = chance_of_loss(solved, often, before, 2 * often)
        if chance * len(protected) <= policy.rollback.level:
            text = f"a protected task is solved less often than in the last good state: {one.task}"
            return failed("regression", LOST, text, one.gain)
    return None


def _check_declaration(states: States, runs: Runs, policy: Policy) -> None:
    """These very states, declared and registered before the first run, with these rules."""
    trial, found = runs.trial, states.registration
    if found is None or found.experiment_id != trial.experiment_id:
        raise GateError(AGAIN, "this comparison was not registered before its first run")
    wanted = (
        ("something else", trial.benefit == STEADY and trial.artifact_id == EVERY_PART),
        ("another good state", trial.candidate_id == states.state_id),
        ("another good state", trial.baseline_sha256 == canonical_sha256(dict(states.good))),
        ("another live state", trial.candidate_sha256 == canonical_sha256(dict(states.live))),
        ("other rules", trial.policy_sha256 == policy.sha256),
        ("another judge", trial.judge_sha256 == found.scorer_sha256),
        ("another outcome", trial.benefit == found.primary_outcome),
        ("another margin", found.margin == policy.drift.margin),
    )
    for what, is_right in wanted:
        if not is_right:
            raise GateError(AGAIN, f"the comparison was registered for {what}")
    if (more := more_than_the_part(trial)) is not None:
        raise GateError(AGAIN, f"it compares more than the parts: {more}")
