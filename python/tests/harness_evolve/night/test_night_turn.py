"""Whose turn it is, and what comes after the last word of the gate. A whole proof up to a yes has
some two thousand attempts, so here the word is written by the function of the kernel itself
(`word-probe`), as in the tests of the rollout. `whole_night.py` has a night up to a real yes."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.economics.used import folder_for
from harness_evolve.night import Night
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.observe.reproduce import reproduce
from harness_evolve.propose import Proposal, propose_learned
from harness_evolve.rollout.way import Way
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_evolve.night.night_support import DAY, Nights, day_after, nights, stop
from tests.harness_evolve.observe.evolve_support import CORRECTIONS, Json, Work
from tests.harness_evolve.propose.propose_support import Desk, a_case, using
from tests.harness_evolve.propose.test_learned import free, skill_waits
from tests.harness_evolve.prove.prove_support import SEEN
from tests.harness_evolve.rollout.rollout_support import GOOD, SETTING, Road
from tests.harness_memory.memory_support import a_lab
from tests.harness_protocol.client_support import keep_secrets

__all__ = ["nights"]


def shown_and_proposed(nights: Nights) -> Proposal:
    """A change whose weakness was really shown, so a proof of it can begin."""
    desk, case = nights.desk, using(a_case(CONTEXT_LOSS), SEEN)
    desk.saw(case)
    (nights.folder / "now").mkdir()
    arm = nights.hand()["arm"]
    now = str(nights.folder / "now")
    arm["command"] = [now if one == "{part}" else one for one in arm["command"]]
    made = desk.proposer().propose(case, reproduce(desk.system, desk.home, case, arm))
    assert isinstance(made, Proposal), made
    return made


def with_words(desk: Desk) -> Road:
    """The kernel begins again with a vault on the disk: whoever writes a word of the gate into the
    ledger needs the key in it."""
    keep_secrets(desk.home)
    with desk.work.lab.stopped():
        pass
    return Road(desk)


def in_turn(nights: Nights) -> list[str]:
    """Whose turn it is, without doing it."""
    tasks = nights.inside()._to_do([])
    return [t.candidate["candidate_id"] if t.candidate else "a case" for t in tasks]


def status_of(desk: Desk, candidate_id: str) -> Json:
    found: Json = desk.system.call("promotion.rollout", {"candidate_id": candidate_id})
    return found


def test_a_begun_proof_comes_first_then_the_oldest_proposal_and_a_case_at_last(
    nights: Nights,
) -> None:
    nights.went_wrong()
    assert in_turn(nights) == ["a case"]
    older = nights.desk.propose(a_case("wrong_tool"))
    assert isinstance(older, Proposal), older
    newer = shown_and_proposed(nights)
    assert in_turn(nights)[:2] == [older.candidate_id, newer.candidate_id]

    # Nobody has shown the weakness of the older one, so its proof cannot begin. It keeps the other
    # one back for no night.
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    nights.waits_until(lambda: nights.attempts() >= 1, "the proof", night)
    assert stop(night)[0] == 130
    assert [one["about"] for one in nights.record()["steps"]] == [
        older.candidate_id,
        newer.candidate_id,
    ]
    assert in_turn(nights)[:2] == [newer.candidate_id, older.candidate_id]


def test_a_lesson_for_a_skill_has_one_example_and_keeps_nothing_back(nights: Nights) -> None:
    desk = nights.desk
    free(desk)
    desk.work.switch(CORRECTIONS)
    skill_waits(desk)
    propose_learned(desk.proposer(), desk.system, desk.home)
    [waits] = desk.candidates()
    assert waits["candidate"]["cluster_id"].startswith("lesson-")
    told = nights.works()
    assert (told["code"], told["steps"], nights.requests()) == ("no_examples", [], 0)
    assert "needs 12" in told["said"]["en"]

    nights.went_wrong()
    assert in_turn(nights) == ["a case"]


def test_the_same_critic_is_not_asked_every_night_and_another_one_is(nights: Nights) -> None:
    made = shown_and_proposed(nights)
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    nights.waits_until(lambda: nights.attempts() >= 1, "the proof", night)
    stop(night)
    # The gate has seen everything else, and the yes of this critic was not enough for it.
    still: Json = {"check": "critic", "state": "open", "code": "DEFER_OWNER_REVIEW"}
    with_words(nights.desk).decided(made, "defer", check=still)
    folder = folder_for(nights.desk.home, made.candidate_id)
    assert folder is not None
    (folder / "night-critic.json").write_text('"local/other"', encoding="utf-8")

    asked = nights.requests()
    told = nights.works(day=day_after(1))
    assert (told["code"], told["steps"]) == ("waits", [])
    assert nights.requests() == asked
    another = nights.hand(
        critic={"command": ["/usr/bin/true"], "model": "local/new", "most_usd": None}
    )
    given = nights.hands(another)
    night = nights.started("--hands", str(given), day=day_after(2))
    nights.waits_until(lambda: nights.requests() > asked, "the proof goes on", night)
    stop(night)


@pytest.mark.parametrize("stage", ["usual", "repair"])
def test_a_proof_does_not_go_on_with_another_program_than_the_one_it_began_with(
    nights: Nights, stage: str
) -> None:
    """`usual`: what the old version does twice, before the trial is declared. The arena refuses
    another arm there. `repair`: after it the trial keeps its own arms, and nobody would see it."""
    made = shown_and_proposed(nights)
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    trials = nights.desk.home / "evals" / "trials"

    def has_begun() -> bool:
        return any(trials.glob(f"*/{stage}-*/attempts.jsonl")) and nights.attempts() >= 1

    nights.waits_until(has_begun, "the proof", night)
    stop(night)
    asked = nights.requests()

    # The harness was updated in the morning, so its arm has another version.
    updated = nights.hand()
    updated["arm"]["version"] = "played-2"
    told = nights.works(updated, day=day_after(1))
    assert (told["code"], nights.requests()) == ("undecided", asked)
    [candidate] = nights.desk.candidates()
    assert candidate["candidate"]["candidate_id"] == made.candidate_id
    assert candidate["candidate"]["status"] == "undecided"


def test_what_the_gate_has_accepted_waits_for_the_owner_and_is_in_no_use(nights: Nights) -> None:
    desk = nights.desk
    made = desk.propose(a_case(CONTEXT_LOSS), artifact_id=SETTING)
    assert isinstance(made, Proposal), made
    with_words(desk).decided(made)
    said = nights.inside()._said_of(_word(desk, made), made.candidate_id, SETTING)
    assert said.code == "accepted"
    assert f"evolve show {made.candidate_id}" in said.text["en"]
    assert "Περιμένει το ναι σου" in said.text["el"]
    assert status_of(desk, made.candidate_id)["status"] == "awaiting_approval"
    assert nights.in_use() == {SETTING: None}
    # It is nobody's turn any more, and the next night leaves it alone.
    # Its weakness is still among the cases, and a second change for it would only cost.
    assert in_turn(nights) == []
    told = nights.works()
    assert (told["code"], told["steps"], nights.requests()) == ("on_its_way", [], 0)
    assert f"evolve show {made.candidate_id}" in told["said"]["el"]


def test_with_automatic_promotion_it_begins_its_way_and_is_still_in_no_use(tmp_path: Path) -> None:
    """In a sealed checkout of the test alone. The owner of this one has switched it on there."""
    for lab in a_lab(sealed=True):
        work = Work(lab)
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        # Somebody works in a project, so there is one in which the new version can be tried.
        work.run("Διόρθωσε το αρχείο", GOOD)
        work.look()
        desk = Desk(work)
        lab.automatic()
        made = desk.propose(a_case(CONTEXT_LOSS), artifact_id=SETTING)
        assert isinstance(made, Proposal), made
        with_words(desk).decided(made, decides="automatic")
        night = Night(desk.system, desk.home, desk.clock, DAY)
        said = night._said_of(_word(desk, made), made.candidate_id, SETTING)
        assert said.code == "by_itself"
        steps = Way(desk.system, desk.home, desk.clock).go()
        assert status_of(desk, made.candidate_id)["status"] == "shadow", steps
        parts = desk.system.call("store.list_artifacts", {"limit": 10})["items"]
        assert [one["current_sha256"] for one in parts] == [None]


def _word(desk: Desk, made: Proposal) -> Json:
    """As the prover gives it back."""
    ask: Json = {"candidate_id": made.candidate_id}
    [proposal] = [
        one for one in desk.candidates() if one["candidate"]["candidate_id"] == made.candidate_id
    ]
    return {"decision": desk.system.call("promotion.decision", ask), "proposal": proposal}
