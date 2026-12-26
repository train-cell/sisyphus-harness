"""A worse change gets its no from the real kernel, arena and gate, and the no holds. This is a
trial with some hundred attempts, so it has a file of its own beside the other."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_evolve.prove import CommandCritic
from harness_protocol.client import KernelClient, KernelError
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import held_tokens
from tests.harness_evolve.prove.prove_support import Bench, attempts_in, bench, codes

__all__ = ["bench"]
# The rules ask for 125 pairs, so the three open tasks would have 42 turns each: 378 of the 501
# attempts. A task that the new version never solves is lost after three, by the same gate with all
# of its rules.
# `test_prover_whole.py` has a trial of the full size.
RULES = load_policy()
THREE_TURNS = replace(RULES, regression=replace(RULES.regression, pairs=9))


def test_a_cure_that_loses_a_protected_task_is_rejected_and_no_call_brings_it_into_use(
    bench: Bench, tmp_path: Path
) -> None:
    """Its examples go right, and it needs half of the tokens. One protected task that the old
    version always solves goes wrong with it."""
    bench.does(only_old=["frozen-0"], work=0.5)
    mark = tmp_path / "asked"
    critic = CommandCritic(["/usr/bin/touch", str(mark)])
    said = bench.prover(critic, THREE_TURNS).prove(bench.candidate_id)
    assert said["decision"]["decision"] == "reject"
    states = {one["check"]: one["state"] for one in said["decision"]["checks"]}
    assert (states["benefit"], states["regression"]) == ("passed", "failed")
    assert codes(said, "failed") == {"REJECT_PROTECTED_CASE"}
    kept = bench.candidate()
    assert (kept["candidate"]["status"], "frozen-0" in kept["reason"]) == ("rejected", True)
    # The no came before anything that costs more, and the rest of the money is given back.
    assert len(attempts_in(bench.trial_folder())) == 15 + 12 * 9 + 3 * 9
    made = {place.parent.name for place in bench.trial_folder().glob("*/attempts.jsonl")}
    assert {"repair-0", "regression-0"} <= made
    assert not [name for name in made if name.startswith(("private", "sealed"))]
    assert not mark.exists()
    assert held_tokens(bench.desk) == (0, 0)

    system, owner = bench.desk.system, bench.desk.owner
    artifact_id, sha256 = kept["candidate"]["artifact_id"], kept["candidate"]["candidate_sha256"]
    wish: Json = {"candidate_id": bench.candidate_id}
    version: Json = {"artifact_id": artifact_id, "sha256": sha256}
    refused = {
        "shadow": _refusal(system, "promotion.start_shadow", {**wish, "pilot_project_id": "proj"}),
        "canary": _refusal(system, "promotion.start_canary", wish),
        "promote": _refusal(system, "promotion.promote", wish),
        "yes": _refusal(owner, "promotion.approve", {**wish, "candidate_sha256": sha256}),
        "as a lesson": _refusal(owner, "store.approve_and_promote", version),
    }
    # Each no is about the change itself, and not about a switch that is off.
    assert set(refused.values()) <= {"ERR_APPROVAL_REQUIRED", "ERR_INVALID_TRANSITION"}, refused
    parts = system.call("store.list_artifacts", {"limit": 200})["items"]
    assert [one["current_sha256"] for one in parts if one["artifact_id"] == artifact_id] == [None]
    assert bench.candidate()["candidate"]["status"] == "rejected"


def _refusal(client: KernelClient, method: str, params: Json) -> str:
    with pytest.raises(KernelError) as refused:
        client.call(method, params)
    return refused.value.code
