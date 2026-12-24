"""Look first finds what the program already has, in Greek and in English (plan §10.7, R38): the
skills (the store's and the defaults of the harness, read by the curator) and the commands of the
program (in the inventory that the command line writes). A hit asks nobody and grows nothing."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import NoGrowth, grow_for
from harness_evolve.grow.look import Inventory, Named, look_first
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    two_gaps,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_protocol.client_support import kernel_binary

__all__ = ["desk"]

SKILL_WISHES = (
    "Find the cause of a crash that nobody understands",
    "Βρες την αιτία ενός σφάλματος που δεν καταλαβαίνει κανείς",
)
# The search knows the Greek words of the kernel's alias table (σφάλμα, πρόγραμμα). A Greek word
# that the table does not have is not matched, and the near miss says which word it is.
COMMAND_WISHES = (
    "show the error of the program",
    "το σφάλμα του προγράμματος",
)
COMMANDS = Inventory(
    commands=(Named("errors", "show the error of the program"),),
)


def _found(made: Desk, tmp_path: Path, wish: str, inventory: Inventory) -> NoGrowth:
    case = gap_named(made, CAPABILITY)
    outcome = grow_for(
        made.system,
        made.home,
        made.clock,
        case,
        writer=a_writer(folder_at(tmp_path, "ask")),
        kernel_bin=kernel_binary(),
        wish=wish,
        inventory=inventory,
    )
    assert isinstance(outcome, NoGrowth), outcome
    assert outcome.code == "found", outcome
    assert outcome.looked is not None and outcome.looked.hit is not None
    assert not (tmp_path / "ask" / "asked.json").exists(), "a hit asks nobody"
    return outcome


def test_a_skill_of_the_program_answers_a_wish_in_greek_and_in_english(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    for wish in SKILL_WISHES:
        hit = _found(desk, tmp_path, wish, Inventory()).looked
        assert hit is not None and hit.hit is not None
        assert (hit.hit.kind, hit.hit.name) == ("skill", "skill.find-cause"), (wish, hit.hit)


def test_a_command_of_the_program_answers_a_wish_in_greek_and_in_english(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    for wish in COMMAND_WISHES:
        looked = look_first(desk.system, desk.home, wish, COMMANDS)
        assert looked.hit is not None, (wish, looked.near)
        assert (looked.hit.kind, looked.hit.name, looked.hit.action) == (
            "command",
            "errors",
            "explain",
        ), (wish, looked.hit)
