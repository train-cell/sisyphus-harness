"""What has to be there before a night begins (plan §10.5, §11.2, J3). Each thing that is missing is
one clear sentence, in both languages, and nobody is asked anything."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest
from harness_evolve.clock import utc_text
from harness_evolve.night import hands_in
from harness_evolve.night.book import Book
from harness_evolve.night.words import said
from harness_evolve.observe.cases import open_cases
from harness_evolve.observe.reproduce import reproduce
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.runs import asks_for, run_of, works_of
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelError
from tests.harness_evolve.night.night_support import DAY, LOST, Nights, day_after, nights, stop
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


MISSING = {
    "no_model": ("no model", "μοντέλο"),
    "not_local": ("local/big", "trust.night_dollars"),
    "no_answer": ("local/big", "δεν απαντά"),
    "not_there": ("does not have this model", "δεν έχει τώρα αυτό το"),
    "no_key": ("key set", "κλειδί"),
    "wants_key": ("names none for it", "ζητά κλειδί"),
    "no_key_there": ("an empty home without it", "άδειο σπίτι χωρίς αυτό"),
    "no_arm": ("cannot start", "άδειο σπίτι"),
    "no_critic": ("bench model", "κρίνει"),
}


@pytest.mark.parametrize("code", MISSING)
def test_what_is_missing_is_said_once_in_the_words_of_a_person(nights: Nights, code: str) -> None:
    english, greek = MISSING[code]
    nights.went_wrong()
    missing: Json = {"code": code, "model": "" if code == "no_model" else "local/big"}
    if code in ("no_arm", "no_key_there"):
        missing["why"] = "ERR_ARM_NOT_READY: it cannot start"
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
    nights.waits_until(lambda: nights.requests() >= asked + 3, "the paid model is asked", night)
    assert stop(night)[0] == 130
    [step] = nights.record()["steps"]
    assert (step["what"], step["is_paid"]) == ("prove", True)
    # Nobody knows what the attempt has cost that was cut off. The kernel has set aside more than
    # that for the whole trial, and so much is missing from what is left for the next one.
    spent = nights.inside(paid)._spent()
    known = step["cost_usd"]
    assert spent == pytest.approx(step["most_usd"] if known is None else known)
    assert step["most_usd"] > 0
    assert nights.inside(paid)._spent(made.candidate_id) == 0


def cost_a_night(
    nights: Nights, day: str, about: str, dollars: float | None, most: float = 9
) -> None:
    """A night that has spent something, as the engine writes it down."""
    book = Book(nights.desk.home, nights.desk.clock, day)
    with book.step("prove", about, is_paid=True, most_usd=most) as step:
        step |= {"result": "undecided", "cost_usd": dollars}
    book.end(said("one_a_night"))


def test_the_money_of_a_month_is_one_amount_for_all_changes_together(
    nights: Nights, tmp_path: Path
) -> None:
    """Of a change that waits, too: a home can have many of them."""
    desk = nights.desk
    desk.budget(day={"max_cost_usd": 1_000_000})
    case = using(a_case("context_loss"), SEEN)
    case = replace(case, occasions=tuple(replace(one, cost_usd=0.01) for one in case.occasions))
    made = desk.propose(case)
    assert isinstance(made, Proposal), made
    paid = nights.hand(prices=str(priced_at(tmp_path)))
    paid["arm"]["local"] = False
    asks = asks_for(desk.system, made.candidate_id)
    assert asks is not None
    works = run_of(desk.system, works_of(asks))
    assert works is not None
    whole = float(works["contract"]["caps"]["max_cost_usd"])
    assert whole > 1

    yesterday, before = day_after(-1), day_after(-2)
    desk.owner.call("flags.set", allows(whole + 1))
    # What this change itself has used is a part of its own whole trial.
    cost_a_night(nights, before, made.candidate_id, whole / 2)
    [task] = nights.inside(paid)._to_do([])
    hand = nights.inside(paid)._hand_for(task)
    assert hand is not None
    assert nights.inside(paid)._too_dear(task, hand) is None
    # And what another one has used is gone.
    cost_a_night(nights, yesterday, "cand-of-another", 2)
    told = nights.works(paid)
    assert (told["code"], told["steps"], nights.requests()) == ("too_dear", [], 0)
    assert f"{whole:.2f} dollars, and {whole - 1:.2f} of" in told["said"]["en"]
    # An attempt of it was cut off: the trial counts with all that was set aside for it.
    cost_a_night(nights, yesterday, "cand-of-another", None, most=3)
    told = nights.works(paid)
    assert (told["code"], f"{whole - 2:.2f} of" in told["said"]["en"]) == ("too_dear", True)

    # Nobody knows what a night has cost that does not read, or a step that was cut off.
    place = desk.home / "evals" / "nights" / f"{yesterday}.json"
    place.write_text("{", encoding="utf-8")
    told = nights.works(paid)
    assert (told["code"], told["steps"], nights.requests()) == ("not_read", [], 0)
    assert f"evals/nights/{yesterday}.json" in told["said"]["el"]
    place.unlink()
    with pytest.raises(KeyboardInterrupt):
        cost_a_night_that_is_cut_off(nights, yesterday)
    told = nights.works(paid)
    assert (told["code"], told["steps"], nights.requests()) == ("not_counted", [], 0)
    # A model of this computer needs none of all this.
    assert nights.inside()._too_dear(task, hands_in(nights.hands(nights.hand())).all[0]) is None


def cost_a_night_that_is_cut_off(nights: Nights, day: str) -> None:
    book = Book(nights.desk.home, nights.desk.clock, day)
    with book.step("prove", "cand-of-another", is_paid=True):
        raise KeyboardInterrupt


def five_failures(nights: Nights) -> None:
    """The owner says no to five changes of another model, one after the other."""
    desk = nights.desk
    # The rules know two lines for each of the first two.
    twice = ("wrong_tool", "wrong_project")
    for cause in (*twice, *twice, "invalid_provider_output"):
        bad = desk.propose(a_case(cause, model_id="m"))
        assert isinstance(bad, Proposal), bad
        desk.owner.call("promotion.reject", {"candidate_id": bad.candidate_id, "reason": "όχι"})
    assert desk.system.call("ability.brake", {})["everybody"]["holds"]


def test_after_too_many_failures_in_a_row_nothing_goes_on_until_the_owner_has_looked(
    nights: Nights,
) -> None:
    desk = nights.desk
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    nights.went_wrong()
    waits = desk.propose(a_case("context_loss", model_id="other"))
    assert isinstance(waits, Proposal), waits
    five_failures(nights)

    # Not the case, and not the change that waited before: a calm sentence, each night the same.
    other = nights.hand(model="local/other")
    for each in (DAY, day_after(1)):
        told = nights.works(other, nights.hand(), day=each)
        assert (told["code"], told["steps"]) == ("brake", [])
    assert "evolve release all" in told["said"]["en"]
    assert nights.requests() == 0

    desk.owner.call("ability.release_brake", {"command_id": "looked", "model": None})
    tasks = nights.inside(other, nights.hand())._to_do([])
    first = next(tasks)
    assert first.candidate is not None
    assert first.candidate["candidate_id"] == waits.candidate_id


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
    a_day = 24 * 60 * 60 * 1000
    desk.clock.advance(timedelta(days=29))
    clock.write_text(json.dumps(29 * a_day))
    before = desk.propose(a_case("wrong_project", model_id="other"))
    assert isinstance(before, Proposal), before
    desk.clock.advance(timedelta(days=3))
    clock.write_text(json.dumps(32 * a_day))
    nights.went_wrong(task=replace(LOST, ended_utc=utc_text(desk.clock.now())))
    assert len(open_cases(desk.system, desk.clock).cases) == 1
    # Nobody has asked for a trial since the month was over, so the kernel has begun no pause yet.
    assert desk.system.call("promotion.accounts", {"limit": 1})["pause"] is None
    told = nights.inside().go()
    assert (told["code"], told["steps"], nights.requests()) == ("month", [], 0)
    asked_for = a_case("wrong_tool")
    assert isinstance(desk.propose(asked_for), NoProposal)
    assert desk.system.call("promotion.accounts", {"limit": 1})["pause"] is not None

    # Neither the case nor the change that waited since before the pause.
    told = nights.inside().go()
    assert (told["code"], told["steps"]) == ("month", [])
    assert "evolve go-on" in told["said"]["en"]
    assert nights.requests() == 0

    # What the owner has asked for goes on all the same, and nothing else.
    desk.owner.call("promotion.go_on", {"cluster_id": asked_for.case_id})
    wished = desk.propose(asked_for)
    assert isinstance(wished, Proposal), wished
    [task] = nights.inside()._to_do([])
    assert task.candidate is not None
    assert task.candidate["candidate_id"] == wished.candidate_id
