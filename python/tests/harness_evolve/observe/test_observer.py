"""What the observer reads from a real kernel, and what it leaves there (plan §10.1, H10)."""

from __future__ import annotations

import random
import re
from collections import Counter
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest
from harness_evolve.observe import Case, rises
from harness_protocol.rules import SAFE_MAX
from tests.harness_evolve.observe.evolve_support import (
    LONG_AGO,
    MISSED,
    PROJECT,
    Call,
    Json,
    Task,
    Work,
    hashed,
    used,
)

SECRET = "Ο κωδικός μου είναι ήλιος 77"
PYTHON_FOLDER = Path(__file__).resolve().parents[3]


def test_a_failed_task_leaves_its_cause_and_the_numbers(work: Work) -> None:
    run_id = work.run("Διόρθωσε το a.txt", MISSED)
    look = work.look()
    assert (look.is_on, look.runs, look.failed, look.causes) == (True, 1, 1, {"missing_input": 1})
    [end, step] = work.told()
    assert (end["kind"], end["failure_class"], end["origin_id"], end["project_id"]) == (
        "task_fail",
        "missing_input",
        "user",
        PROJECT,
    )
    assert (end["model_id"], end["provider_id"]) == ("small", "local")
    facts = end["metadata"]
    assert facts == facts | {
        "run_id": run_id,
        "task_id": run_id,
        "at": "read",
        "code": "ERR_FILE_MISSING",
        "state_reason": "repeated_failure",
        "task_class": "bug_fix",
        "language": "el",
        "project_type": "python",
        "turns": 1,
        "tokens": 1_000,
        "is_own_fault": False,
        # Nobody knows the price. That is not zero.
        "cost_usd": None,
    }
    assert (step["kind"], step["failure_class"]) == ("tool_error", "missing_input")
    assert (step["metadata"]["tool"], step["metadata"]["times"]) == ("read", 1)


def test_the_accounts_of_the_plugins_know_what_real_work_has_used(work: Work) -> None:
    # A name that sounds like a credential is a name.
    rotates, dates = "skill.api-key-rotation", "skill.greek-dates"
    work.run("Άλλαξε το κλειδί", Task(used=used({rotates: 210}, dates)))
    work.run("Τι μέρα είναι;", replace(MISSED, used=used({rotates: 190, dates: None})))
    lead = work.begin("Φτιάξε και τα δύο")
    work.does(work.begin("Το ένα", above=lead), Task(used=used({dates: 40})))
    work.does(lead, Task(used=used({}, dates)))
    # Nothing of a trial counts, and who says nothing has not said that a part was idle.
    work.run("Δοκίμασε", Task(used=used({rotates: 1})), origin="eval_run")
    work.run("Καλημέρα", Task())
    assert work.look().runs == 6
    ends = [event for event in work.told() if event["kind"] in ("task_done", "task_fail")]
    organs = [end["metadata"].get("organs") for end in ends]
    assert [one and (one["used"], one["offered"]) for one in organs] == [
        ([{"part_id": rotates, "tokens": 210}], [dates]),
        ([{"part_id": rotates, "tokens": 190}, {"part_id": dates, "tokens": None}], []),
        ([{"part_id": dates, "tokens": 40}], []),
        None,
    ]
    since: Json = {"since_utc": LONG_AGO}
    accounts = {one["organ_id"]: one for one in work.lab.system.call("ledger.organ_usage", since)}
    assert {
        organ: (one["uses"], one["offered"], one["errors"], one["avg_prompt_tokens"])
        for organ, one in accounts.items()
    } == {rotates: (2, 2, 1, 200), dates: (2, 3, 1, 40)}


def test_a_task_that_went_well_tells_what_slowed_it(work: Work) -> None:
    calls = [Call("edit", "ERR_EDIT_NO_MATCH", "edit"), Call("edit", None, "edit")]
    status = [
        {"phase": "retry", "turn": 1, "reason": "provider_timeout", "wait_ms": 5},
        {"phase": "context", "turn": 2, "messages": 4},
    ]
    work.run("Add a line to a.txt", Task(calls, status=status, language="en"))
    assert (work.look().done, work.look().runs) == (1, 0)
    told = {event["kind"]: event for event in work.told()}
    assert sorted(told) == ["compaction", "retry", "task_done", "tool_error"]
    assert told["task_done"]["metadata"]["troubles"] == ["wrong_tool"]
    assert told["retry"]["metadata"]["reasons"] == [{"code": "provider_timeout", "times": 1}]
    assert told["compaction"]["metadata"]["times"] == 1


