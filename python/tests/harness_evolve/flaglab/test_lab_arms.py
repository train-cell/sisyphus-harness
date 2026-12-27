"""Arms that do not work and wishes that nobody may have (`lab_support.py`): each one is refused in
plain words, and what it has used is charged."""

from __future__ import annotations

from harness_evolve.prove import PLACE
from harness_evolve.switches import PROPOSE
from tests.harness_evolve.flaglab.lab_support import A_SET, FILTERS, RECIPES, Room, room, word_of
from tests.harness_evolve.propose.propose_support import held_tokens, runs_of, used_tokens

__all__ = ["room"]


def test_an_arm_that_does_not_say_what_it_used_makes_no_switch_dead(room: Room) -> None:
    room.does(says="nothing", never_fires=[RECIPES])
    said = room.found("--only", RECIPES, "--report-only", "--tokens", str(4_100 * A_SET * 11))
    assert said["never_fired"] == []
    assert word_of(said) == {RECIPES: "no_difference"}
    assert said["attempts_without_account"] == said["attempts"] > 0


def test_an_arm_that_does_not_work_is_refused_and_the_search_begins_when_it_is_repaired(
    room: Room,
) -> None:
    words = ("--only", FILTERS, "--report-only", "--tokens", "2000000")
    room.does(says="other_model")
    done = room.lab(*words)
    assert (done.returncode, "ERR_ARM: the arm works with" in done.stderr) == (1, True), done.stderr
    done = room.lab(*words, arm={"command": ["/bin/sh", "-c", "echo no model >&2; exit 1", PLACE]})
    assert (done.returncode, "Its last words were: no model\n" in done.stderr) == (1, True)
    room.does()
    done = room.lab(*words, arm={"usage_dialect": "openai_chat"})
    assert (done.returncode, "ERR_ARM: nobody could count" in done.stderr) == (1, True), done.stderr

    # Three attempts were enough to see each of the last two.
    assert len(room.ends()) == A_SET + 3 + 3

    # It is still the same trial, and what did not work has cost something, too.
    said = room.found(*words)
    assert set(runs_of(room.desk).values()) == {"cancelled"}
    assert len(runs_of(room.desk)) == 3
    # An attempt that nobody could count is charged as the largest.
    assert 2_000_000 >= said["used"]["tokens"] == used_tokens(room.desk) > 6 * 200_000
    assert held_tokens(room.desk) == (0, 0)

    # Another question about this model has to wait for its day, and it holds no money.
    said = room.found(*words, "--seed", "2")
    assert said["code"] == "rests"
    assert held_tokens(room.desk) == (0, 0)
    told = room.lab(*words, "--seed", "3", "--text", "--language", "en").stdout
    assert told.startswith("No trial is allowed now: ")
    assert FILTERS not in told


def test_what_cannot_be_searched_is_refused_before_the_first_run(room: Room) -> None:
    for words, arm, code in (
        (("--only", "trust.auto_review"), {}, "ERR_FLAG: trust.auto_review is not tried: only you"),
        (("--only", "tokenizer.calibrated"), {}, "tokenizer.calibrated is not tried: each task"),
        (("--only", "context.nothing"), {}, "ERR_FLAG: context.nothing is not tried: no switch"),
        ((), {"local": False}, "ERR_BUDGET: this model costs money"),
        (("--dollars", "0"), {"local": False}, "ERR_BUDGET: this model costs money"),
        ((), {"command": ["true"]}, "ERR_ARM: the command of the arm has no {part}"),
        (("--tokens", "0"), {}, "ERR_BUDGET"),
    ):
        done = room.lab(*words, arm=arm)
        assert (done.returncode, code in done.stderr) == (1, True), done.stderr
    room.desk.work.switch(PROPOSE, False)
    done = room.lab("--only", FILTERS)
    assert (done.returncode, "ERR_EVOLVE_OFF" in done.stderr) == (1, True), done.stderr
    assert (room.ends(), runs_of(room.desk)) == ([], {})


def test_an_arm_that_says_that_it_needs_no_tokens_is_refused(room: Room) -> None:
    room.does(says="no_tokens")
    done = room.lab("--only", FILTERS, "--report-only")
    is_said = "ERR_ARM: the arm says that open-" in done.stderr
    assert (done.returncode, is_said) == (1, True), done.stderr
