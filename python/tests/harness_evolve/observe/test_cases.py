"""When something is a case (plan §10.1 step 2, H10 "Rank"), from the events alone."""

from __future__ import annotations

import copy
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from harness_evolve.clock import SimClock, utc_text
from harness_evolve.observe.cases import Overview, _independent, cases_in

NOW = datetime(2026, 12, 24, 8, 0, tzinfo=UTC)
SINCE = NOW - timedelta(days=30)
Json = dict[str, Any]


def failed(number: int, **more: Any) -> Json:
    """A task that failed because a file was not there."""
    facts: Json = {
        "form": 1,
        "seq": number,
        "run_id": f"run-{number}",
        "task_id": f"run-{number}",
        "request_of": f"run-{number}",
        "ended_utc": utc_text(NOW - timedelta(hours=1)),
        "task_class": "bug_fix",
        "language": "el",
        "project_type": "python",
        "work_of": None,
        "tokens": 10,
        "cost_usd": None,
        "compactions": 0,
        "troubles": ["missing_input"],
        "at": "read",
        "code": "ERR_FILE_MISSING",
        "is_own_fault": False,
    }
    event: Json = {
        "origin_id": "user",
        "ts_utc": utc_text(NOW),
        "session_hash": f"talk-{number}",
        "project_id": "project-1",
        "model_id": "small",
        "kind": "task_fail",
        "failure_class": "missing_input",
        "gap_signature": None,
        "wall_ms": 5,
        "metadata": facts,
    }
    for name, value in more.items():
        (facts if name in facts else event)[name] = value
    return event


def seen(*events: Json) -> Overview:
    return cases_in(events, SINCE)


def test_one_failure_is_watched_and_two_are_a_case() -> None:
    assert (seen(failed(1)).cases, seen(failed(1)).watched) == ((), 1)
    [case] = seen(failed(1), failed(2)).cases
    assert (case.kind, case.cause, case.at, case.model_id) == (
        "failure",
        "missing_input",
        "read",
        "small",
    )
    assert [one.run_id for one in case.occasions] == ["run-1", "run-2"]
    assert (case.independent, case.of_tasks, case.slowed) == (2, 2, 0)
    assert case.occasions[0].cost_usd is None


@pytest.mark.parametrize(
    "other",
    [
        {"at": "edit"},
        {"failure_class": "wrong_tool"},
        {"model_id": "large"},
        {"project_type": "rust"},
        {"language": "en"},
    ],
)
def test_failures_of_another_kind_are_another_case(other: Json) -> None:
    overview = seen(failed(1), failed(2, **other))
    assert (overview.cases, overview.watched) == ((), 2)


def test_a_short_form_that_was_not_enough_in_two_tasks_is_a_case_of_its_own() -> None:
    def well(number: int, *names: str, **more: Any) -> Json:
        event = failed(number, kind="task_done", failure_class=None, at=None, **more)
        event["metadata"]["asked_filters"] = [{"filter": name, "times": 2} for name in names]
        return event

    assert seen(well(1, "log")).cases == ()
    overview = seen(well(1, "log", "diff"), well(2, "log"), well(3), well(4, "log", model_id="big"))
    [case] = overview.cases
    assert (case.kind, case.cause, case.at) == ("filter", "hidden_output", "log")
    assert (case.model_id, case.next_step) == ("small", "measure")
    assert (case.independent, case.of_tasks) == (2, 3)
    # One conversation says it once, and a form that nobody can name is no case.
    assert seen(*(well(n, "log", session_hash="talk") for n in (1, 2))).cases == ()
    assert seen(*(well(n, "other") for n in (1, 2))).cases == ()
    # It stands beside the failure of the same task and does not take its place.
    both = [failed(n) for n in (1, 2)]
    for event in both:
        event["metadata"]["asked_filters"] = [{"filter": "log", "times": 4}]
    assert {case.kind for case in seen(*both).cases} == {"failure", "filter"}
    both[1]["metadata"]["asked_filters"] = "log"
    assert seen(*both).unreadable == 1


def test_the_same_events_twice_are_one_occasion() -> None:
    once = seen(failed(1), failed(2))
    assert seen(failed(1), failed(2), failed(1), failed(2)) == once
    assert seen(failed(2), failed(1)) == once
    assert seen(failed(1), failed(1)).cases == ()


def test_independent_means_another_conversation_and_another_request() -> None:
    same_talk = [failed(n, session_hash="talk") for n in (1, 2, 3)]
    same_request = [failed(n, request_of="run-1") for n in (1, 2, 3)]
    assert seen(*same_talk).cases == () == seen(*same_request).cases
    # Two conversations, and in each of them both requests: that is two and not one.
    pairs = [("a", "1"), ("a", "2"), ("b", "1")]
    assert _independent(pairs) == _independent(pairs[::-1]) == 2
    assert _independent([("a", "1"), ("b", "1"), ("c", "1")]) == 1
    assert _independent([(talk, request) for talk in "abc" for request in "123"]) == 3
    assert _independent([]) == 0


@pytest.mark.parametrize(
    "broken",
    [
        {"seq": "2"},
        {"run_id": None},
        {"task_id": 7},
        {"request_of": ["run-1"]},
        {"ended_utc": None},
        {"language": 1},
        {"at": {}},
        {"troubles": "missing_input"},
    ],
)
def test_an_event_that_cannot_be_read_is_counted_and_never_guessed(broken: Json) -> None:
    overview = seen(failed(1), failed(2, **broken))
    assert (overview.cases, overview.unreadable) == ((), 1)


