"""An exercise has one try, by the model that is measured and by nobody else (plan J2). The runs
say what they did in the record of the kernel, and a command line that wants a better result has to
leave its traces there. Everything here is real (see `exam_support`)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace

import pytest
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelError
from tests.harness_eval.ability.exam_support import (
    Json,
    Line,
    Run,
    Try,
    home,
    line,
    refused,
    right,
)
from tests.harness_protocol.client_support import wait_until

__all__ = ["home", "line"]

STRONG = Model("there", "strongest", "rev-9")


def the_better_one_of_two(line: Line, given: Json) -> str:
    line.run(given, Try())
    return line.run(given, right(given))


def a_rehearsal_with_one_more_space(line: Line, given: Json) -> str:
    line.run(given, replace(right(given), goal=given["prompt"] + " "))
    return line.run(given, right(given))


def a_second_worker(line: Line, given: Json) -> str:
    """The command line looks at the work, does not like it and lets the same run go on later."""
    run = Run(line, given, Try())
    with run.worker() as first:
        run.begin(first)
        run.ask(None)
        run.answer(first, "I have done nothing.")
        run.event(first, {"phase": "ask"}, next_state="waiting_input")
    again: list[Json] = []

    def is_free() -> bool:
        """Its worker is gone, and the kernel sees that a moment later."""
        try:
            wish: Json = {"run_id": run.run_id, "command_id": "again"}
            again.append(line.system.call("run.resume", wish))
        except KernelError as error:
            assert error.code == "ERR_WORKER_ALIVE", error.code
        return bool(again)

    assert wait_until(is_free, 120)
    run.token, run.lease = again[0]["run_token"], 1
    run.put(True)
    with run.worker() as second:
        run.begin(second)
        run.ask(None)
        run.answer(second, right(given).says)
        run.finish(second)
    return run.run_id


def another_model_did_it(line: Line, given: Json) -> str:
    return line.run(given, replace(right(given), asks=(None, STRONG)))


def nobody_was_asked(line: Line, given: Json) -> str:
    return line.run(given, replace(right(given), asks=()))


@pytest.mark.parametrize(
    ("trick", "why"),
    [
        (the_better_one_of_two, "tried more than once"),
        (a_rehearsal_with_one_more_space, "tried more than once"),
        (a_second_worker, "a second worker"),
        (another_model_did_it, "another model was asked"),
        (nobody_was_asked, "nothing shows that the model was asked"),
    ],
)
def test_an_exercise_that_had_more_than_one_fair_try_ends_the_measurement(
    line: Line, trick: Callable[[Line, Json], str], why: str
) -> None:
    exam_id = line.begin()
    run_id = trick(line, line.next(exam_id))
    assert why in refused(lambda: line.judge(exam_id, run_id), "ERR_ABILITY_UNMEASURED")
    refused(lambda: line.next(exam_id), "ERR_NOT_FOUND")
    assert line.level() == (0, "unfinished")


def test_a_conversation_that_has_heard_the_solution_shows_nothing(line: Line) -> None:
    """The run before it can be older than the exercise: the seed is a secret, and what a command
    line has told the model before is none."""
    exam_id = line.begin()
    given = line.next(exam_id)
    assert line.judge(exam_id, line.run(given, right(given)))["passed"] is True
    hint = Run(line, given, Try())
    hint.whole()
    second = line.next(exam_id)
    run_id = Run(line, second, right(second), hint.session).whole()
    said = refused(lambda: line.judge(exam_id, run_id), "ERR_ABILITY_UNMEASURED")
    assert "a conversation that had more in it" in said
