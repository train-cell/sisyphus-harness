"""What the owner has said counts in the middle of a night too: the dollars with everything that is
paid, a yes that is taken back, and the big switch. And what the owner reads in the morning is true:
also of a night that was cut, that failed, that came twice or that cost money."""

from __future__ import annotations

import json
import re
import signal
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.night import hands_in
from harness_evolve.night.book import FOLDER, Book
from harness_evolve.night.night import _Asked
from harness_evolve.night.words import said
from harness_evolve.observe.reproduce import reproduce
from harness_evolve.propose import Proposal
from harness_evolve.propose.runs import purse_for
from harness_memory.distill.purse import Need
from tests.harness_evolve.night.night_support import DAY, LOST, Nights, day_after, nights, stop
from tests.harness_evolve.night.test_night_missing import (
    allows,
    five_failures,
    nothing_was_begun,
    priced_at,
)
from tests.harness_evolve.night.test_night_turn import shown_and_proposed, status_of, with_words
from tests.harness_evolve.observe.evolve_support import Call, Json, Task
from tests.harness_evolve.propose.propose_support import a_case, using
from tests.harness_evolve.prove.prove_support import SEEN, attempts_in
from tests.harness_evolve.rollout.rollout_support import SETTING

__all__ = ["nights"]


def paid(nights: Nights, **members: object) -> Json:
    """The arm of a model that costs money, with prices as the lasting program writes them down."""
    place = priced_at(nights.folder)
    table = json.loads(place.read_text("utf-8"))
    table["prices"]["local/small"]["writes_billed_as_input"] = True
    place.write_text(json.dumps(table), encoding="utf-8")
    hand = nights.hand(prices=str(place), **members)
    hand["arm"]["local"] = False
    return hand


def judged_for(nights: Nights, dollars: float | None, *command: str) -> Json:
    """One question to this critic costs so much at most."""
    words = [*(command or ("/usr/bin/true",))]
    return {"command": words, "model": "far/judge", "most_usd": dollars}


def dear_proposal(nights: Nights) -> str:
    """A change that waits, for a weakness that was seen in runs whose cost is known."""
    desk = nights.desk
    # The kernel gives a trial no dollars either while the person has set no limit for a day.
    desk.budget(day={"max_cost_usd": 1_000_000})
    case = using(a_case("context_loss"), SEEN)
    case = replace(case, occasions=tuple(replace(one, cost_usd=0.01) for one in case.occasions))
    desk.saw(case)
    (nights.folder / "now").mkdir()
    arm = nights.hand()["arm"]
    now = str(nights.folder / "now")
    arm["command"] = [now if one == "{part}" else one for one in arm["command"]]
    made = desk.proposer().propose(case, reproduce(desk.system, desk.home, case, arm))
    assert isinstance(made, Proposal), made
    return made.candidate_id


def at_once(nights: Nights, *hands: Json, day: str = DAY) -> Json:
    """A night that has to end before it asks anybody. One that asks is stopped here, and does not
    make its whole proof first."""
    asked = nights.requests()
    night = nights.started("--hands", str(nights.hands(*hands)), day=day)

    def is_seen() -> bool:
        return night.poll() is not None or nights.requests() > asked

    nights.waits_until(is_seen, "the end of the night")
    if nights.requests() > asked:
        stop(night)
        raise AssertionError(f"it has asked a model: {nights.record()}")
    out, problem = night.communicate(timeout=600)
    assert night.returncode == 0, problem
    found: Json = json.loads(out)
    return found


def ends_soon(nights: Nights, night: subprocess.Popen[str], what: str) -> str:
    """It asks at most a few more times, and then it is over."""
    asked = nights.requests()

    def is_seen() -> bool:
        return night.poll() is not None or nights.requests() >= asked + 5

    nights.waits_until(is_seen, what)
    assert night.poll() is not None, f"it goes on after {what}"
    _, problem = night.communicate(timeout=600)
    return problem


# ---------- the dollars ----------


