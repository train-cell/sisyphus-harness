"""What the engine does next by itself, and what it leaves. Nobody types a case or a candidate."""

from __future__ import annotations

import json
import signal
from pathlib import Path

from tests.harness_evolve.night.night_support import DAY, Nights, day_after, nights
from tests.harness_evolve.observe.evolve_support import Call, Task
from tests.harness_evolve.propose.propose_support import taught

__all__ = ["nights"]


def test_a_night_without_a_case_asks_nobody_and_says_so(nights: Nights) -> None:
    told = nights.night("--look")
    assert (told["code"], told["steps"]) == ("no_case", [])
    assert told["said"]["en"].startswith("Nothing was tried")
    assert told["said"]["el"].startswith("Δεν δοκιμάστηκε")
    # Once is not again and again.
    nights.went_wrong(times=1)
    assert nights.works()["code"] == "no_case"
    assert nights.requests() == 0
    assert nights.record()["code"] == "no_case"


def test_a_short_form_that_was_not_enough_is_told_until_the_person_switches_it_off(
    nights: Nights,
) -> None:
    asked = {"phase": "filter_asked", "filter": "log", "asked": 3, "outputs": 1}
    nights.went_wrong(task=Task([Call("bash", tool_class="shell")], status=[asked]))
    nights.desk.work.switch("context.output_filters")
    told = nights.works()
    assert (told["code"], told["steps"]) == ("filter_hides", [])
    for language in ("en", "el"):
        assert "context.output_filters off --model small" in told["said"][language]
    nights.desk.work.switch("context.output_filters", False)
    assert nights.works(day=day_after(1))["code"] == "no_case"
    # No change of the harness is made of it, so no model is asked.
    assert nights.requests() == 0


def test_a_weakness_becomes_a_proposal_and_a_word_of_the_gate_without_a_person(
    nights: Nights,
) -> None:
    nights.does(cured_from=0.99)
    nights.went_wrong()
    assert nights.night("--look")["code"] == "ready"
    assert nights.requests() == 0
    assert nights.in_use() == {}

    told = nights.works()
    assert [(one["what"], one["result"]) for one in told["steps"]] == [
        ("reproduce", "shown"),
        ("propose", "proposed"),
        ("prove", "reject"),
    ]
    [shown, proposed, proven] = told["steps"]
    assert (told["night"], told["code"], proven["why"]) == (DAY, "rejected", "REJECT_NOT_FIXED")
    assert shown["cause"] == "context_loss"
    [candidate] = nights.desk.candidates()
    name = candidate["candidate"]["candidate_id"]
    assert (proposed["candidate_id"], proven["about"]) == (name, name)
    # The gate of the kernel has said it, and the record says what it took.
    decision = nights.desk.system.call("promotion.decision", {"candidate_id": name})
    assert decision["decision"] == "reject"
    assert candidate["candidate"]["status"] == "rejected"
    assert shown["tokens"] > 0 and proven["tokens"] > 100 * proven["attempts"] > 0
    assert (shown["cost_usd"], proven["cost_usd"]) == (0.0, 0.0)
    assert shown["seconds"] > 0 and proven["seconds"] > 0
    assert (proven["critic"], proven["critic_is_another"]) == ("local/other", True)
    # The store knows the part now, and no version of it is in use.
    assert nights.in_use() == {proposed["artifact_id"]: None}
    assert nights.record() == told

    # The same night begins no second one, and tomorrow this change does not come back.
    asked = nights.requests()
    again = nights.works()
    assert (again["code"], len(again["steps"])) == ("one_a_night", 3)
    assert nights.requests() == asked
    assert len(nights.desk.candidates()) == 1


def test_a_weakness_is_shown_again_with_the_parts_that_are_in_use(nights: Nights) -> None:
    """The person works with them, so one that helps already leaves nothing to show."""
    taught(nights.desk, "tests", ["Τρέξε τα τεστ στο τέλος."])
    [(name, _)] = nights.in_use().items()
    nights.went_wrong()
    night = nights.started("--hands", str(nights.hands(nights.hand())))
    nights.waits_until(lambda: nights.parts.is_file(), "the first example", night)
    night.send_signal(signal.SIGINT)
    _, problem = night.communicate(timeout=600)
    assert night.returncode == 130, problem
    assert nights.parts.read_text(encoding="utf-8").split() == [name]
    # The folder is gone, and nothing in the store has changed.
    [try_of_it] = nights.desk.home.glob("evals/cases/*/try-*/arms.json")
    [arm] = json.loads(try_of_it.read_text(encoding="utf-8"))
    assert not Path(arm["command"][5]).exists()
    assert list(nights.in_use()) == [name]
