"""What the observer reads from a real kernel, and what it leaves there (plan §10.1, H10)."""

from __future__ import annotations

import hashlib
import json
import random
from collections import Counter
from dataclasses import replace
from datetime import timedelta
from typing import Any

import pytest
from harness_evolve.observe import Case, Observer, open_cases
from harness_protocol.client import KernelError
from tests.harness_evolve.observe.evolve_support import (
    MISSED,
    OBSERVE,
    PROJECT,
    PROPOSE,
    Asked,
    Call,
    Json,
    Task,
    Work,
)

SECRET = "Ο κωδικός μου είναι ήλιος 77"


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
    assert told["retry"]["metadata"]["reasons"] == {"provider_timeout": 1}
    assert told["compaction"]["metadata"]["times"] == 1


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


@pytest.mark.parametrize("flag", [None, PROPOSE])
def test_without_the_switch_nothing_is_asked(work: Work, flag: str | None) -> None:
    """In a fresh profile both are off. The second one alone does not make the harness look."""
    work.run("Διόρθωσε το a.txt", MISSED)
    work.switch(OBSERVE, False)
    if flag is not None:
        work.switch(flag)
    asked = Asked(work.lab.system)
    assert Observer(asked, work.clock).look().is_on is False  # type: ignore[arg-type]
    assert set(asked.methods) == {"flags.list"}
    if flag is None:
        assert open_cases(asked, work.clock).is_on is False  # type: ignore[arg-type]
        assert set(asked.methods) == {"flags.list"}
    assert work.told() == []


def test_no_word_is_asked_for_or_kept(work: Work) -> None:
    """The words of a person, of a model and of a file stand wherever an event has room for them."""
    noisy = [
        Call("read", "ERR_FILE_MISSING", what=SECRET),
        # A model can ask for any name, and a code can come from anywhere.
        Call(SECRET, "ERR_TOOL_UNKNOWN", what=SECRET),
        Call("bash", SECRET, "shell", SECRET),
    ]
    status = [
        {"phase": "retry", "turn": 1, "reason": SECRET, "wait_ms": 1},
        {"phase": "answer", "turn": 1, "refused": SECRET, "text": SECRET},
    ]
    for _ in range(2):
        work.run(SECRET, Task(noisy, "failed", "repeated_failure", status))
    asked = Asked(work.lab.system)
    Observer(asked, work.clock).look()  # type: ignore[arg-type]
    open_cases(asked, work.clock)  # type: ignore[arg-type]
    assert set(asked.methods) == {
        "flags.list",
        "ledger.query_telemetry",
        "ledger.observe",
        "ledger.keep_findings",
    }
    seen = json.dumps([asked.calls, asked.answers], ensure_ascii=False)
    digests = [hashlib.sha256(text.encode()).hexdigest() for text in (SECRET, SECRET.strip())]
    for trace in (SECRET, "ήλιος", "κωδικός", SECRET.encode().hex(), *digests):
        assert trace not in seen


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
            "session_hash": hashlib.sha256(talk.encode()).hexdigest(),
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


class Dies(Asked):
    """The observer is killed before it can keep what it has found."""

    def call(self, method: str, params: Json | None = None) -> Any:
        if method == "ledger.keep_findings":
            raise KeyboardInterrupt
        return super().call(method, params)


def test_a_stop_before_the_findings_are_kept_loses_and_doubles_nothing(work: Work) -> None:
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    with pytest.raises(KeyboardInterrupt):
        Observer(Dies(work.lab.system), work.clock).look()  # type: ignore[arg-type]
    assert work.told() == []
    with work.lab.stopped():
        pass
    assert work.look().failed == 2
    assert work.look().runs == 0
    assert len(work.told("task_fail")) == 2


class Slower(Asked):
    """Another observer keeps the same page first."""

    other: Observer | None = None

    def call(self, method: str, params: Json | None = None) -> Any:
        if method == "ledger.keep_findings" and self.other is not None:
            other, self.other = self.other, None
            assert other.look().failed == 2
        return super().call(method, params)


def test_two_observers_keep_each_run_once(work: Work) -> None:
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    slower = Slower(work.lab.system)
    slower.other = Observer(work.lab.system, work.clock)
    assert Observer(slower, work.clock).look().runs == 0  # type: ignore[arg-type]
    assert len(work.told("task_fail")) == 2


class Full(Asked):
    def call(self, method: str, params: Json | None = None) -> Any:
        if method == "ledger.keep_findings":
            return {"is_kept": False}
        return super().call(method, params)


def test_without_room_for_diagnostics_the_same_runs_come_again(work: Work) -> None:
    work.run("Διόρθωσε το a.txt", MISSED)
    look = Observer(Full(work.lab.system), work.clock).look()  # type: ignore[arg-type]
    assert (look.is_shed, look.runs) == (True, 0)
    assert work.look().failed == 1


class Refuses(Asked):
    def call(self, method: str, params: Json | None = None) -> Any:
        if method == "ledger.keep_findings":
            raise KernelError("ERR_INTERNAL", "it did not work", outcome="answered")
        return super().call(method, params)


def test_another_refusal_is_not_hidden(work: Work) -> None:
    work.run("Διόρθωσε το a.txt", MISSED)
    with pytest.raises(KernelError):
        Observer(Refuses(work.lab.system), work.clock).look()  # type: ignore[arg-type]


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
