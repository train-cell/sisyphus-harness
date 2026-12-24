"""The gate and the owner for a plugin (plan H3, §12): a grown plugin waits for the owner's yes, and
it is not in use before that. The gate's word is written by the ledger's own functions (exam-probe),
because a whole trial has about a thousand attempts; the kernel's answers are the real ones."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_evolve.grow.grow import Grown
from harness_protocol.client import KernelError
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    grow,
    two_gaps,
)
from tests.harness_evolve.grow.test_grow import staged
from tests.harness_evolve.observe.evolve_support import PROJECT
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import kernel_binary

__all__ = ["desk"]


def gate_decides(made: Desk, candidate: dict[str, object], word: str = "accept") -> None:
    """The gate has spoken about this version, and the owner decides. No kernel runs meanwhile."""
    check = {"check": "regression", "state": "passed", "code": "PASS", "text": "ok"}
    said = {
        "format": "gate_decision/1",
        "candidate_id": candidate["candidate_id"],
        "artifact_id": candidate["artifact_id"],
        "trust_ring": candidate["trust_ring"],
        "candidate_sha256": candidate["candidate_sha256"],
        "baseline_sha256": candidate["baseline_sha256"],
        "experiment_id": "plan-of-a-test",
        "decision": word,
        "decides": "owner",
        "checks": [check | {"value": 0.0, "needed": -0.05}],
        "policy_sha256": load_policy().sha256,
        "evidence_sha256": "ab" * 32,
    }
    probe = kernel_binary().with_name("exam-probe")
    ledger = made.home / "state" / "ledger.sqlite"
    with made.work.lab.stopped():
        done = subprocess.run(
            [str(probe), str(ledger), "decision"],
            input=json.dumps(said),
            capture_output=True,
            text=True,
            timeout=PATIENCE_S,
            check=False,
        )
    assert done.returncode == 0, done.stderr


def _made(tmp_path: Path, desk: Desk) -> Grown:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    outcome = grow(desk, a_writer(folder_at(tmp_path, "g")), gap_named(desk, CAPABILITY))
    assert isinstance(outcome, Grown), outcome
    return outcome


def _candidate(desk: Desk, outcome: Grown) -> dict[str, object]:
    found = next(one for one in staged(desk) if one["candidate_id"] == outcome.candidate_id)
    gate_decides(desk, found)
    return found


def _not_in_use(desk: Desk, artifact_id: str) -> None:
    live = desk.system.call("store.list_artifacts", {"limit": 50})["items"]
    assert {one["artifact_id"]: one["current_sha256"] for one in live}[artifact_id] is None


def test_the_owners_yes_to_a_toolpack_is_refused_until_it_has_a_conformance_receipt(
    desk: Desk, tmp_path: Path
) -> None:
    """The kernel's answers, quoted: the owner's yes (`promotion.approve`) and the shadow
    (`promotion.start_shadow`) both stop at ERR_CONTRACT_RULE for `/conformance_receipt_sha256`,
    because a ring 2b change needs a conformance receipt and no method records one for a part
    (the gate reports `conformance: null` until M5.1). The new plugin is not in use."""
    outcome = _made(tmp_path, desk)
    candidate = _candidate(desk, outcome)
    assert (
        desk.system.call("promotion.decision", {"candidate_id": outcome.candidate_id})["decision"]
        == "accept"
    )
    with pytest.raises(KernelError) as refused:
        desk.owner.call(
            "promotion.approve",
            {
                "candidate_id": outcome.candidate_id,
                "candidate_sha256": str(candidate["candidate_sha256"]),
            },
        )
    assert refused.value.code == "ERR_CONTRACT_RULE", refused.value
    assert (
        desk.system.call("promotion.rollout", {"candidate_id": outcome.candidate_id})["status"]
        == "evaluating"
    )
    with pytest.raises(KernelError) as shadow:
        desk.system.call(
            "promotion.start_shadow",
            {"candidate_id": outcome.candidate_id, "pilot_project_id": PROJECT},
        )
    assert shadow.value.code == "ERR_CONTRACT_RULE", shadow.value
    _not_in_use(desk, outcome.artifact_id)


def test_the_owner_can_reject_a_toolpack_and_it_never_goes_on(desk: Desk, tmp_path: Path) -> None:
    outcome = _made(tmp_path, desk)
    _candidate(desk, outcome)
    rejected = desk.system.call(
        "promotion.reject", {"candidate_id": outcome.candidate_id, "reason": "owner_rejected"}
    )
    assert rejected["status"] == "rejected", rejected
    with pytest.raises(KernelError) as moved:
        desk.system.call(
            "promotion.start_shadow",
            {"candidate_id": outcome.candidate_id, "pilot_project_id": PROJECT},
        )
    assert moved.value.code == "ERR_INVALID_TRANSITION", moved.value
    _not_in_use(desk, outcome.artifact_id)
