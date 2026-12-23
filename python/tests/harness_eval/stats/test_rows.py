"""Rows are refused, named or counted, and never dropped in silence (plan §11.3, H11)."""

import dataclasses
import math
import random
import unicodedata
from dataclasses import replace
from typing import Any

import pytest
from harness_eval.stats import AttemptRow, StatsError, Suite
from harness_eval.stats.rows import read_rows
from tests.harness_eval.stats.synthetic import (
    EARLIER_RUN,
    OTHER_SUITE,
    SUITE,
    change,
    fixed_rows,
    plan_for,
    run_named,
    suite_for,
)

SHAPE = (1, 2, 3)
ARMS = {"ours": (1.0, 1.0), "ours again": (1.0, 1.0), "lean": (1.0, 0.8)}


def good() -> list[AttemptRow]:
    return fixed_rows(SHAPE, ARMS)


def code_of(rows: list[AttemptRow], **plan: Any) -> str:
    with pytest.raises(StatsError) as caught:
        read_rows(rows, plan_for(SHAPE, **plan))
    return caught.value.code


@pytest.mark.parametrize(
    "fields",
    [
        {"task": ""},
        {"family": 7},
        {"arm": ""},
        {"repetition": -1},
        {"repetition": True},
        {"attempt": 0},
        {"attempt": 1.0},
        {"outcome": "won"},
        {"cost_usd": -0.01},
        {"cost_usd": math.nan},
        {"cost_usd": math.inf},
        {"cost_usd": True},
        {"cost_usd": "0.1"},
        {"tokens": -1},
        {"tokens": 1.5},
        {"tokens": True},
        {"time_ms": -5},
        {"suite_sha256": "abc"},
        {"suite_sha256": None},
        {"isolation": ""},
        {"run": ""},
        {"run": None},
        {"run": "journal-1"},
        {"incident": 1},
        {"protected": None},
    ],
)
def test_a_wrong_value_is_refused(fields: dict[str, Any]) -> None:
    with pytest.raises(StatsError) as caught:
        replace(good()[0], **fields)
    assert caught.value.code == "ERR_STATS_ROW"


def test_only_a_crash_can_be_an_incident_of_ours() -> None:
    """A failed or timed-out attempt is a result of the arm. Called an incident, it could be run
    again until it is solved."""
    item = good()[0]
    assert replace(item, outcome="crashed", incident=True).incident
    for outcome in ("solved", "failed", "timeout"):
        with pytest.raises(StatsError) as caught:
            replace(item, outcome=outcome, incident=True)
        assert caught.value.code == "ERR_STATS_ROW"


def test_nothing_that_could_hide_a_fault_has_a_default() -> None:
    """A converter that forgets a field must not run, instead of saying "no" for it."""
    fields = {f.name: getattr(good()[0], f.name) for f in dataclasses.fields(AttemptRow)}
    for name in fields:
        with pytest.raises(TypeError, match=name):
            AttemptRow(**{key: value for key, value in fields.items() if key != name})


def test_unknown_values_are_none_and_stay_none() -> None:
    item = replace(good()[0], cost_usd=None, tokens=None, time_ms=None, isolation=None)
    assert (item.cost_usd, item.tokens, item.time_ms, item.isolation) == (None, None, None, None)


def test_the_same_row_twice_is_refused() -> None:
    rows = good()
    assert code_of([*rows, rows[4]]) == "ERR_STATS_DOUBLE_ROW"


def test_a_second_result_for_one_repetition_is_refused() -> None:
    """A second try with a new number would let an arm choose the better of two results."""
    rows = good()
    assert code_of([*rows, replace(rows[4], attempt=999)]) == "ERR_STATS_DOUBLE_RESULT"


def test_a_rerun_after_an_incident_is_no_second_result() -> None:
    rows = good()
    cut = replace(rows[4], attempt=999, outcome="crashed", incident=True)
    table = read_rows([*rows, cut], plan_for(SHAPE))
    assert len(table.of(rows[4].arm, rows[4].task)) == 4