def test_a_model_that_asks_for_the_whole_output_again_and_again_opens_a_case(work: Work) -> None:
    """Plan §8.4: then the filter is wrong and becomes a candidate for repair."""
    asked = [
        {"phase": "filter_asked", "filter": "log", "asked": times, "outputs": 1} for times in (2, 4)
    ]
    for goal in ("Διάβασε το log του build", "Βρες το λάθος στα τεστ"):
        work.run(goal, Task([Call("bash", tool_class="shell")], status=asked))
    work.look()
    [event, _] = work.told("task_done")
    assert event["metadata"]["asked_filters"] == [{"filter": "log", "times": 4}]
    [case] = work.cases().cases
    assert (case.cause, case.at, case.next_step) == ("hidden_output", "log", "measure")


def test_an_ability_that_is_missing_is_told_also_when_the_task_went_well(work: Work) -> None:
    for goal in ("Στείλε ένα fax", "Send a fax"):
        work.run(goal, Task([Call("send_fax", "ERR_TOOL_UNKNOWN", "other"), Call("read")]))
    # A wrong name for a tool that is there is no missing ability.
    work.run("Διάβασε το b.txt", Task([Call("read_file", "ERR_TOOL_UNKNOWN", "other")]))
    assert work.look().done == 3
    gaps = work.told("capability_gap")
    assert [gap["gap_signature"] for gap in gaps] == ["tool:send_fax"] * 2
    [case] = work.cases().cases
    assert (case.kind, case.at, case.next_step) == ("gap", "tool:send_fax", "grow")
    assert (case.independent, case.model_id) == (2, None)


def test_a_model_that_works_in_greek_opens_a_gap_too(work: Work) -> None:
    """Two spellings that only differ in how an accent is stored are one missing tool."""
    for goal, name in (("Στείλε ένα φαξ", "στείλε_φαξ"), ("Send a fax", "στει\u0301λε_φαξ")):
        work.run(goal, Task([Call(name, "ERR_TOOL_UNKNOWN", "other")]))
    # What only somebody could have said is no name.
    for goal in ("Μίλα", "Talk"):
        work.run(goal, Task([Call("ο αριθμός μου", "ERR_TOOL_UNKNOWN", "other")]))
    work.look()
    cases = {case.at: case for case in work.cases().cases}
    assert (cases["tool:στείλε_φαξ"].kind, cases["tool:στείλε_φαξ"].independent) == ("gap", 2)
    assert "αριθμός" not in str(work.told())


def test_a_tool_can_have_any_name(work: Work) -> None:
    """The ledger refuses a member of diagnostics that is named like a credential, so the name of a
    tool never is the name of a member. Otherwise one such tool would stop the observer for ever."""
    calls = [Call("get_secret"), Call("list_cookies", "ERR_FILE_MISSING"), Call("api-token")]
    for number in range(2):
        work.run(f"Δες το {number}", Task(calls, "failed", "repeated_failure"))
    assert work.look().failed == 2
    assert [case.at for case in work.cases().cases] == ["list_cookies"]
    [end, _] = work.told("task_fail")
    assert {step["tool"] for step in end["metadata"]["slowest"]} == {call.tool for call in calls}


@pytest.mark.parametrize(
    "origin", ["eval_run", "evolve_trial", "growth_trial", "curator_job", "replay", "test"]
)
def test_a_trial_that_fails_teaches_nothing(work: Work, origin: str) -> None:
    """Neither does anything below it, whatever that says about itself."""
    for goal in ("Διόρθωσε το a.txt", "Διόρθωσε το b.txt"):
        top = work.begin(goal, origin=origin)
        helper = work.begin(f"{goal} 1", above=top, origin="user")
        deepest = work.begin(f"{goal} 2", above=helper, origin="user")
        for run_id in (deepest, helper, top):
            work.does(run_id, MISSED)
    look = work.look()
    assert (look.runs, look.left_out, look.failed) == (6, {origin: 6}, 0)
    assert work.told() == []
    assert work.cases().cases == ()


def test_the_jobs_of_a_person_count_as_work_and_never_as_a_habit(work: Work) -> None:
    steps = [Call("bash", None, "shell", f"step {number}") for number in range(3)]
    for number in range(4):
        work.run(f"Φτιάξε την αναφορά {number}", Task(steps), origin="cron_run")
    for number in range(2):
        work.run(f"Στείλε την αναφορά {number}", MISSED, origin="cron_run")
    work.look()
    assert {event["origin_id"] for event in work.told()} == {"cron_run"}
    assert [case.kind for case in work.cases().cases] == ["failure"]


