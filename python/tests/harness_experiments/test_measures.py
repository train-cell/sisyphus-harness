"""What is counted beside the usual numbers, from the account of an attempt (plan §11.6)."""

from __future__ import annotations

from typing import Any

import pytest
from harness_experiments.measures import percentile, specials_of, together

NOTES = ["found_first_five", "leaks"]
TASK: dict[str, Any] = {"right_note": "port", "hidden_notes": ["plan", "guess"]}


def _asked(hits: str) -> dict[str, Any]:
    return {"more": {"hits": hits, "search_ms": 3.5}, "tools": [], "models": {}, "waits_ms": []}


@pytest.mark.parametrize(
    ("hits", "found", "leaks"),
    [
        ("port", 1.0, 0.0),
        ("a b c d port", 1.0, 0.0),
        ("a b c d e port", 0.0, 0.0),
        ("", 0.0, 0.0),
        # A name that only begins in the same way is another note.
        ("port-2 planning", 0.0, 0.0),
        ("port plan", 1.0, 1.0),
        # A leak is one wherever it stands.
        ("a b c d e guess plan", 0.0, 2.0),
    ],
)
def test_the_right_note_and_the_hidden_ones(hits: str, found: float, leaks: float) -> None:
    assert specials_of(NOTES, TASK, _asked(hits), "") == {"found_first_five": found, "leaks": leaks}


def test_a_question_that_no_note_answers_has_no_right_note_but_can_still_leak() -> None:
    task = {**TASK, "right_note": None}
    assert specials_of(NOTES, task, _asked("plan"), "") == {"found_first_five": None, "leaks": 1.0}


@pytest.mark.parametrize(
    ("workers", "helpers", "conflicts", "problems"),
    [
        (1, 0, 0, 0.0),
        (2, 2, 0, 0.0),
        (4, 4, 1, 1.0),
        # Two parts, each done twice, and one agent that did the rest.
        (2, 5, 0, 3.0),
    ],
)
def test_an_agent_too_many_or_a_file_that_does_not_fit_is_a_problem_of_the_joining(
    workers: int, helpers: int, conflicts: int, problems: float
) -> None:
    account = {"more": {"workers": workers, "conflicts": conflicts}, "helpers": helpers}
    assert specials_of(["join_problems"], {}, account, "") == {"join_problems": problems}


def test_without_an_account_every_number_is_unknown_and_not_zero() -> None:
    assert specials_of([*NOTES, "search_ms"], TASK, None, "") == {
        "found_first_five": None,
        "leaks": None,
        "search_ms": None,
    }


def test_a_time_is_the_middle_one_and_a_count_is_a_sum() -> None:
    assert together("search_ms", [1.0, 50.0, 2.0]) == 2.0
    assert together("leaks", [1.0, None, 2.0]) == 3.0
    assert together("found_first_five", [None, None]) is None
    assert percentile([], 0.95) is None
    assert percentile([float(n) for n in range(1, 21)], 0.95) == 19.0
