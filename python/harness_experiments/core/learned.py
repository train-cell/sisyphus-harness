"""What the harness has learned for a model before the mistake came: lines that stand in its store
and that its owner has said yes to. The kernel does every step, and only the words are given."""

from __future__ import annotations

import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

from harness_evolve.clock import utc_text
from harness_evolve.economics import Amount
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import FILE_OF, RULE, Part, of_model
from harness_evolve.propose.runs import make_session, run_of, submit
from harness_evolve.propose.stage import stage
from harness_protocol.client import KernelClient, KernelError

type Json = dict[str, Any]

NAME: Final = "lesson-before"
# The run that asks for a place for the change.
ASKING: Final = "suite-b-asks"
PAUSED: Final = "ERR_PAUSED"


def learn(
    system: KernelClient,
    home: Path,
    model_id: str,
    lines: tuple[str, ...],
    *,
    waits: Callable[[str], None],
    pause_s: float,
) -> Json:
    """Puts these lines into use for the model. The files of the part, as they stand in the store
    afterwards, are what an attempt of the Arena gets. The kernel lets no trial begin on a busy
    computer. `waits` hears that, and after `pause_s` the kernel is asked again."""
    artifact_id = f"rule.for-{of_model(model_id)}"
    part = Part(artifact_id, RULE, "1.0.0", None, {})
    text = "---\nname: learned\n---\n" + "".join(f"- {line}\n" for line in lines)
    sha256 = stage(
        system, home, Draft(part, {FILE_OF[RULE]: text.encode()}, "learned before"), NAME
    )
    trial_id = _trial(system, artifact_id, waits, pause_s)
    system.call("promotion.propose", _proposal(trial_id, artifact_id, sha256))
    with KernelClient.connect(home, "owner") as owner:
        yes: Json = {"artifact_id": artifact_id, "sha256": sha256}
        owner.call("store.approve_and_promote", yes)
    return {**yes, "text": text}


def _proposal(trial_id: str, artifact_id: str, sha256: str) -> Json:
    candidate_id = f"cand-{NAME}"
    contract = {
        "candidate_id": candidate_id,
        "mode": "organic_growth",
        "weakness": "Το είπε ένας άνθρωπος.",
        "change": "Οι γραμμές που έμαθε για αυτό το μοντέλο.",
        "expected_fixes": [{"task_id": NAME, "outcome": "solved"}],
        "expected_risks": [],
        "expected_cost_delta": None,
        "expected_time_delta": None,
        "undo": [{"step": 1, "action": "store.rollback"}],
    }
    economics: Json = {"candidate_id": candidate_id}
    for unit, nothing in (("usd", None), ("tokens", 0), ("minutes", 0)):
        economics[f"trial_cost_{unit}"] = nothing
        economics[f"expected_saving_30d_{unit}"] = None if nothing is None else 1
        economics[f"measured_saving_30d_{unit}"] = None
    return {
        "trial_id": trial_id,
        "cluster_id": NAME,
        "artifact_id": artifact_id,
        "sha256": sha256,
        "authors": [],
        "baseline_sha256": None,
        "contract": contract,
        "economics": economics,
    }


def _trial(
    system: KernelClient, artifact_id: str, waits: Callable[[str], None], pause_s: float
) -> str:
    """The kernel gives a place for one trial to a run that asks for it."""
    make_session(system, ASKING)
    # A scenario that broke off here has asked for its run already, with another end.
    if run_of(system, ASKING) is None:
        ends = utc_text(datetime.now(UTC) + timedelta(days=1))
        submit(system, ASKING, ASKING, "Suite B.", Amount.of(0.0, 1_000, 0.0), ["here"], ends)
    lock: Json = {"locks": [{"kind": "artifact", "name": artifact_id}], "owner": "suite-b"}
    asked: Json = {
        "cluster_id": NAME,
        "artifact_id": artifact_id,
        "part": "growth",
        "run_id": ASKING,
    }
    while True:
        try:
            given = system.call("guards.acquire_lock", {**lock, "trial": asked})
            break
        except KernelError as problem:
            if problem.code != PAUSED:
                raise
            waits(problem.message)
        time.sleep(pause_s)
    system.call("guards.release_lock", lock)
    return str(given["trial"]["trial_id"])