@pytest.mark.parametrize(
    "name", ["seq", "run_id", "task_id", "request_of", "ended_utc", "language", "project_type"]
)
def test_a_missing_field_is_no_empty_one(name: str) -> None:
    event = failed(2)
    del event["metadata"][name]
    assert seen(failed(1), event).unreadable == 1


def test_what_others_have_written_is_not_read_as_ours() -> None:
    """The hooks, the learning and the command line write telemetry too."""
    foreign = failed(2)
    del foreign["metadata"]["form"]
    later_form = failed(3, form=2)
    trial = failed(4, origin_id="evolve_trial")
    overview = seen(failed(1), foreign, later_form, trial)
    assert (overview.cases, overview.unreadable, overview.watched) == ((), 0, 1)


def test_old_failures_are_over() -> None:
    old = utc_text(SINCE - timedelta(milliseconds=1))
    assert seen(failed(1), failed(2, ended_utc=old)).cases == ()
    assert len(seen(failed(1), failed(2, ended_utc=utc_text(SINCE))).cases) == 1


@pytest.mark.parametrize(
    ("cause", "follows"),
    [
        ("missing_input", "check_input"),
        ("permission_denied", "explain"),
        ("wrong_tool", "change"),
        ("context_loss", "change"),
        ("model_limit", "change"),
    ],
)
def test_what_follows_a_cause(cause: str, follows: str) -> None:
    """More rights are never asked for, and a missing file never leads to a change."""
    [case] = seen(*(failed(n, failure_class=cause) for n in (1, 2))).cases
    assert case.next_step == follows


@pytest.mark.parametrize("cause", ["unknown", "capability_gap"])
def test_an_unknown_cause_opens_nothing(cause: str) -> None:
    overview = seen(*(failed(n, failure_class=cause) for n in range(5)))
    assert overview.cases == ()
    assert overview.unknown == (5 if cause == "unknown" else 0)


def test_a_habit_needs_three_conversations_and_no_calendar() -> None:
    def done(number: int, **more: Any) -> Json:
        event = failed(number, kind="task_done", failure_class=None, work_of="run-1", troubles=[])
        for name, value in more.items():
            event[name] = value
        return event

    assert seen(done(1), done(2)).cases == ()
    [case] = seen(done(1), done(2), done(3)).cases
    assert (case.kind, case.at, case.model_id, case.next_step) == (
        "repeat",
        "run-1",
        None,
        "learn",
    )
    assert seen(*(done(n, session_hash="talk") for n in range(5))).cases == ()
    assert seen(*(done(n, origin_id="cron_run") for n in range(5))).cases == ()


def test_tasks_that_got_over_the_same_trouble_are_counted() -> None:
    slowed = failed(3, kind="task_done", failure_class=None)
    [case] = seen(failed(1), failed(2), slowed).cases
    assert (case.of_tasks, case.slowed) == (3, 1)


def corrected(talk: str, at: datetime, **more: Any) -> Json:
    """As the learning notes that a person has corrected something (`learned.ts`)."""
    event = failed(0, kind="user_correction", failure_class="proposed", session_hash=talk)
    event["metadata"] = {"way": "correction", "source": "session://talk/3"}
    return event | {"ts_utc": utc_text(at)} | more


def follow_ups(talk: str, first: int, **more: Any) -> list[Json]:
    """A conversation that was made shorter, a task that went on, and the word of the person."""
    ends = [NOW - timedelta(minutes=9 - number) for number in range(3)]
    events = [
        failed(
            first + number,
            kind="task_done",
            failure_class=None,
            session_hash=talk,
            troubles=[],
            ended_utc=utc_text(end),
            compactions=int(number == 0),
        )
        for number, end in enumerate(ends)
    ]
    return [*events, corrected(talk, NOW, **more)]


def test_what_a_person_corrects_after_a_shortening_was_lost_there() -> None:
    """The example of H10: two follow-ups in Greek lose the project."""
    [case] = seen(*follow_ups("a", 10), *follow_ups("b", 20)).cases
    assert (case.cause, case.at, case.next_step, case.language) == (
        "context_loss",
        "correction",
        "change",
        "el",
    )
    # The task before the one in which the person has said it.
    assert [one.run_id for one in case.occasions] == ["run-11", "run-21"]
    assert (case.of_tasks, case.independent) == (6, 2)


def test_other_corrections_are_the_business_of_the_learning() -> None:
    short = [event for event in follow_ups("a", 10) + follow_ups("b", 20)]
    for event in short:
        event["metadata"]["compactions"] = 0
    assert seen(*short).cases == ()
    for more in (
        {"metadata": {"way": "learn"}},
        {"metadata": None},
        {"failure_class": "unclear_correction"},
        {"origin_id": "eval_run"},
        # Said before anything of the conversation had ended.
        {"ts_utc": utc_text(NOW - timedelta(days=1))},
        {"session_hash": "another"},
    ):
        overview = seen(*follow_ups("a", 10, **more), *follow_ups("b", 20, **more))
        assert (overview.cases, overview.unreadable) == ((), 0)


def test_the_most_frequent_case_comes_first_and_keeps_its_id() -> None:
    events = [failed(n) for n in range(2)]
    events += [failed(n, model_id="large") for n in range(10, 14)]
    cases = seen(*events).cases
    assert [case.model_id for case in cases] == ["large", "small"]
    later = [*copy.deepcopy(events), failed(30), failed(31)]
    assert {case.case_id for case in seen(*later).cases} == {case.case_id for case in cases}


def test_the_clock_of_a_test_goes_both_ways() -> None:
    clock = SimClock(NOW)
    clock.advance(timedelta(hours=-2))
    assert utc_text(clock.now()) == "2026-12-24T06:00:00.000Z"
