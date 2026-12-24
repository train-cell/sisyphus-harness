"""A part that is in use: the change starts from it, the way back is it, and what a person has
written into it by hand is theirs. The version goes live with the real switch of the store."""

from __future__ import annotations

import subprocess

from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.part import of_model
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk, a_case
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import kernel_binary

RULE = f"rule.for-{of_model('small')}"
SETTING = f"context.for-{of_model('small')}"


def goes_live(desk: Desk, made: Proposal) -> None:
    """As the gate will do it later. No kernel runs meanwhile."""
    probe = kernel_binary().with_name("store-probe")
    store = desk.home / "store"
    with desk.work.lab.stopped():
        done = subprocess.run(
            [probe, store, "promote", made.artifact_id, made.sha256],
            capture_output=True,
            text=True,
            check=False,
            timeout=PATIENCE_S,
        )
    assert done.returncode == 0, done.stderr


def test_the_next_change_starts_from_what_is_in_use_and_goes_back_to_it(desk: Desk) -> None:
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    case = a_case(CONTEXT_LOSS)
    first = desk.propose(case, artifact_id=SETTING)
    assert isinstance(first, Proposal), first
    goes_live(desk, first)
    # The kernel keeps the candidate open until the gate has written down that it won (M4.4), so
    # here the owner ends it.
    wish: Json = {"candidate_id": first.candidate_id, "reason": "το έβαλα ο ίδιος"}
    desk.owner.call("promotion.reject", wish)
    second = desk.propose(case, artifact_id=SETTING)
    assert isinstance(second, Proposal), second
    candidate, contract = second.kept["candidate"], second.kept["contract"]
    assert (candidate["mode"], candidate["baseline_sha256"]) == ("repair_optimize", first.sha256)
    assert contract["change"] != first.change
    assert "store.rollback" in contract["undo"][0]["action"]
    assert "1.1.0" in contract["undo"][0]["action"]


def test_what_a_person_has_changed_by_hand_is_left_alone(desk: Desk) -> None:
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    case = a_case(CONTEXT_LOSS)
    made = desk.propose(case, artifact_id=RULE)
    assert isinstance(made, Proposal), made
    goes_live(desk, made)
    desk.owner.call("promotion.reject", {"candidate_id": made.candidate_id, "reason": "μπήκε"})
    live = desk.home / "store" / "artifacts" / RULE / "live" / "RULE.md"
    words = live.read_text() + "- Δική μου γραμμή.\n"
    live.write_text(words)
    before = len(desk.candidates())
    answer = desk.propose(case, artifact_id=RULE)
    assert isinstance(answer, NoProposal)
    assert answer.code == "nothing_left"
    assert "άλλαξε με το χέρι" in answer.reason
    assert len(desk.candidates()) == before
    assert live.read_text() == words
