"""What has to be there before a night begins (plan §10.5, §11.2, J3). Each thing that is missing is
one clear sentence, in both languages, and nobody is asked anything."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest
from harness_evolve.observe.reproduce import reproduce
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelError
from tests.harness_evolve.night.night_support import Nights, nights, stop
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    a_case,
    left_to_a_model,
    measured,
    runs_of,
    using,
    writes,
)
from tests.harness_evolve.propose.test_writer import ABLE, RULE
from tests.harness_evolve.prove.prove_support import SEEN

__all__ = ["nights"]


def allows(dollars: float) -> Json:
    return {
        **{"flag_id": "trust.night_dollars", "model_id": "*", "proven_benefit": False},
        "value": {"kind": "number", "value": dollars},
        "default_value": {"kind": "number", "value": 0},
    }


def priced_at(folder: Path) -> Path:
    """stands in: the prices of a provider, which are outside of us."""
    rates = {"input_per_mtok": 3.0, "cached_per_mtok": 0.3, "output_per_mtok": 15.0}
    table = {"source": "a test", "as_of": "2026-12-01", "prices": {"local/small": rates}}
    place = folder / "prices.json"
    place.write_text(json.dumps(table), encoding="utf-8")
    return place


def nothing_was_begun(nights: Nights) -> None:
    assert nights.requests() == 0
    assert nights.desk.candidates() == []
    # No trial has a run, so nothing is set aside for one either.
    assert set(runs_of(nights.desk).values()) <= {"cancelled"}


def test_with_the_switch_off_the_night_does_nothing(nights: Nights) -> None:
    nights.went_wrong()
    nights.desk.work.switch("evolve.propose", False)
    for told in (nights.night("--look"), nights.works()):
        assert (told["code"], told["steps"]) == ("off", [])
    # Nobody can switch it on by the way: the big switch of the owner counts as much.
    nights.desk.work.switch("evolve.propose")
    nights.desk.switches(False, False)
    assert nights.works()["code"] == "off"
    nothing_was_begun(nights)


@pytest.mark.parametrize(
    ("code", "english", "greek"),
    [
        ("no_model", "no model", "μοντέλο"),
        ("not_local", "local/big", "trust.night_dollars"),
        ("no_answer", "local/big", "δεν απαντά"),
        ("no_key", "key set", "κλειδί"),
        ("no_arm", "has no key", "άδειο σπίτι"),
        ("no_critic", "bench model", "κρίνει"),
    ],
)
def test_what_is_missing_is_said_once_in_the_words_of_a_person(
    nights: Nights, code: str, english: str, greek: str
) -> None:
    nights.went_wrong()
    missing: Json = {"code": code, "model": "" if code == "no_model" else "local/big"}
    if code == "no_arm":
        missing["why"] = "ERR_ARM_NOT_READY: local/big has no key"
    place = nights.hands(without=(missing,))
    told = nights.night("--hands", str(place))
    assert (told["code"], told["steps"]) == (code, [])
    assert english in told["said"]["en"]
    assert greek in told["said"]["el"]
    assert "{" not in told["said"]["en"] + told["said"]["el"]
    # The words of a person are the same ones.
    done = nights.started("--hands", str(place), "--text", "el")
    out, problem = done.communicate(timeout=600)
    assert (done.returncode, out.strip()) == (0, told["said"]["el"]), problem
    nothing_was_begun(nights)


def test_without_the_maker_of_tasks_or_room_on_the_disk_nothing_begins(nights: Nights) -> None:
    nights.went_wrong()
    (nights.tree.root / "evals/generator/generate.py").unlink()
    told = nights.works()
    assert (told["code"], told["steps"]) == ("no_tasks", [])

    # No test can fill a disk, so this one asks for more room than any disk has.
    full = nights.inside(least_free=10**18).go()
    assert (full["code"], full["steps"]) == ("no_room", [])
    assert "1000000000" in full["said"]["en"]
    nothing_was_begun(nights)


def test_a_model_that_costs_money_is_never_asked_without_a_yes_with_an_amount(
    nights: Nights, tmp_path: Path
) -> None:
    nights.went_wrong()
    paid = nights.hand()
    paid["arm"]["local"] = False
    told = nights.works(paid)
    assert (told["code"], told["steps"]) == ("not_local", [])
    assert "trust.night_dollars" in told["said"]["en"]

    # The engine cannot give itself the money.
    with pytest.raises(KernelError, match="ERR_DENIED"):
        nights.desk.system.call("flags.set", allows(0.01))

    # The runs in which the weakness was seen have cost nothing, so nobody knows what this costs.
    nights.desk.owner.call("flags.set", allows(1_000_000))
    priced = nights.hand(prices=str(priced_at(tmp_path)))
    priced["arm"]["local"] = False
    for hand in (paid, priced):
        told = nights.works(hand)
        assert (told["code"], told["steps"]) == ("too_dear", [])
        assert "nobody knows" in told["said"]["en"]
    nothing_was_begun(nights)


def test_a_yes_with_an_amount_counts_for_a_trial_that_fits_into_it_as_a_whole(
    nights: Nights, tmp_path: Path
) -> None:
    desk = nights.desk
    # The kernel gives a trial no dollars either while the person has set no limit for a day.
    desk.budget(day={"max_cost_usd": 1_000_000})
    case = using(a_case("context_loss"), SEEN)
    case = replace(case, occasions=tuple(replace(one, cost_usd=0.01) for one in case.occasions))
    desk.saw(case)
    (tmp_path / "now").mkdir()
    arm = nights.hand()["arm"]
    arm["command"] = [str(tmp_path / "now") if one == "{part}" else one for one in arm["command"]]
    made = desk.proposer().propose(case, reproduce(desk.system, desk.home, case, arm))
    assert isinstance(made, Proposal), made
    asked = nights.requests()
    paid = nights.hand(prices=str(priced_at(tmp_path)))
    paid["arm"]["local"] = False

    # A trial has hundreds of attempts, so a yes for one of them is no yes for the trial.
    desk.owner.call("flags.set", allows(0.01))
    told = nights.works(paid)
    assert (told["code"], "0.01 of what you allow" in told["said"]["en"]) == ("too_dear", True)
    assert nights.requests() == asked

    desk.owner.call("flags.set", allows(1_000_000))
    night = nights.started("--hands", str(nights.hands(paid)))
    nights.waits_until(lambda: nights.requests() >= asked + 3, "the paid model is asked")
    assert stop(night)[0] == 130
    [step] = nights.record()["steps"]
    assert (step["what"], step["is_paid"], step["cost_usd"] > 0) == ("prove", True, True)
    # What it has cost is missing from what is left for the next one.
    assert nights.inside(paid)._spent() == pytest.approx(step["cost_usd"])


def test_after_a_month_that_did_not_pay_no_night_begins_something_new(
    nights: Nights, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = tmp_path / "clock"
    clock.write_text("0")
    monkeypatch.setenv("HARNESS_CLOCK", str(clock))
    # The kernel begins again with the file by which a debug build moves its clock.
    with nights.desk.work.lab.stopped():
        pass
    desk, case = nights.desk, a_case("context_loss")
    left_to_a_model(desk, RULE, case)
    model = Model("local", "able", "rev-1", "Q4")
    measured(desk, model, "able", ABLE)
    writer = writes(tmp_path, {"text": "", "tokens": 700, "cost_usd": 0.0}, model)
    assert isinstance(desk.propose(case, artifact_id=RULE, writer=writer), NoProposal)
    desk.clock.advance(timedelta(days=32))
    clock.write_text(json.dumps(32 * 24 * 60 * 60 * 1000))
    nights.went_wrong()
    assert isinstance(desk.propose(a_case("wrong_tool")), NoProposal)

    told = nights.inside().go()
    assert (told["code"], told["steps"]) == ("month", [])
    assert "evolve go-on" in told["said"]["en"]
    nothing_was_begun(nights)