def test_a_record_of_this_night_that_does_not_read_stays_a_reason_against_a_paid_model(
    nights: Nights,
) -> None:
    """The night writes down why it does nothing, and with that the damaged record was gone: a look
    later nobody knew any more that something was spent."""
    dear_proposal(nights)
    nights.desk.owner.call("flags.set", allows(1_000_000))
    asked = nights.requests()
    place = nights.desk.home / FOLDER / f"{DAY}.json"
    place.parent.mkdir(parents=True, exist_ok=True)
    place.write_text('{"format": "night/1", "steps": [{"what": "pro', encoding="utf-8")
    for day in (DAY, DAY, day_after(1)):
        told = at_once(nights, paid(nights), day=day)
        assert (told["code"], told["steps"], nights.requests()) == ("not_read", [], asked)
    # What was in it is still there, for a person who wants to look.
    kept = [one.read_text("utf-8") for one in place.parent.glob("*.json")]
    assert any(text.endswith('"what": "pro') for text in kept)


@pytest.mark.parametrize("step", ["prove", {"what": "prove", "about": "cand-1", "cost_usd": "2"}])
def test_a_record_whose_steps_are_no_steps_does_not_read_either(
    nights: Nights, step: object
) -> None:
    dear_proposal(nights)
    nights.desk.owner.call("flags.set", allows(1_000_000))
    asked = nights.requests()
    place = nights.desk.home / FOLDER / f"{day_after(-1)}.json"
    place.parent.mkdir(parents=True, exist_ok=True)
    place.write_text(json.dumps({"format": "night/1", "steps": [step]}), encoding="utf-8")
    told = at_once(nights, paid(nights))
    assert (told["code"], told["steps"], nights.requests()) == ("not_read", [], asked)


def test_a_critic_that_costs_money_counts_also_when_the_model_that_works_is_free(
    nights: Nights,
) -> None:
    nights.went_wrong()
    hand = nights.hand(critic=judged_for(nights, 1.0))
    told = at_once(nights, hand)
    assert (told["code"], told["steps"]) == ("not_local", [])
    assert "far/judge" in told["said"]["en"]
    # It can be asked twice in one proof.
    nights.desk.owner.call("flags.set", allows(1.5))
    told = at_once(nights, hand)
    assert (told["code"], "2.00 dollars, and 1.50 of" in told["said"]["en"]) == ("too_dear", True)
    nothing_was_begun(nights)

    nights.desk.owner.call("flags.set", allows(3))
    [task] = nights.inside(hand)._to_do([])
    one = nights.inside(hand)._hand_for(task)
    assert one is not None
    assert nights.inside(hand)._too_dear(task, one) is None
    # What it was asked last night is gone from the month, whatever became of that proof.
    book = Book(nights.desk.home, nights.desk.clock, day_after(-1))
    with book.step("prove", "cand-of-another", is_paid=False, most_usd=None) as step:
        step |= {"result": "defer", "cost_usd": 0.0}
        book.counts_critic(1.5)
    told = at_once(nights, hand)
    assert (told["code"], "1.50 of" in told["said"]["en"]) == ("too_dear", True)
    # A critic of this computer needs none of all this.
    assert nights.inside()._too_dear(task, nights.inside()._hands.all[0]) is None


def test_the_dollars_of_the_critic_are_written_down_before_it_is_asked(nights: Nights) -> None:
    """A computer that loses its power in the middle of the question has spent them."""
    seen = nights.folder / "seen.json"
    record = nights.desk.home / FOLDER / f"{DAY}.json"
    copies = ("/bin/sh", "-c", f'cp "{record}" "{seen}"')
    night = nights.inside(nights.hand(critic=judged_for(nights, 0.25, *copies)))
    [hand] = night._hands.all
    with night._book.step("prove", "cand-1", is_paid=False, most_usd=None) as step:
        for _ in range(2):
            assert _Asked(nights.desk.home, hand, night._book).look("cand-1", "plan-1") == ""
        step["result"] = "defer"
    [at_the_second] = json.loads(seen.read_text("utf-8"))["steps"]
    assert at_the_second["critic_most_usd"] == 0.5
    assert nights.inside()._spent() == 0.5
    # Also for the proof itself: the amount of its whole trial has no critic in it.
    assert nights.inside()._spent("cand-1") == 0.5


def went_wrong_for_money(nights: Nights, dollars: float) -> None:
    """Two conversations that ended badly, and the kernel has counted what each of them has cost."""
    work = nights.desk.work
    for number in range(2):
        run_id = work.begin(f"δουλειά {number}")
        purse = purse_for(nights.desk.system, run_id, "local", "small")
        assert purse.set_aside(f"{run_id}.answer", Need(2_000, dollars)) == ""
        purse.settle(f"{run_id}.answer", 2_000, dollars)
        work.does(run_id, LOST)
    work.look()