def test_a_task_that_was_taken_over_ends_once(work: Work) -> None:
    first = work.run("Διόρθωσε το a.txt", replace(MISSED, model="small"))
    # The first look finds the first try alone, and the task has gone on since.
    assert work.look().failed == 1
    second = work.begin("Διόρθωσε το a.txt", above=first)
    helper = work.begin("Βρες το a.txt", above=second)
    work.does(helper, MISSED)
    work.does(second, Task([Call("read")], model="large"))
    look = work.look()
    assert (look.done, look.parts, look.failed) == (1, 1, 0)
    ends = [event for event in work.told() if event["kind"] in ("task_done", "task_fail")]
    assert [event["metadata"]["task_id"] for event in ends] == [first, first]
    # Another failure of the same kind is alone now: this task went well in the end.
    work.run("Διόρθωσε το b.txt", MISSED)
    work.look()
    assert work.cases().cases == ()
    work.run("Διόρθωσε το c.txt", MISSED)
    work.look()
    assert [case.independent for case in work.cases().cases] == [2]


def test_one_request_and_one_conversation_are_one_occasion(work: Work) -> None:
    talk = work.talk()
    # The same thing five times: one problem.
    for _ in range(5):
        work.run("Διόρθωσε το a.txt", MISSED)
    # Five things in a conversation in which everything goes wrong: one problem.
    for number in range(5):
        work.run(f"Διόρθωσε το αρχείο {number}", replace(MISSED, model="large"), talk=talk)
    work.look()
    overview = work.cases()
    assert (overview.cases, overview.watched) == ((), 2)


def test_the_parts_of_a_large_task_hide_no_request(work: Work) -> None:
    work.run("Φτιάξε την αναφορά", MISSED)
    lead = work.begin("Ένα μεγάλο έργο")
    for number in range(200):
        work.does(work.begin(f"μέρος {number}", above=lead), Task())
    work.does(lead, Task())
    work.look()
    # The same request fails again. It is still one problem, however much was done in between.
    work.run("Φτιάξε την αναφορά", MISSED)
    work.look()
    overview = work.cases()
    assert (overview.cases, overview.watched) == ((), 1)


def test_two_failures_open_a_case_in_each_language(work: Work) -> None:
    for language, goal in (("el", "Διόρθωσε το αρχείο"), ("en", "Repair the file")):
        for number in range(2):
            work.run(f"{goal} {number}", replace(MISSED, language=language))
    work.run("Διόρθωσε το αρχείο 7", Task([Call("read")]))
    work.look()
    cases = work.cases().cases
    assert {case.language for case in cases} == {"el", "en"}
    assert {(case.cause, case.at, case.next_step) for case in cases} == {
        ("missing_input", "read", "check_input")
    }
    assert {case.language: case.of_tasks for case in cases} == {"el": 3, "en": 2}
    assert len({case.case_id for case in cases}) == 2
    assert work.cases().cases == cases


def test_a_follow_up_that_lost_the_project_is_known_by_the_word_of_the_person(work: Work) -> None:
    shorter = {"phase": "context", "turn": 2, "messages": 4}
    for _ in range(2):
        talk = work.talk()
        work.run("Δουλεύουμε στο κατάστημα", Task(status=[shorter]), talk=talk)
        work.run("Συνέχισε", Task([Call("read")]), talk=talk)
        work.run("Όχι, στο άλλο έργο", Task([Call("read")]), talk=talk)
        # As the learning notes it (`packages/runtime/src/learning/learned.ts`).
        noted: Json = {
            "origin_id": "user",
            "session_hash": hashed(talk),
            "project_id": PROJECT,
            "model_id": "small",
            "provider_id": "local",
            "kind": "user_correction",
            "failure_class": "not_reusable_one_time",
            "artifact_versions": {},
            "metadata": {"way": "correction", "reason": "no", "source": f"session://{talk}/3"},
        }
        work.lab.system.call("ledger.record_telemetry", noted)
    assert work.look().done == 6
    [case] = work.cases().cases
    assert (case.cause, case.at, case.independent, case.of_tasks) == (
        "context_loss",
        "correction",
        2,
        6,
    )


def test_the_same_steps_three_times_are_a_habit(work: Work) -> None:
    steps = [Call("bash", None, "shell", f"step {number}") for number in range(3)]
    for number in range(2):
        work.run(f"Φτιάξε την έκδοση {number}", Task(steps))
    work.look()
    assert work.cases().cases == ()
    work.run("Φτιάξε την έκδοση 3", Task(steps))
    work.look()
    [case] = work.cases().cases
    assert (case.kind, case.next_step, case.independent) == ("repeat", "learn", 3)


