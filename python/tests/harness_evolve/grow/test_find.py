"""Look first finds what the program already has, in Greek and in English (plan §10.7): the skills
that come with it, and its commands. A hit asks nobody and grows nothing."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.grow.grow import NoGrowth, case_of_wish
from harness_evolve.grow.look import Inventory, Named
from harness_evolve.grow.trigger import wish_of
from tests.harness_evolve.grow.grow_support import a_writer, folder_at, grow
from tests.harness_evolve.propose.propose_support import Desk, desk

__all__ = ["desk"]

SKILL = "skill.find-cause"
# The search knows the Greek words of the kernel's alias table (σφάλμα, πρόγραμμα). A Greek word
# that the table does not have finds no English one.
COMMANDS = Inventory(commands=(Named("errors", "show the error of the program"),))


@pytest.mark.parametrize(
    ("wish", "kind", "name", "says"),
    [
        ("Find the cause of a crash that nobody understands", "skill", SKILL, "there is a skill"),
        ("Βρες την αιτία ενός σφάλματος που δεν καταλαβαίνει κανείς", "skill", SKILL, "υπάρχει"),
        ("show the error of the program", "command", "errors", "there is a command"),
        ("το σφάλμα του προγράμματος", "command", "errors", "υπάρχει εντολή"),
        ("το error του προγράμματος", "command", "errors", "υπάρχει εντολή"),
    ],
)
def test_what_is_there_answers_a_wish_in_greek_in_english_and_in_both(
    desk: Desk, tmp_path: Path, wish: str, kind: str, name: str, says: str
) -> None:
    found = wish_of(f"/grow {wish}")
    assert found is not None
    folder = folder_at(tmp_path, "ask")
    outcome = grow(desk, a_writer(folder), case_of_wish(found), wish=wish, inventory=COMMANDS)
    assert isinstance(outcome, NoGrowth) and outcome.code == "found", outcome
    assert outcome.looked is not None and outcome.looked.hit is not None
    hit = outcome.looked.hit
    assert (hit.kind, hit.name) == (kind, name)
    assert hit.command == ("errors --help" if kind == "command" else "")
    assert says in outcome.why and name in outcome.why, outcome.why
    assert not (folder / "asked.json").exists()