def test_what_showing_the_weakness_has_cost_counts_before_the_trial_begins(nights: Nights) -> None:
    nights.desk.budget(day={"max_cost_usd": 1_000_000})
    went_wrong_for_money(nights, 0.01)
    nights.desk.owner.call("flags.set", allows(0.01))
    told = at_once(nights, paid(nights))
    found = re.search(r"can cost ([0-9.]+) dollars", told["said"]["en"])
    assert found is not None, told
    # The whole trial fits to the cent, and the examples before it cost something too.
    whole = float(found[1])
    nights.desk.owner.call("flags.set", allows(whole + 0.005))
    night = nights.started("--hands", str(nights.hands(paid(nights))))

    def is_seen() -> bool:
        return night.poll() is not None or nights.attempts() >= 1

    nights.waits_until(is_seen, "the end of the night")
    told = nights.record()
    amounts = [(one["what"], one["cost_usd"]) for one in told["steps"]]
    assert [what for what, _ in amounts] == ["reproduce", "propose"], amounts
    assert amounts[0][1] > 0.005
    assert told["code"] == "too_dear"


def test_a_paid_night_killed_while_it_shows_the_weakness_leaves_an_amount_behind(
    nights: Nights,
) -> None:
    """A computer that loses its power while the weakness is shown again has spent what the
    attempts in the middle have cost, and nobody can count them. The amount that the showing may
    cost is written down before it begins, so the next night still counts it, and nothing that costs
    money is stopped for 30 days."""
    # Without a proposal yet: a night with a proposal goes on to its proof, and shows nothing again.
    nights.desk.budget(day={"max_cost_usd": 1_000_000})
    went_wrong_for_money(nights, 0.01)
    nights.desk.owner.call("flags.set", allows(1_000_000))
    night = nights.started("--hands", str(nights.hands(paid(nights))))
    nights.waits_until(lambda: _is_showing(nights), "the paid weakness is shown again", night)
    stop(night, signal.SIGKILL)
    # What the cut night has spent is not known, and the next night must not count it as nothing.
    counted = nights.inside()._spent()
    assert isinstance(counted, float), counted
    assert counted > 0


def _is_showing(nights: Nights) -> bool:
    """Whether the record of this night has a step that shows the weakness and has no end yet."""
    try:
        told = json.loads((nights.desk.home / FOLDER / f"{DAY}.json").read_text("utf-8"))
    except (OSError, ValueError):
        # intentionally ignored: the record is written while it is read, and the next look finds it
        return False
    return any(one["what"] == "reproduce" and one["result"] is None for one in told["steps"])


def test_a_yes_that_is_taken_back_in_the_middle_ends_the_paid_proof(nights: Nights) -> None:
    dear_proposal(nights)
    nights.desk.owner.call("flags.set", allows(1_000_000))
    asked = nights.requests()
    night = nights.started("--hands", str(nights.hands(paid(nights))))
    nights.waits_until(lambda: nights.requests() >= asked + 3, "the paid model is asked", night)
    nights.desk.owner.call("flags.set", allows(0))
    problem = ends_soon(nights, night, "the no of the owner")
    assert "ERR_PAUSED" in problem and "trust.night_dollars" in problem, problem
    told = nights.record()
    assert (told["code"], told["steps"][-1]["result"]) == ("goes_on", "stopped")
    # The sentence says what it has cost.
    assert " dollars" in told["said"]["en"] and " δολάρια" in told["said"]["el"]


def test_the_big_switch_in_the_middle_ends_the_night_and_no_other_weakness_is_tried(
    nights: Nights,
) -> None:
    waits = shown_and_proposed(nights)
    nights.went_wrong(task=Task([Call("edit", "ERR_EDIT_NO_MATCH")], "failed", "repeated_failure"))
    [first, second] = nights.inside()._to_do([])
    assert (first.candidate is not None, second.case is not None) == (True, True)
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    nights.waits_until(lambda: nights.attempts() >= 1, "the proof", night)
    nights.desk.switches(False, False)
    ends_soon(nights, night, "the big switch")
    told = nights.record()
    assert [one["about"] for one in told["steps"]] == [waits.candidate_id]
    assert told["code"] == "switched_off"
    assert "Nothing was tried" not in told["said"]["en"]