def test_a_bug_of_the_harness_is_no_weakness(work: Work) -> None:
    broken = Task([Call("read", "ERR_INTERNAL")], "failed", "repeated_failure")
    for number in range(3):
        work.run(f"Διόρθωσε το αρχείο {number}", broken)
        work.run(f"Κάνε το βήμα {number}", Task((), "failed", "script_failed"))
    look = work.look()
    assert (look.own_faults, look.causes) == (6, {"unknown": 6})
    overview = work.cases()
    assert (overview.cases, overview.unknown, overview.own_faults) == ((), 6, 6)


def test_a_person_who_stops_a_task_has_seen_no_failure(work: Work) -> None:
    for number in range(2):
        work.run(f"Άσ' το {number}", replace(MISSED, state="cancelled", reason=None))
    look = work.look()
    assert (look.stopped, look.failed) == (2, 0)
    assert work.told() == []


def test_a_sum_that_nobody_reads_exactly_is_unknown(work: Work) -> None:
    work.run("Διόρθωσε το αρχείο", Task(tokens=SAFE_MAX, answered=SAFE_MAX))
    assert (work.look().done, work.look().runs) == (1, 0)
    [end] = work.told()
    assert end["metadata"]["tokens"] is None


def test_the_clock_of_the_computer_may_jump(work: Work) -> None:
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    work.clock.advance(timedelta(days=-400))
    assert work.look().failed == 2
    # What lies in the future of a wrong clock still counts, and a month later it does not.
    assert len(work.cases().cases) == 1
    work.clock.advance(timedelta(days=400))
    assert len(work.cases().cases) == 1
    work.clock.advance(timedelta(days=31))
    assert work.cases().cases == ()
    assert work.look().runs == 0


def test_a_task_that_cost_far_more_than_usual_is_told(work: Work) -> None:
    for number in range(10):
        work.run(f"Διόρθωσε το αρχείο {number}", Task(tokens=8_000))
    # Three times as much, and one token more.
    work.run("Διόρθωσε το αρχείο 10", Task(tokens=24_000))
    run_id = work.run("Διόρθωσε το αρχείο 11", Task(tokens=24_001))
    work.run("Διόρθωσε το αρχείο 12", Task(tokens=None))
    work.run("Διόρθωσε το αρχείο 13", Task(tokens=90_000, model="large"))
    work.look()
    [rise] = work.told("cost_spike")
    facts = rise["metadata"]
    assert (rise["failure_class"], facts["run_id"]) == ("token_rise", run_id)
    assert (facts["now"], facts["usual"]) == (24_001, 8_000)


def test_the_cost_is_compared_as_the_command_line_does_it(work: Work) -> None:
    """The same kind of task on the same model of the same provider, whatever the project is."""
    for number in range(10):
        kind = ("python", "rust")[number % 2]
        work.run(f"Διόρθωσε το αρχείο {number}", Task(tokens=8_000, project_type=kind))
    dear = Task(tokens=90_000)
    work.run("Διόρθωσε το αρχείο 10", replace(dear, provider="cloud"))
    run_id = work.run("Διόρθωσε το αρχείο 11", replace(dear, project_type="go"))
    work.look()
    assert [rise["metadata"]["run_id"] for rise in work.told("cost_spike")] == [run_id]


def test_the_limits_of_a_rise_are_those_of_the_command_line() -> None:
    rule = PYTHON_FOLDER.parent / "packages/router/src/cost/spike.ts"
    told = dict(re.findall(r"const ([A-Z_]+) = ([0-9_.]+);", rule.read_text(encoding="utf-8")))
    ours = {name: float(getattr(rises, name)) for name in told}
    assert ours == {name: float(value) for name, value in told.items()}
    assert set(ours) == {"LEAST_BEFORE", "TIMES", "LEAST_TOKENS", "LEAST_USD"}


