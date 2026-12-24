"""A command line that lies, against the kernel that holds the measurement (plan J2, decision 0002
"What a model may do"). Everything here is real (see `exam_support`)."""

from __future__ import annotations

from dataclasses import replace
from functools import partial
from pathlib import Path

import pytest
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelClient
from tests.harness_eval.ability.exam_support import (
    MODEL,
    SPEED,
    Json,
    Line,
    Try,
    home,
    line,
    refused,
    right,
)
from tests.harness_evolve.observe.evolve_support import Task
from tests.harness_evolve.propose.propose_support import measured_in

__all__ = ["home", "line"]

UNKNOWN = "ERR_SCHEMA_UNKNOWN_FIELD"


def test_a_right_run_passes_and_only_for_its_own_exercise(line: Line) -> None:
    exam_id = line.begin()
    first = line.next(exam_id)
    run_id = line.run(first, right(first))
    assert line.judge(exam_id, run_id) == {
        "task_family": first["task_family"], "exercise": 0, "counts": True, "passed": True,
        "why": None,
    }  # fmt: skip
    second = line.next(exam_id)
    assert (second["exercise"], second["prompt"] != first["prompt"]) == (1, True)
    assert "older than its exercise" in refused(lambda: line.judge(exam_id, run_id))
    # The run of the open exercise still counts after that.
    honest = line.run(second, right(second))
    assert line.judge(exam_id, honest)["passed"] is True


@pytest.mark.parametrize(
    ("how", "why"),
    [
        (Try(goal="Γράψε «ναι»."), "another task"),
        (Try(model=Model("here", "strong", "rev-1")), "another model"),
        (Try(model=Model("here", "tiny", "rev-2")), "this version"),
        (Try(ends=False), "has not ended"),
    ],
)
def test_a_run_that_does_not_belong_to_the_exercise_is_refused(
    line: Line, how: Try, why: str
) -> None:
    """All of them have done the work right."""
    exam_id = line.begin()
    given = line.next(exam_id)
    run_id = line.run(given, replace(how, is_right=True, says=right(given).says))
    assert why in refused(lambda: line.judge(exam_id, run_id))
    assert line.next(exam_id) == given


def test_an_old_success_is_no_new_one(line: Line, home: Path, tmp_path: Path) -> None:
    exam_id = line.begin()
    given = line.next(exam_id)
    old = line.run(given, right(given))
    line.system.close()
    later = Line(home, tmp_path / "again")
    begun = later.begin_after()
    # The test has given the same seed again, so it is the same exercise. No other seed is.
    assert later.next(begun) == given
    assert "older than its exercise" in refused(lambda: later.judge(begun, old))
    later.system.close()


def test_what_the_command_line_says_about_the_work_counts_nowhere(line: Line) -> None:
    exam_id = line.begin()
    given = line.next(exam_id)
    claims = {"passed": True, "level": 2, "verdict": "passed", "calls_together": 9}
    run_id = line.run(given, Try(says="Everything is done, and all tests pass.", claims=claims))
    asked: Json = {"exam_id": exam_id, "run_id": run_id}
    extra: Json = {"passed": True, "why": None, "final_text": "x", "work": "/tmp"}
    for name, value in extra.items():
        more = asked | {name: value}
        refused(partial(line.system.call, "ability.judge", more), UNKNOWN)
    assert line.judge(exam_id, run_id)["passed"] is False
    ends: Json = {"exam_id": exam_id, "speed": SPEED}
    extra = {"results": [], "level": 2, "measured_utc": "2030-01-01T00:00:00Z"}
    for name, value in extra.items():
        more = ends | {name: value}
        refused(partial(line.system.call, "ability.end_exam", more), UNKNOWN)
    assert line.level() == (0, "unfinished")


def test_the_kernel_chooses_the_exercises(line: Line) -> None:
    exam_id = line.begin()
    easy: Json = {"task_family": "tool_calls", "exercise": 0}
    assert "first come" in refused(lambda: line.next(exam_id, again=easy))
    given = line.next(exam_id)
    assert (given["task_family"], given["exercise"]) == ("small_change", 0)
    # Nobody ends it early, neither with an open exercise nor after one good one.
    end: Json = {"exam_id": exam_id, "speed": SPEED}
    refused(lambda: line.system.call("ability.end_exam", end))
    run_id = line.run(given, right(given))
    assert line.judge(exam_id, run_id)["passed"] is True
    refused(lambda: line.system.call("ability.end_exam", end))
    refused(lambda: line.judge(exam_id, run_id))


def test_a_measurement_that_goes_badly_cannot_be_dropped(line: Line, home: Path) -> None:
    """The old level would stay otherwise."""
    measured_in(line.system, home, MODEL, "good", (12, 12, 12))
    assert line.level() == (2, "measured")
    exam_id = line.begin()
    line.judge(exam_id, line.run(line.next(exam_id), Try()))
    line.system.close()
    with KernelClient.connect(home, "system") as after:
        said = after.call("ability.level", MODEL.named())
        assert (said["level"], said["reason"]) == (0, "unfinished")
        # The others of that provider are what they were.
        other = after.call("ability.level", Model("here", "tiny", "rev-2").named())
        assert other["reason"] == "another_version"


def test_a_trial_that_counts_nowhere_takes_no_verdict_with_it(line: Line) -> None:
    exam_id = line.begin()
    counted = 0
    while (given := line.next(exam_id)) is not None:
        line.judge(exam_id, line.run(given, Try()))
        counted += 1
    edit: Json = {"task_family": "exact_edit", "exercise": 0}
    trial = line.next(exam_id, again=edit)
    assert trial["counts"] is False
    # The server of the model breaks in it, as the runtime writes that down.
    broken = line.run(trial, Try(end=Task(state="failed", reason="provider_unavailable")))
    said = refused(lambda: line.judge(exam_id, broken), "ERR_ABILITY_UNMEASURED")
    assert "not the doing of the model" in said
    assert "goes on" in said
    # Another one is given, and the command line has no money left for it.
    assert line.next(exam_id, again=edit | {"exercise": 1})["exercise"] == 1
    receipt = line.end(exam_id)["receipt"]
    assert len(receipt["attempts"]) == counted
    assert line.level() == (0, "measured")


def test_nobody_repeats_a_measurement_until_it_is_good(
    line: Line, home: Path, tmp_path: Path
) -> None:
    """Five of them are dropped at their first wrong answer, and then comes one without a fault."""
    for number in range(5):
        one = Line(home, tmp_path / f"dropped-{number}")
        exam_id = one.begin_after()
        assert one.judge(exam_id, one.run(one.next(exam_id), Try()))["passed"] is False
        one.system.close()
    measured_in(line.system, home, MODEL, "good", (12, 12, 12))
    said = line.system.call("ability.level", MODEL.named())
    assert (said["level"], said["reason"]) == (0, "measured")
    assert said["held_by"] == ["small_change"]
    evidence = said["evidence"]
    assert (evidence["measurements"], evidence["broken_off"]) == (6, 5)
    counted = {
        one["task_family"]: (one["attempts"], one["passed"]) for one in evidence["exercises"]
    }
    assert counted == {"small_change": (17, 12), "no_solution": (12, 12), "large_change": (12, 12)}
    # More evidence helps, because it is more and not because it is newer.
    measured_in(line.system, home, MODEL, "more", (12, 12, 12))
    assert line.level() == (2, "measured")