def test_too_many_failures_in_the_middle_end_the_proof_that_nobody_may_follow(
    nights: Nights,
) -> None:
    waits = shown_and_proposed(nights)
    nights.desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    nights.waits_until(lambda: nights.attempts() >= 1, "the proof", night)
    five_failures(nights)
    problem = ends_soon(nights, night, "the brake")
    assert "ERR_PAUSED" in problem and "failed in a row" in problem, problem
    told = nights.record()
    assert [one["about"] for one in told["steps"]] == [waits.candidate_id]
    # It goes on where it was, once the owner has looked.
    assert (told["code"], told["steps"][-1]["result"]) == ("goes_on", "stopped")


def test_a_server_that_answers_everybody_with_an_error_stops_the_proof_after_three_attempts(
    nights: Nights,
) -> None:
    """Its port is open, so nobody saw it, and every attempt of the night was lost to it. Three in a
    row are attempts of the old version too, so it is not the change that breaks them."""
    shown_and_proposed(nights)
    given = ("--hands", str(nights.hands(nights.hand())))
    night = nights.started(*given)
    trials = nights.desk.home / "evals" / "trials"
    # Before it the old version alone shows what each task needs.
    nights.waits_until(
        lambda: any(map(repairs, trials.glob("*"))),
        "the turns of both versions",
        night,
    )
    broken = nights.folder / "broken"
    broken.touch()
    problem = ends_soon(nights, night, "the errors of the server")
    assert "ERR_PAUSED" in problem and "errors" in problem, problem
    assert lost_to_it(nights) == 3
    # As long as it is so, a later look loses one attempt and not the rest of the night.
    problem = ends_soon(nights, nights.started(*given), "one more error")
    assert ("ERR_PAUSED" in problem, lost_to_it(nights)) == (True, 4), problem

    broken.unlink()
    made = nights.attempts()
    night = nights.started(*given)
    nights.waits_until(lambda: nights.attempts() >= made + 5, "the proof goes on", night)
    stop(night)


def test_a_server_that_breaks_after_the_first_attempt_pauses_the_proof(
    nights: Nights,
) -> None:
    """The server answers the first attempt, and then it answers everybody with an error before the
    old version alone has been measured. Those losses are attempts of the old version too, so three
    in a row pause the proof, and no trial ends with a verdict about lost attempts."""
    shown_and_proposed(nights)
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    nights.waits_until(lambda: nights.attempts() >= 1, "the first attempt", night)
    (nights.folder / "broken").touch()
    problem = ends_soon(nights, night, "the errors after the first attempt")
    assert "ERR_PAUSED" in problem and "errors" in problem, problem
    assert lost_to_it(nights) >= 3
    (nights.folder / "broken").unlink()


def repairs(trial: Path) -> bool:
    """Whether the versions take turns on the examples of the weakness already."""
    return any('"end"' in one.read_text("utf-8") for one in trial.glob("repair-*/attempts.jsonl"))


def lost_to_it(nights: Nights) -> int:
    trials = nights.desk.home / "evals" / "trials"
    ends = [one for folder in trials.glob("*") for one in attempts_in(folder)]
    return len([one for one in ends if "ERR_EXIT: exit code 6" in one["incidents"]])


# ---------- the sentences ----------


def test_a_proof_that_cannot_go_on_does_not_say_that_it_goes_on(nights: Nights) -> None:
    # Nobody has shown its weakness, so its proof has no examples.
    made = nights.desk.propose(a_case("wrong_tool"))
    assert isinstance(made, Proposal), made
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    _, problem = night.communicate(timeout=600)
    assert (night.returncode, "ERR_CASE" in problem) == (1, True), problem
    told = nights.record()
    [step] = told["steps"]
    assert (told["code"], step["result"], step["why"]) == ("failed", "failed", "ERR_CASE")
    assert "ERR_CASE" in told["said"]["en"] and "ERR_CASE" in told["said"]["el"]
    assert "goes on" not in told["said"]["en"]


