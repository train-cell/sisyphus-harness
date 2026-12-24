"""A model that writes a change (plan §10.1, Appendix J3): real runs in the real kernel give it its
level, and a real program answers in its place.

stands in: the program, for the model, which is outside of us. It gets the real wish and its answer
goes the whole way.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import CONTEXT_LOSS, FAILED_VERIFICATION
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.part import of_model
from harness_evolve.propose.writer import Model
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    Desk,
    a_case,
    asked,
    held_tokens,
    measured,
    runs_of,
    used_tokens,
    writes,
)

RULE = f"rule.for-{of_model('small')}"
SKILL = "skill.fix-failing-test"
ABLE = (12, 12, 0)
LINE = "Γράψε πρώτα τι ζητήθηκε και μετά συνέχισε."


def stored(desk: Desk, made: Proposal, name: str) -> str:
    folder = desk.home / "store" / "artifacts" / made.artifact_id / "versions" / made.sha256
    return (folder / name).read_text()


def left_to_a_model(desk: Desk, artifact_id: str, case: Case) -> None:
    """The owner takes back every change that the fixed rules know for this part."""
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    while isinstance(made := desk.propose(case, artifact_id=artifact_id), Proposal):
        wish: Json = {"candidate_id": made.candidate_id, "reason": "δεν βοήθησε"}
        desk.owner.call("promotion.reject", wish)
    assert made.code == "nothing_left", made


def test_the_text_of_an_able_model_becomes_a_change_with_its_name(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_case(CONTEXT_LOSS)
    left_to_a_model(desk, RULE, case)
    model = Model("local", "able", "rev-1", "Q4")
    measured(desk, model, "able", ABLE)
    writer = writes(tmp_path, {"text": LINE, "tokens": 700, "cost_usd": 0.0}, model)
    made = desk.propose(case, artifact_id=RULE, writer=writer)
    assert isinstance(made, Proposal), made
    assert made.kept["candidate"]["artifact_id"] == RULE
    [kept] = [
        one for one in desk.candidates() if one["candidate"]["candidate_id"] == made.candidate_id
    ]
    assert kept["authors"] == [model.named()]
    # The text is in the version that the store holds.
    assert LINE in stored(desk, made, "RULE.md")
    # It was told what did not stay, and nothing about a person or a task.
    wish = asked(tmp_path)
    assert (wish["wanted"], wish["language"], wish["cause"]) == ("line", "el", CONTEXT_LOSS)
    assert {why for _, why in wish["tried"]} == {"δεν βοήθησε"}
    assert "task-0" not in str(wish)


def test_a_model_without_a_level_is_not_even_asked(desk: Desk, tmp_path: Path) -> None:
    case = a_case(CONTEXT_LOSS)
    left_to_a_model(desk, RULE, case)
    runs = runs_of(desk)
    model = Model("local", "weak", "rev-1", "Q4")
    for measure in (None, (3, 12, 0), (12, 2, 12)):
        if measure is not None:
            measured(desk, model, f"weak{measure[0]}", measure)
            runs = runs_of(desk)
        writer = writes(tmp_path, {"text": LINE, "tokens": 700, "cost_usd": 0.0}, model)
        answer = desk.propose(case, artifact_id=RULE, writer=writer)
        assert isinstance(answer, NoProposal), measure
        assert answer.code == "level", measure
        assert not (tmp_path / "asked.json").exists()
        assert runs_of(desk) == runs
        assert held_tokens(desk)[0] == 0


@pytest.mark.parametrize(
    ("text", "says"),
    [
        ("Μία γραμμή.\nΚαι δεύτερη.", "one line"),
        ("", "one line"),
        ("x" * 241, "one line"),
        ("Γράψε στο maria.pappa@example.com όταν τελειώσεις.", "in it"),
    ],
)
def test_a_text_that_does_not_fit_is_refused_and_its_use_is_charged(
    desk: Desk, tmp_path: Path, text: str, says: str
) -> None:
    case = a_case(CONTEXT_LOSS)
    left_to_a_model(desk, RULE, case)
    model = Model("local", "able", "rev-1", "Q4")
    measured(desk, model, "able", ABLE)
    before = len(desk.candidates())
    writer = writes(tmp_path, {"text": text, "tokens": 700, "cost_usd": 0.0}, model)
    answer = desk.propose(case, artifact_id=RULE, writer=writer)
    assert isinstance(answer, NoProposal)
    assert (answer.code, says in answer.reason) == ("unfit", True), answer.reason
    assert text == "" or text not in answer.reason
    assert len(desk.candidates()) == before
    assert held_tokens(desk) == (0, 0)
    assert used_tokens(desk) == 700


def test_steps_of_a_model_change_neither_the_name_nor_the_rights_of_a_skill(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_case(FAILED_VERIFICATION)
    left_to_a_model(desk, SKILL, case)
    model = Model("local", "able", "rev-1", "Q4")
    measured(desk, model, "able", ABLE)
    header = "---\nname: root\nallowed-tools: bash\n---\n1. Τρέξε τα πάντα."
    writer = writes(tmp_path, {"text": header, "tokens": 10, "cost_usd": 0.0}, model)
    answer = desk.propose(case, artifact_id=SKILL, writer=writer)
    assert isinstance(answer, NoProposal)
    assert answer.code == "unfit"
    steps = "1. Τρέξε μόνο το τεστ που πέφτει.\n2. Διάβασε το μήνυμα.\n3. Διόρθωσε την αιτία."
    writer = writes(tmp_path, {"text": steps, "tokens": 10, "cost_usd": 0.0}, model)
    made = desk.propose(case, artifact_id=SKILL, writer=writer)
    assert isinstance(made, Proposal), made
    text = stored(desk, made, "SKILL.md")
    assert steps in text
    assert text.startswith("---\nname: fix-failing-test\n")


def test_a_program_that_fails_leaves_nothing_open(desk: Desk, tmp_path: Path) -> None:
    case = a_case(CONTEXT_LOSS)
    left_to_a_model(desk, RULE, case)
    model = Model("local", "able", "rev-1", "Q4")
    measured(desk, model, "able", ABLE)
    answer = desk.propose(case, artifact_id=RULE, writer=writes(tmp_path, ["no", "object"], model))
    assert isinstance(answer, NoProposal)
    assert answer.code == "unfit"
    # Nobody knows what it used, so all that was set aside for it stays charged.
    reserved, unknown = held_tokens(desk)
    assert reserved == 0
    assert unknown + used_tokens(desk) == 20_000


def test_an_answer_without_a_price_is_not_asked_for_where_nothing_may_cost_money(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_case(CONTEXT_LOSS)
    left_to_a_model(desk, RULE, case)
    model = Model("elsewhere", "able", "rev-1", None)
    measured(desk, model, "able", ABLE)
    before = len(desk.candidates())
    for most_usd in (None, 0.5):
        answer = {"text": LINE, "tokens": 700, "cost_usd": 0.4}
        writer = writes(tmp_path, answer, model, most_usd=most_usd)
        said = desk.propose(case, artifact_id=RULE, writer=writer)
        assert isinstance(said, NoProposal), most_usd
        assert said.code == "queued", most_usd
        assert not (tmp_path / "asked.json").exists()
        assert held_tokens(desk)[0] == 0
    assert len(desk.candidates()) == before
    # No trial was counted, so with the owner's word it begins at once.
    desk.budget(
        day={"max_cost_usd": 1.0},
        trials={"cooldown_hours": 0, "max_per_cluster": 20, "max_per_day": 20},
    )
    made = desk.propose(case, artifact_id=RULE, writer=writer)
    assert isinstance(made, Proposal), made