@pytest.mark.parametrize(
    ("fields", "code"),
    [
        ({"arm": "somebody"}, "ERR_STATS_UNDECLARED"),
        ({"task": "άγνωστο"}, "ERR_STATS_UNDECLARED"),
        ({"repetition": 3}, "ERR_STATS_UNDECLARED"),
        ({"suite_sha256": OTHER_SUITE}, "ERR_STATS_SUITE"),
        ({"family": "άλλη"}, "ERR_STATS_TASK_DIFFERS"),
        ({"protected": True}, "ERR_STATS_TASK_DIFFERS"),
    ],
)
def test_a_row_that_does_not_fit_the_plan_is_refused(fields: dict[str, Any], code: str) -> None:
    rows = good()
    assert code_of([*rows[:-1], replace(rows[-1], **fields)]) == code


def test_a_protected_task_cannot_lose_its_flag_in_the_rows() -> None:
    rows = good()
    task = rows[0].task
    assert code_of(rows, protected=[task]) == "ERR_STATS_TASK_DIFFERS"
    flagged = change(rows, {"task": task}, protected=True)
    assert read_rows(flagged, plan_for(SHAPE, protected=[task])).missing("lean") == ()
    assert code_of(flagged) == "ERR_STATS_TASK_DIFFERS"


def test_rows_of_the_earlier_run_that_gave_the_typical_values_are_refused() -> None:
    """Typical values that are taken from the judged run would follow its luck."""
    assert code_of(change(good(), {"arm": "ours"}, run=EARLIER_RUN)) == "ERR_STATS_SAME_RUN"


def _two_suites() -> tuple[Suite, Suite]:
    """The first family in one suite, the other two in another."""
    tasks = suite_for(SHAPE).tasks
    first = {item.task for item in good()[:9]}
    return (
        Suite(SUITE, tuple(task for task in tasks if task.task in first)),
        Suite(OTHER_SUITE, tuple(task for task in tasks if task.task not in first)),
    )


def test_two_declared_suites_are_allowed_but_each_task_has_its_own() -> None:
    suites = _two_suites()
    rows = good()
    for facts in suites[1].tasks:
        rows = change(rows, {"task": facts.task}, suite_sha256=OTHER_SUITE)
    assert read_rows(rows, plan_for(SHAPE, suites=suites)).missing("lean") == ()
    assert code_of(rows) == "ERR_STATS_SUITE"
    task = suites[0].tasks[0].task
    mixed = change(rows, {"task": task, "arm": "lean"}, suite_sha256=OTHER_SUITE)
    assert code_of(mixed, suites=suites) == "ERR_STATS_TASK_DIFFERS"


def test_each_run_has_its_own_numbers() -> None:
    """The runner counts attempts from 1 in every run, over all arms."""
    rows = good()
    other = [
        replace(item, run=run_named("journal 2"), attempt=item.attempt - 9) for item in rows[9:]
    ]
    assert {item.attempt for item in rows[:9]} < {item.attempt for item in other}
    assert read_rows([*rows[:9], *other], plan_for(SHAPE)).missing("lean") == ()
    assert code_of([*rows[:9], *other, other[0]]) == "ERR_STATS_DOUBLE_ROW"


def test_a_copied_noise_run_is_refused() -> None:
    """A second run that is a copy of the first shows no noise at all."""
    rows = [item for item in good() if item.arm != "ours again"]
    copied = [replace(item, arm="ours again") for item in rows if item.arm == "ours"]
    assert code_of([*rows, *copied]) == "ERR_STATS_DOUBLE_ROW"


def test_a_missing_pair_is_named_with_its_place() -> None:
    rows = good()
    gone = next(item for item in reversed(rows) if item.arm == "lean")
    table = read_rows([item for item in rows if item is not gone], plan_for(SHAPE))
    assert table.missing("lean") == ((gone.task, gone.repetition),)
    assert table.missing("ours") == ()
    empty = read_rows([], plan_for(SHAPE))
    assert len(empty.missing("lean")) == 18


def test_greek_names_in_two_writings_are_one_task() -> None:
    rows = good()
    split = [
        replace(
            item,
            task=unicodedata.normalize("NFD", item.task),
            family=unicodedata.normalize("NFD", item.family),
        )
        if item.arm == "lean"
        else item
        for item in rows
    ]
    assert split == rows
    assert read_rows(split, plan_for(SHAPE)).missing("lean") == ()


def test_the_order_of_the_rows_does_not_change_the_table() -> None:
    rows = good()
    shuffled = rows[:]
    random.Random(4).shuffle(shuffled)
    plan = plan_for(SHAPE)
    assert read_rows(rows, plan) == read_rows(shuffled, plan)