def tried_already(
    nights: Nights, code: str, result: str, name: str = "cand-1", *, is_over: bool = True
) -> Json:
    """The record of a night that has worked for hours. `is_over`: it has come to its end."""
    book = Book(nights.desk.home, nights.desk.clock, DAY)
    with book.step("prove", name, artifact_id="context.x", attempts=40) as step:
        step |= {"result": result, "tokens": 9_000, "cost_usd": 0.0}
    facts = {"part": "context.x", "used": ("40 attempts", "40 δοκιμές"), "change": name}
    if not is_over:
        book.leaves(said(code, **facts))
        return book.told
    return book.end(said(code, **facts))


def test_a_night_that_has_tried_something_never_says_that_nothing_was_tried(
    nights: Nights,
) -> None:
    tried_already(nights, "goes_on", "stopped")
    nights.went_wrong()
    missing: Json = {"code": "no_answer", "model": "local/small"}
    told = nights.night("--hands", str(nights.hands(without=(missing,))))
    assert (told["code"], len(told["steps"])) == ("no_answer", 1)
    assert told["said"]["en"].startswith("Nothing more was tried")
    assert told["said"]["el"].startswith("Δεν δοκιμάστηκε τίποτα άλλο")


def test_a_second_look_in_the_same_night_leaves_the_result_that_waits_for_the_person(
    nights: Nights,
) -> None:
    before = tried_already(nights, "accepted", "accept")
    for told in (nights.night("--look"), at_once(nights, nights.hand())):
        assert told["code"] == "one_a_night"
    assert nights.record() == before
    assert "waits for your yes" in nights.record()["said"]["en"]


def test_a_kill_between_the_word_of_the_gate_and_its_sentence_loses_no_yes_that_waits(
    nights: Nights,
) -> None:
    desk = nights.desk
    made = desk.propose(a_case("context_loss"), artifact_id=SETTING)
    assert isinstance(made, Proposal), made
    with_words(desk).decided(made)
    # So much stands there when the program is killed right after the last word of the gate.
    tried_already(nights, "goes_on", "accept", made.candidate_id, is_over=False)
    assert at_once(nights, nights.hand())["code"] == "one_a_night"
    kept = nights.record()
    assert (kept["code"], len(kept["steps"])) == ("accepted", 1)
    assert kept["ended_utc"] is not None
    assert status_of(desk, made.candidate_id)["status"] == "awaiting_approval"
    assert nights.in_use() == {SETTING: None}


def test_a_change_that_the_kernel_has_no_more_does_not_break_the_night(nights: Nights) -> None:
    """After the way back to an older state of the home the record can name one that is gone."""
    tried_already(nights, "goes_on", "accept", "cand-that-is-gone", is_over=False)
    assert at_once(nights, nights.hand())["code"] == "one_a_night"
    kept = nights.record()
    assert kept["ended_utc"] is not None
    # Nothing is said about a change that nobody can look at.
    assert (kept["code"], "yes" in kept["said"]["en"]) == ("one_a_night", False)


@pytest.mark.parametrize("most", [None, -1, float("nan"), "1"])
def test_hands_that_do_not_say_what_the_critic_may_cost_are_no_hands(
    nights: Nights, most: object
) -> None:
    critic = {"command": ["/usr/bin/true"], "model": "far/judge"}
    given = critic if most is None else {**critic, "most_usd": most}
    with pytest.raises(EvolveFailure, match="ERR_HANDS"):
        hands_in(nights.hands(nights.hand(critic=given)))


def test_a_weakness_of_a_model_that_is_left_out_says_which_one_and_why(nights: Nights) -> None:
    nights.went_wrong()
    other = nights.hand(model="local/other")
    missing: Json = {"code": "not_local", "model": "local/small"}
    told = nights.night("--hands", str(nights.hands(other, without=(missing,))))
    assert (told["code"], "local/small" in told["said"]["en"]) == ("not_local", True)
    told = at_once(nights, other)
    assert (told["code"], "local/small" in told["said"]["el"]) == ("other_model", True)
    # Two of them are no two weaknesses that were looked at: one is a change that waits.
    made = nights.desk.propose(a_case("wrong_tool", model_id="gone"))
    assert isinstance(made, Proposal), made
    told = at_once(nights, other)
    assert told["code"] == "nothing_came"
    assert "2 weaknesses were looked at" not in told["said"]["en"]
    assert nights.requests() == 0
