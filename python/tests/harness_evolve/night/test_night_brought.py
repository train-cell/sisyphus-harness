"""What the night does with a tool pack that a person has brought or that the harness has grown
(plan §10.1, §12): it proves the one that has its money, and one without it keeps nothing back.
A person need not wait for the night. The arm and its model are played (`played_arm.py`)."""

from __future__ import annotations

import json
from datetime import timedelta

import pytest
from harness_evolve.propose import Proposal
from harness_evolve.propose.runs import asks_for, close
from harness_evolve.switches import GROWN_TOOLS, TOOL_SHELF
from tests.harness_evolve.grow.brought_support import PACK, bringer
from tests.harness_evolve.grow.grow_support import a_writer, able, folder_at, grow
from tests.harness_evolve.night.night_support import Nights, nights, stop
from tests.harness_evolve.night.test_night_turn import in_turn, shown_and_proposed
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import held_tokens

__all__ = ["nights"]
NEEDED = (GROWN_TOOLS, TOOL_SHELF)


@pytest.fixture
def shop(nights: Nights) -> Nights:
    """With the kit for plugins, and with the switches of somebody who uses their tools."""
    nights.tree.with_kit()
    for flag in NEEDED:
        nights.desk.work.switch(flag)
    return nights


def brought(shop: Nights) -> str:
    said = bringer(shop.desk).bring()
    assert said["passed"] is True, said
    return str(said["candidate_id"])


def given_to(shop: Nights) -> list[str]:
    """The names of the parts in all attempts so far. An attempt without any adds nothing."""
    return shop.parts.read_text(encoding="utf-8").split() if shop.parts.exists() else []


def unpaid(shop: Nights) -> str:
    """As `plugin add` left it before: the version waits, and the run with its money is over."""
    name = brought(shop)
    asks = asks_for(shop.desk.system, name)
    assert asks is not None
    close(shop.desk.system, shop.desk.home, asks, "the addition has gone to the gate")
    return name


def test_the_night_begins_the_trial_of_a_pack_that_a_person_has_brought(shop: Nights) -> None:
    name = brought(shop)
    assert shop.night("--look")["code"] == "ready"
    night = shop.started("--hands", str(shop.hands(shop.hand())))
    # Two of three attempts are without the pack, in an order that the seed of the trial gives, so
    # what counts is that an attempt of each side came, and not how many there were.
    shop.waits_until(lambda: len(given_to(shop)) >= 1, "an attempt with the pack", night)
    shop.waits_until(
        lambda: shop.requests() > len(given_to(shop)), "an attempt without the pack", night
    )
    assert stop(night)[0] == 130
    [step] = shop.record()["steps"]
    assert (step["what"], step["about"], step["artifact_id"]) == ("prove", name, PACK)
    # One side of the comparison has the pack and nothing else, and the other one has nothing.
    assert set(given_to(shop)) == {PACK}
    assert len(given_to(shop)) < shop.requests()


def test_the_night_begins_the_trial_of_a_pack_that_the_harness_has_grown(shop: Nights) -> None:
    desk = shop.desk
    grown = grow(desk, a_writer(folder_at(shop.folder, "writer")), able(desk))
    assert in_turn(shop)[0] == getattr(grown, "candidate_id", grown)


def test_a_change_without_money_keeps_nothing_back_and_is_no_fault(shop: Nights) -> None:
    name = unpaid(shop)
    assert in_turn(shop) == []
    told = shop.works()
    assert (told["code"], told["steps"], shop.requests()) == ("not_paid", [], 0)
    assert f"undo {name}" in told["said"]["en"] and f"undo {name}" in told["said"]["el"]

    newer = shown_and_proposed(shop)
    assert in_turn(shop) == [newer.candidate_id]


@pytest.mark.parametrize("flag", NEEDED)
def test_a_trial_waits_for_the_switch_without_which_nobody_has_the_tools(
    shop: Nights, flag: str
) -> None:
    brought(shop)
    shop.desk.work.switch(flag, False)
    # Said before anybody looks at the models.
    assert shop.night("--look")["code"] == "tools_off"
    told = shop.works()
    assert (told["code"], shop.requests()) == ("tools_off", 0)
    assert f"flags set {flag} on" in told["said"]["en"]


def test_a_switch_that_is_on_for_another_model_only_is_off_for_the_one_that_works(
    shop: Nights,
) -> None:
    brought(shop)
    shop.desk.work.switch(GROWN_TOOLS, False)
    switch_for(shop, GROWN_TOOLS, "another")
    # Somebody has the tools, so the models are looked at, and the one that works has them not.
    assert shop.night("--look")["code"] == "ready"
    told = shop.works()
    assert (told["code"], shop.requests()) == ("tools_off", 0)
    switch_for(shop, GROWN_TOOLS, "small")
    assert len(in_turn(shop)) == 1


def test_a_trial_whose_time_is_over_is_said_and_makes_room(shop: Nights) -> None:
    brought(shop)
    shop.desk.clock.advance(timedelta(days=15))
    assert shop.inside().look()["code"] == "too_late"
    shop.inside().go()
    [candidate] = [one["candidate"] for one in shop.desk.candidates()]
    assert (candidate["status"], shop.requests()) == ("undecided", 0)
    assert held_tokens(shop.desk) == (0, 0)


def switch_for(shop: Nights, flag_id: str, model_id: str) -> None:
    on: Json = {"kind": "switch", "value": True}
    row: Json = {"flag_id": flag_id, "model_id": model_id, "value": on, "proven_benefit": False}
    shop.desk.owner.call("flags.set", {**row, "default_value": {**on, "value": False}})


def test_a_person_begins_one_trial_and_nothing_else(shop: Nights) -> None:
    older = shown_and_proposed(shop)
    assert isinstance(older, Proposal)
    name = brought(shop)
    assert in_turn(shop) == [older.candidate_id, name]
    words = ("--candidate", name)
    assert shop.night("--look", *words)["code"] == "ready"
    night = shop.started("--hands", str(shop.hands(shop.hand())), *words)
    shop.waits_until(lambda: shop.attempts() >= 2, "the proof", night)
    code, told = stop(night)
    assert code == 130
    # A person sits there, so the program says that it works.
    assert "evolve: attempts " in told
    assert [step["about"] for step in shop.record()["steps"]] == [name]


def test_a_change_that_waits_for_no_trial_is_said_by_its_name(shop: Nights) -> None:
    brought(shop)
    told = shop.night("--candidate", "cand-nobody", "--hands", str(shop.hands(shop.hand())))
    assert (told["code"], shop.requests()) == ("not_waiting", 0)
    assert "cand-nobody" in json.dumps(told["said"])
