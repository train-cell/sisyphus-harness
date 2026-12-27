"""The answer of a model is paid for, so a stop loses none that is there, and nobody is asked more
often than money was set aside for (plan §10.6)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from harness_evolve.propose.answer import LostAnswer, answer_in, answer_of, forget, forget_others
from harness_memory.distill.author import Written

ANSWER = Written("ένα κείμενο", 900, 0.5)


class Stopped(BaseException):
    """The program ends in the middle, as after Ctrl-C."""


class Model:
    """stands in: a model, which is outside of us. It answers, or the program ends meanwhile."""

    def __init__(self, stops: int = 0) -> None:
        self.stops, self.asked = stops, 0

    def __call__(self) -> Written:
        self.asked += 1
        if self.asked <= self.stops:
            raise Stopped
        return ANSWER


def stopped(home: Path, model: Model, times: int) -> None:
    with pytest.raises(Stopped):
        answer_in(home, "run-1", model, times=times)


def test_an_answer_that_is_there_is_never_asked_for_again(tmp_path: Path) -> None:
    model = Model()
    assert answer_in(tmp_path, "run-1", model, times=2) == (ANSWER, 0)
    assert answer_in(tmp_path, "run-1", model, times=2) == (ANSWER, 0)
    assert answer_of(tmp_path, "run-1", model) == ANSWER
    assert model.asked == 1
    # Another run has its own.
    assert answer_of(tmp_path, "run-2", model) == ANSWER
    assert model.asked == 2


def test_an_answer_that_was_lost_is_asked_for_as_often_as_there_is_money(tmp_path: Path) -> None:
    model = Model(stops=1)
    stopped(tmp_path, model, 2)
    # How many were lost is said each time, because nobody knows what those have used.
    assert answer_in(tmp_path, "run-1", model, times=2) == (ANSWER, 1)
    assert answer_in(tmp_path, "run-1", model, times=2) == (ANSWER, 1)
    assert model.asked == 2


def test_with_the_money_for_one_answer_a_lost_one_is_the_end(tmp_path: Path) -> None:
    model = Model(stops=1)
    stopped(tmp_path, model, 1)
    with pytest.raises(LostAnswer):
        answer_of(tmp_path, "run-1", model)
    assert model.asked == 1


def test_a_file_from_before_the_count_is_read_as_one_lost_answer(tmp_path: Path) -> None:
    place = tmp_path / "candidates" / "run-1.answer.json"
    place.parent.mkdir()
    place.write_text(json.dumps({"asked": True}))
    with pytest.raises(LostAnswer):
        answer_of(tmp_path, "run-1", Model())
    assert answer_in(tmp_path, "run-1", Model(), times=2) == (ANSWER, 1)
    # One that was kept before the count has lost nothing.
    place.write_text(json.dumps({"text": "α", "tokens": 1, "cost_usd": None}))
    assert answer_in(tmp_path, "run-1", Model(), times=2) == (Written("α", 1, None), 0)


def test_the_answers_of_trials_that_have_ended_do_not_stay(tmp_path: Path) -> None:
    for run in ("run-1", "run-2", "run-3"):
        answer_of(tmp_path, run, Model())
    forget(tmp_path, "run-1")
    forget(tmp_path, "run-1")
    forget_others(tmp_path, ["run-2"])
    left = [place.name for place in (tmp_path / "candidates").iterdir()]
    assert left == ["run-2.answer.json"]
