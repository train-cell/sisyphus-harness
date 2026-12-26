"""What nobody could notice is not tried (plan §10.5). The rules and the switches lie in the real
kernel, as a person has put them there."""

from __future__ import annotations

from harness_evolve.flaglab.catalogue import file_of
from harness_evolve.observe.diagnose import CONTEXT_LOSS, FAILED_VERIFICATION
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import POLICY, built_in, of_model
from harness_evolve.propose.stage import stage
from harness_evolve.propose.standing import FILE, switches_id
from harness_evolve.switches import FITTING
from tests.harness_evolve.propose.propose_support import Desk, a_case, goes_live, runs_of, taught

SETTING = f"context.for-{of_model('small')}"
LONG = "Διάβασε πρώτα το αρχείο και μετά πες τι λείπει από αυτό. " * 5


def changed(made: Proposal | NoProposal) -> str:
    assert isinstance(made, Proposal), made
    return made.change


def test_more_room_for_rules_is_tried_only_when_some_have_none(desk: Desk) -> None:
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    case = a_case(CONTEXT_LOSS)
    # Short lessons all have room in the 600 tokens, so more of it would change nothing.
    taught(desk, "short", ["Απάντα στα ελληνικά.", "Μίλα σύντομα."])
    made = desk.propose(case, artifact_id=SETTING)
    assert changed(made).startswith("Συντόμευε μια συζήτηση")
    assert isinstance(made, Proposal)
    desk.owner.call("promotion.reject", {"candidate_id": made.candidate_id, "reason": "όχι τώρα"})
    left = desk.propose(case, artifact_id=SETTING)
    assert isinstance(left, NoProposal)
    assert left.code == "nothing_left"
    assert "Οι κανόνες που έχουν μαθευτεί χρειάζονται το πολύ" in left.reason
    # With these the rules have more words than room.
    taught(desk, "long", [LONG] * 5)
    assert changed(desk.propose(case, artifact_id=SETTING)).startswith("Άφησε χώρο για 700")


def test_rules_that_a_person_has_edited_are_not_counted_by_anybody(desk: Desk) -> None:
    taught(desk, "mine", ["Μίλα σύντομα."])
    live = desk.home / "store" / "artifacts" / "rule.learned-mine" / "live" / "RULE.md"
    live.write_text(f"- {LONG}\n" * 9)
    made = desk.propose(a_case(CONTEXT_LOSS), artifact_id=SETTING)
    assert changed(made).startswith("Άφησε χώρο για 700")


def test_other_words_in_a_skill_are_tried_only_when_skills_are_looked_for(desk: Desk) -> None:
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    case = a_case(FAILED_VERIFICATION, language="en")
    skill = "skill.fix-failing-test"
    off = desk.propose(case, artifact_id=skill)
    assert isinstance(off, NoProposal)
    assert (off.code, runs_of(desk)) == ("nothing_left", {})
    assert f"{FITTING} is off" in off.reason
    # Without a named part the next one that can help gets its turn.
    rule = desk.propose(case)
    assert isinstance(rule, Proposal)
    assert rule.artifact_id.startswith("rule.for-")
    desk.work.switch(FITTING)
    assert changed(desk.propose(case, artifact_id=skill)).startswith("Use the skill")


def test_a_switch_that_was_measured_for_the_model_counts_here_too(desk: Desk) -> None:
    part = built_in(switches_id("small"), POLICY)
    draft = Draft(part, {FILE: file_of("small", {FITTING})}, "measured")
    stage(desk.system, desk.home, draft, "flags-of-a-test")
    goes_live(desk, part.artifact_id, draft.sha256)
    case = a_case(FAILED_VERIFICATION, language="en")
    made = desk.propose(case, artifact_id="skill.fix-failing-test")
    assert changed(made).startswith("Use the skill")


def test_a_part_in_use_counts_with_its_own_room(desk: Desk) -> None:
    """The setting that is live has 700 tokens, and what does not fit there has no larger step."""
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    case = a_case(CONTEXT_LOSS)
    taught(desk, "long", [LONG] * 5)
    first = desk.propose(case, artifact_id=SETTING)
    assert isinstance(first, Proposal)
    goes_live(desk, first.artifact_id, first.sha256)
    desk.owner.call("promotion.reject", {"candidate_id": first.candidate_id, "reason": "μπήκε"})
    assert changed(desk.propose(case, artifact_id=SETTING)).startswith("Συντόμευε")
