"""Rows are refused, named or counted, and never dropped in silence (plan §11.3, H11)."""

import math
import random
import unicodedata
from dataclasses import replace
from typing import Any

import pytest
from harness_eval.stats import AttemptRow, StatsError
from harness_eval.stats.rows import read_rows
from tests.harness_eval.stats.synthetic import OTHER_SUITE, SUITE, change, fixed_rows, plan_for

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
        {"incident": 1},
        {"protected": None},
        {"incident": True},
    ],
)
def test_a_wrong_value_is_refused(fields: dict[str, Any]) -> None:
    """The last case: an attempt that our side broke cannot be a verified success."""
    with pytest.raises(StatsError) as caught:
        replace(good()[0], **fields)
    assert caught.value.code == "ERR_STATS_ROW"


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


def test_two_declared_suites_are_allowed_but_not_for_one_task() -> None:
    rows = good()
    task = rows[0].task
    moved = change(rows, {"task": task}, suite_sha256=OTHER_SUITE)
    both = (SUITE, OTHER_SUITE)
    assert read_rows(moved, plan_for(SHAPE, suites=both)).missing("lean") == ()
    assert code_of(moved) == "ERR_STATS_SUITE"
    mixed = change(rows, {"task": task, "arm": "lean"}, suite_sha256=OTHER_SUITE)
    assert code_of(mixed, suites=both) == "ERR_STATS_TASK_DIFFERS"


def test_each_suite_is_a_run_with_its_own_numbers() -> None:
    """The runner counts attempts from 1 in every run, and a run has one suite."""
    rows = good()
    tasks = plan_for(SHAPE).tasks
    second = [replace(item, suite_sha256=OTHER_SUITE) for item in rows if item.task in tasks[3:]]
    first = [item for item in rows if item.task in tasks[:3]]
    again = [replace(item, attempt=item.attempt - 9) for item in second]
    assert {item.attempt for item in again} == {item.attempt for item in first}
    both = (SUITE, OTHER_SUITE)
    assert read_rows([*first, *again], plan_for(SHAPE, suites=both)).missing("lean") == ()
    assert code_of([*first, *again, again[0]], suites=both) == "ERR_STATS_DOUBLE_ROW"


def test_a_missing_pair_is_named_with_its_place() -> None:
    rows = good()
    gone = rows.pop()
    table = read_rows(rows, plan_for(SHAPE))
    assert table.missing(gone.arm) == ((gone.task, gone.repetition),)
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