def test_damaged_telemetry_stops_nobody(work: Work) -> None:
    """Somebody has written events that look like ours and are not, and one that is very large."""
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    work.look()
    like: Json = {
        "origin_id": "user",
        "session_hash": hashed("talk"),
        "project_id": PROJECT,
        "model_id": "small",
        "provider_id": "local",
        "artifact_versions": {},
    }
    broken: list[Json] = [
        # The kernel refuses a word here itself, because it could be a token of somebody.
        {"tokens": 1.5, "cost_usd": [1], "slowest": {"read": 1}},
        {"tokens": 10, "cost_usd": True, "slowest": [{"tool": 1, "ms": "x"}, 7]},
        {"tokens": None, "slowest": "read", "task_class": ["bug_fix"]},
        {"task_class": "bug_fix", "slowest": [{"tool": "read", "ms": None}]},
    ]
    # What others write has another form, and together it is more than a line can hold.
    others: list[Json] = [{"note": "x" * 100_000}] * 50
    for facts in others + [{"form": 1} | facts for facts in broken] * 3:
        kind = like | {"kind": "task_done", "failure_class": None, "metadata": facts}
        work.lab.system.call("ledger.record_telemetry", kind)
    work.run("Διόρθωσε το αρχείο 3", replace(MISSED, tokens=90_000))
    assert work.look().failed == 1
    overview = work.cases()
    assert [case.independent for case in overview.cases] == [3]
    # Nobody could read all events at once, so the oldest are missing, and that is told.
    assert (overview.unreadable, overview.is_cut) == (12, True)


# What two hundred runs have in them: the task, its origin, and what has to come out.
Truth = tuple[str, Task, str | None, str]
KINDS: list[Truth] = [
    ("Διόρθωσε", MISSED, None, "missing_input"),
    ("Repair", replace(MISSED, language="en"), None, "missing_input"),
    ("Διόρθωσε", replace(MISSED, model="large"), "evolve_trial", "left out"),
    ("Διόρθωσε", replace(MISSED, model="large"), "test", "left out"),
    (
        "Άλλαξε",
        Task([Call("edit", "ERR_EDIT_NO_MATCH", "edit")], "failed", "repeated_failure"),
        None,
        "wrong_tool",
    ),
    (
        "Check",
        Task([Call("bash", None, "shell")], "failed", "check_failed", check="failed"),
        "cron_run",
        "failed_verification",
    ),
    (
        "Σβήσε",
        Task([Call("bash", "ERR_APPROVAL_DENIED", "shell")], "failed", "repeated_failure"),
        None,
        "permission_denied",
    ),
    ("Βρες", Task([Call("read")]), None, "done"),
    ("Find", Task([Call("read", "ERR_FILE_MISSING"), Call("read")], language="en"), None, "done"),
    ("Γράψε", Task((), "failed", "turn_limit"), None, "model_limit"),
    ("Γράψε", Task((), "failed", "provider_overloaded"), None, "unknown"),
    ("Άσ' το", Task((), "cancelled"), None, "stopped"),
]
EVERY = 200


def test_two_hundred_mixed_runs_come_out_as_they_went_in(work: Work) -> None:
    order = random.Random(41)
    plan = [KINDS[number % len(KINDS)] for number in range(EVERY)]
    order.shuffle(plan)
    truth = Counter(want for *_, want in plan)
    looks = []
    for number, (verb, task, origin, _) in enumerate(plan):
        work.run(f"{verb} το αρχείο {number}", task, origin=origin)
        if number in (60, 61, 150):
            looks.append(work.look())
    looks.append(work.look())
    assert work.look().runs == 0
    causes: Counter[str] = Counter()
    for look in looks:
        causes.update(look.causes)
    ends = {"left out", "done", "stopped"}
    assert causes == Counter({want: n for want, n in truth.items() if want not in ends})
    assert sum(look.done for look in looks) == truth["done"]
    assert sum(look.stopped for look in looks) == truth["stopped"]
    assert (
        sum(look.left_out.get(origin, 0) for look in looks for origin in ("test", "evolve_trial"))
        == truth["left out"]
    )
    assert sum(look.runs for look in looks) == EVERY
    assert len(work.told("task_fail")) == causes.total()
    assert len(work.told("task_done")) == truth["done"]
    # Each kind of failure is one case, in its language, and nothing else is one.
    found = {_about(case): len(case.occasions) for case in work.cases().cases}
    each = EVERY // len(KINDS)
    assert found == {
        ("missing_input", "read", "el", "check_input"): each + 1,
        ("missing_input", "read", "en", "check_input"): each + 1,
        ("wrong_tool", "edit", "el", "change"): each + 1,
        ("failed_verification", "test", "el", "change"): each + 1,
        ("permission_denied", "bash", "el", "explain"): each + 1,
        ("model_limit", "turn_limit", "el", "change"): each,
    }


def _about(case: Case) -> tuple[str, str | None, str | None, str]:
    return case.cause, case.at, case.language, case.next_step
