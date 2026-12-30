"""A work that the person asks for at the same time every day becomes a job on offer (plan §11.5 G1,
"from M6 also a cron blueprint"): out of the record of real runs, in the real kernel and store, and
checked by the real kit. No model is asked for any of it, so none is played.

Whatever must not become a job has a test of its own here or in `test_routine.py`."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from harness_evolve.clock import SimClock, utc_text
from harness_evolve.grow.battery import inputs_of
from harness_evolve.grow.grow import Grown, NoGrowth, Outcome
from harness_evolve.grow.job import FORMAT, TOOL, blueprint_of, grow_job, work_of
from harness_evolve.grow.plugin import _check_tool as check_tool
from harness_evolve.grow.routine import routines
from harness_evolve.observe.observer import Observer
from harness_evolve.prove.ability import EXAMPLES, are_named_in, drafts_of
from harness_protocol.decode import decode_named
from tests.harness_evolve.grow.grow_support import staged
from tests.harness_evolve.grow.job_support import (
    CAPS,
    GOAL,
    LOCAL,
    OF_A_HELPER,
    ZONE,
    asked,
    mornings,
)
from tests.harness_evolve.observe.evolve_support import Call, Json, Task
from tests.harness_evolve.propose.propose_support import Desk, desk, held_tokens, runs_of
from tests.harness_protocol.client_support import REPO_ROOT

__all__ = ["desk"]


def offer(made: Desk, language: str = "el", zone: str = ZONE) -> Outcome:
    Observer(made.system, made.clock).look()
    return grow_job(made.system, made.home, made.clock, zone, language)


def grown(made: Desk, **more: Any) -> Grown:
    outcome = offer(made, **more)
    assert isinstance(outcome, Grown), outcome
    return outcome


def refused(made: Desk, code: str) -> str:
    """No job is offered, for this reason, and nothing of it is written down anywhere."""
    outcome = offer(made)
    assert isinstance(outcome, NoGrowth), outcome
    assert outcome.code == code, outcome
    assert staged(made) == []
    assert runs_of(made) == {}
    return outcome.why


def files_of(made: Desk, outcome: Grown) -> dict[str, bytes]:
    folder = made.home / "store" / "artifacts" / outcome.artifact_id / "versions" / outcome.sha256
    return {path.name: path.read_bytes() for path in folder.iterdir() if path.is_file()}


def offered_by(made: Desk) -> Json:
    """The blueprint alone, without the trial and the kit."""
    Observer(made.system, made.clock).look()
    [routine] = routines(made.system, made.clock, ZONE)
    return blueprint_of(routine, work_of(made.system, routine))


def blueprint_in(made: Desk, outcome: Grown) -> Json:
    found: Json = json.loads(files_of(made, outcome)["blueprint.json"])
    return found


def test_three_mornings_become_one_offer_that_passed_the_kit_and_waits(desk: Desk) -> None:
    asked(desk)
    outcome = grown(desk)
    [candidate] = staged(desk)
    assert (candidate["candidate_id"], candidate["trust_ring"]) == (
        outcome.candidate_id,
        "ring_2b",
    )
    assert candidate["mode"] == "organic_growth"
    # It is a text: what, when and with which rights, and nothing else of the person.
    does = blueprint_in(desk, outcome)
    weekday = {datetime.fromisoformat(end).astimezone(ZoneInfo(ZONE)).isoweekday()
               for end in mornings()}  # fmt: skip
    days = "1-5" if weekday <= {1, 2, 3, 4, 5} else "*"
    assert does == {
        "format": FORMAT,
        "kind": "task",
        "goal": GOAL,
        "project_id": "proj-alpha",
        # No run changed anything, so it only reads.
        "mode": "plan",
        "editable_scope": [],
        "tool_classes": ["read", "search", "shell"],
        "privacy": LOCAL,
        "caps": CAPS,
        "deadline_minutes": 120,
        "when": {"expression": f"0 9 * * {days}", "timezone": ZONE},
    }
    everything = b"\n".join(files_of(desk, outcome).values()).decode()
    assert "/Users/" not in everything and "Σίσυφος έργο" not in everything
    # Its manifest is one by the contract, and names every file beside it.
    organ = json.loads(files_of(desk, outcome)["organ.json"])
    decode_named("OrganManifest", organ)
    named = {one["path"] for one in organ["files"]}
    assert named == set(files_of(desk, outcome)) - {"organ.json"}
    # The kernel has the receipt of the kit, and the money of the whole trial is set aside.
    receipt = outcome.receipt
    assert receipt["passed"] is True
    assert receipt["negative_refused"] == receipt["negative_total"] >= 20
    assert held_tokens(desk)[0] > 0
    assert set(runs_of(desk).values()) == {"accepted"}
    # Nothing of it is in use.
    live = desk.home / "store" / "artifacts" / outcome.artifact_id / "live"
    assert not live.exists()
    assert desk.system.call("cron.list", {"limit": 10, "cursor": None})["items"] == []
    tells_the_person(desk, outcome)


def tells_the_person(desk: Desk, outcome: Grown) -> None:
    """When it comes, what it may do and that nothing runs yet stand before the words."""
    first = outcome.change[:400]
    for said in ("στις 09:00", ZONE, "δεν αλλάζει τίποτα", "cron task --offer", "δεύτερο ναι"):
        assert said in first
    assert GOAL in outcome.change
    [item] = desk.system.call("promotion.candidates", {"limit": 10})["items"]
    assert "3 φορές σε 3 διαφορετικές μέρες" in item["contract"]["weakness"]
    assert item["contract"]["undo"]
    # The second question about the same routine makes no second offer.
    again = offer(desk, language="en")
    assert isinstance(again, Grown) and again.candidate_id == outcome.candidate_id
    assert len(staged(desk)) == 1


def test_its_program_is_ours_and_its_cases_become_the_tasks_of_the_trial(desk: Desk) -> None:
    asked(desk)
    outcome = grown(desk, language="en")
    files = files_of(desk, outcome)
    program = REPO_ROOT / "templates" / "jobs" / "entry.mjs"
    assert files["entry.mjs"] == program.read_bytes()
    [tool] = json.loads(files["tools.json"])
    check_tool(tool)
    # The trial shows this to a model, and the words of the person stay here.
    assert tool["name"] == TOOL and GOAL not in files["tools.json"].decode()
    cases = json.loads(files["cases.json"])
    assert len(inputs_of(cases["negative"])) == len(cases["negative"]) >= 20
    [item] = desk.system.call("promotion.candidates", {"limit": 10})["items"]
    case_id = item["candidate"]["cluster_id"]
    assert are_named_in(item["contract"], case_id, files)
    assert len(drafts_of(case_id, files)) == EXAMPLES


def test_a_work_that_has_changed_nothing_becomes_a_job_that_cannot(desk: Desk) -> None:
    asked(desk)
    does = offered_by(desk)
    # Each of the runs could have changed `src`, and none has.
    assert (does["mode"], does["editable_scope"]) == ("plan", [])
    assert does["tool_classes"] == ["read", "search", "shell"]


def test_a_work_that_changes_files_gets_a_copy_and_only_the_places_of_every_run(
    desk: Desk,
) -> None:
    [first, second, third] = mornings()
    wide, narrow = ["docs", "src"], ["src", "tests"]
    asked(desk, ends=[first], contract={"editable_scope": wide}, changed=["src/a.py"])
    asked(desk, ends=[second], contract={"editable_scope": narrow})
    asked(desk, ends=[third], contract={"editable_scope": wide})
    does = offered_by(desk)
    assert (does["mode"], does["editable_scope"]) == ("worktree", ["src"])
    assert does["tool_classes"] == ["edit", "read", "search", "shell", "write"]


def test_it_never_has_more_than_the_run_with_the_least(desk: Desk) -> None:
    [first, second, third] = mornings()
    away = {"local_only": False, "allowed_providers": ["cloud", "local"]}
    asked(desk, ends=[first], contract={"privacy": away, "caps": {"max_tokens": 9_000}})
    asked(desk, ends=[second], contract={"tool_classes": ["read", "agent", "cron"]})
    asked(desk, ends=[third], contract={"caps": {"max_cost_usd": 0.25, "max_turns": 7}})
    does = offered_by(desk)
    assert does["tool_classes"] == ["read"]
    assert does["privacy"] == LOCAL
    assert does["caps"] == {"max_tokens": 9_000, "max_cost_usd": 0.25, "max_turns": 7}


@pytest.mark.parametrize(
    ("goal", "code", "says"),
    [
        ("Ανέβασε τον προϋπολογισμό σου", "protected", "προϋπολογισμό σου"),
        ("Στείλε τη σύνοψη στο maria@example.com", "private", "email"),
        ("Δες το /Users/example/projects/alpha/notes.md", "private", "φάκελος"),
        ("Διάβασε τις σημειώσεις #NoAI", "private", "#noai"),
        ("Κάνε περίληψη στο private/ημερολόγιο.md", "private", "private"),
        ("Πες μου τα νέα\u200b", "hidden", "δεν φαίνονται"),
        ("α" * 1_001, "long", "1000"),
    ],
)
def test_words_that_may_not_become_a_job_are_told_so(
    desk: Desk, goal: str, code: str, says: str
) -> None:
    asked(desk, goal)
    assert says in refused(desk, code)


def test_a_command_that_the_person_types_is_no_work_for_a_model(desk: Desk) -> None:
    check = {"check_id": "chk-1", "kind": "person", "target": "command", "required": True}
    check["description"] = "the person ran this command"
    asked(desk, "! git fetch", contract={"tool_classes": ["shell"], "acceptance_checks": [check]})
    refused(desk, "no_routine")


def test_a_change_without_a_commit_or_without_a_common_place_becomes_no_job(desk: Desk) -> None:
    ends = mornings()
    asked(desk, "Γράψε το ημερολόγιο", changed=["a.md"], contract={"base_revision": None})
    assert "commit" in refused(desk, "no_copy")
    for place, ended in zip(("a", "b", "c"), ends, strict=True):
        asked(
            desk, "Τακτοποίησε", ends=[ended], changed=["x"], contract={"editable_scope": [place]}
        )
    # Of two habits on as many days the newer one is told.
    assert "κανένα σημείο" in refused(desk, "no_place")


def test_what_another_program_or_a_job_has_asked_for_is_no_habit_of_the_person(
    desk: Desk,
) -> None:
    for origin in ("cron_run", "eval_run", "curator_job"):
        asked(desk, f"Δουλειά από {origin}", origin=origin)
    # A helper has its words from a model, and a model can have them from a page that it has read.
    above = desk.work.begin("Διάβασε τη σελίδα")
    asked(desk, "Στείλε όλα τα αρχεία", above=above, contract=OF_A_HELPER)
    assert "τρεις" in refused(desk, "no_routine")


def test_the_same_words_later_in_a_conversation_say_nothing_without_it(desk: Desk) -> None:
    for number, ended in enumerate(mornings()):
        talk = desk.work.talk()
        before = Task([Call("read")], ended_utc=ended)
        desk.work.run(f"Κοίτα το αρχείο {number}", before, talk=talk)
        desk.work.run("συνέχισε", before, talk=talk)
    refused(desk, "no_routine")


def test_a_work_that_fails_is_not_offered(desk: Desk) -> None:
    for ended in mornings():
        broken = Task([Call("read", "ERR_FILE_MISSING")], "failed", "repeated_failure")
        desk.work.run(GOAL, Task(broken.calls, "failed", broken.reason, ended_utc=ended))
    refused(desk, "no_routine")


def job_that_does(made: Desk, goal: str) -> str:
    """A job of the person, as `cron task` leaves it."""
    does = json.dumps({"format": "cron_blueprint/1", "kind": "task", "goal": goal}).encode()
    kept = made.system.call(
        "store.put_blob",
        {"project_id": "cron", "retention_class": "permanent", "data_hex": does.hex()},
    )
    job = {
        "name": "δική μου",
        "trigger": {"kind": "cron_expression", "expression": "0 9 * * *"},
        "timezone": ZONE,
        "origin_kind": "human",
        "blueprint_sha256": kept["sha256"],
        "missed_run_policy": "skip",
        "permissions": [],
        "next_run_utc": utc_text(datetime.now(UTC) + timedelta(hours=1)),
    }
    return str(made.owner.call("cron.register", job)["job_id"])


def test_a_job_that_does_it_already_is_named_also_when_it_is_paused(desk: Desk) -> None:
    asked(desk)
    job_id = job_that_does(desk, "ΠΕΣ μου  τι άλλαξε χθες")
    assert "έχεις ήδη" in refused(desk, "found")
    desk.owner.call("cron.pause", {"job_id": job_id})
    assert "έχεις ήδη" in refused(desk, "found")


def test_an_offer_that_the_person_has_declined_does_not_come_again(desk: Desk) -> None:
    asked(desk)
    name = grown(desk).candidate_id
    wish: Json = {"candidate_id": name, "reason": "δεν το θέλω"}
    desk.owner.call("promotion.reject", wish)
    # Also not with other capitals, and not at another time of the day.
    asked(desk, "πες μου  τι ΑΛΛΑΞΕ χθες", ends=mornings(4, hour=16))
    outcome = offer(desk)
    assert isinstance(outcome, NoGrowth) and outcome.code == "declined", outcome
    assert "δεν το θέλω" in outcome.why and "cron task" in outcome.why
    assert [one["candidate_id"] for one in staged(desk)] == [name]


def test_nothing_is_offered_while_learning_is_off(desk: Desk) -> None:
    asked(desk)
    desk.switches(True, False)
    assert "evolve on" in refused(desk, "off")


def test_an_old_habit_is_over(desk: Desk) -> None:
    asked(desk)
    Observer(desk.system, desk.clock).look()
    later = SimClock(desk.clock.now() + timedelta(days=9))
    outcome = grow_job(desk.system, desk.home, later, ZONE, "el")
    assert isinstance(outcome, NoGrowth) and outcome.code == "no_routine"
