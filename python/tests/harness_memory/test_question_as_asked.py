"""A question goes to the search as it was asked, and a note that nobody has confirmed never comes
back to a model (plan §9.1, H7)."""

from __future__ import annotations

import pytest
from harness_memory.curator import Catalog, Chooser, Sources, Words
from harness_memory.search import Retriever
from tests.harness_memory.memory_support import PROJECT, Lab, claim
from tests.harness_memory.skill_support import DEFAULTS

NOTE = "Η αποθήκη έχει ένα αντίγραφο ασφαλείας για κάθε ημέρα."
OTHER = "Ο ήλιος δύει νωρίς τον χειμώνα."
SKILL = "skill.fix-failing-test"


def found(lab: Lab, query: str) -> list[str]:
    return [hit["note_id"] for hit in Retriever(lab.vault).search(PROJECT, query).hits]


@pytest.mark.parametrize(
    "question",
    ["αποθήκη", "ΑΠΟΘΗΚΗ", "αντίγραφο", "ασφαλείας", "κάθε ημέρα", "έχει αντίγραφο"],
)
def test_never_loses_a_greek_word_of_a_question(lab: Lab, question: str) -> None:
    lab.file("10_episodic/store.md", body=NOTE)
    lab.file("10_episodic/sun.md", body=OTHER)
    assert found(lab, question)[:1] == ["note-store"]


@pytest.mark.parametrize("letters", ["é", "ü", "ñ"])
def test_never_loses_a_letter_of_another_language(lab: Lab, letters: str) -> None:
    lab.file("10_episodic/menu.md", body=f"Το πιάτο λέγεται caf{letters}l.")
    lab.file("10_episodic/cafl.md", body="Το πιάτο λέγεται cafl.")
    assert "note-menu" in found(lab, f"caf{letters}l")


@pytest.mark.parametrize("body", ["Η θύρα του API είναι 4470.", "The port of the API is 4470."])
def test_never_shows_a_note_that_waits_for_a_yes(lab: Lab, body: str) -> None:
    kept = lab.vault.remember(claim(body))
    assert lab.vault.waiting(PROJECT)
    assert found(lab, "API 4470") == []
    lab.yes(kept.note_id)
    assert found(lab, "API 4470") == [kept.note_id]


def test_never_shows_a_note_that_is_not_for_a_model(lab: Lab) -> None:
    lab.file("10_episodic/own.md", "ai: false\n", NOTE)
    assert found(lab, "αποθήκη") == []
    assert lab.found("αποθήκη", for_ai=False) == ["own"]


@pytest.mark.parametrize(
    "request_of_a_person",
    ["Ένα τεστ αποτυγχάνει στο καλάθι", "φτιάξε το τεστ", "Αυτό το τεστ δεν περνάει από χθες"],
)
def test_never_overlooks_the_skill_for_a_greek_request(lab: Lab, request_of_a_person: str) -> None:
    ours = Catalog(Sources(lab.home, DEFAULTS, lab.system).read(), {})
    chosen = Chooser(ours, Words(lab.system)).choose(request_of_a_person)
    assert chosen.skill == SKILL
