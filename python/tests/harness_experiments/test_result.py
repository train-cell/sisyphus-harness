"""When an experiment has a winner (plan §11.4). The statistics of the Arena decide, and what is
tested here is that the experiments give them the right numbers and pass their word on."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from harness_experiments.errors import ExperimentError
from harness_experiments.result import Result, load, save
from harness_experiments.summary import arm_numbers, left_out, overhead, plain
from tests.harness_experiments.made import result

GAINS_LITTLE = "it gains nothing, or no more than two runs of the same arm differ by themselves"


def _swing(task: int, turn: int) -> int:
    """Noise that is always the same: between 0 and 240 tokens."""
    return ((task * 7 + turn * 13) % 9) * 30


def _clear(arm: str, task: int, turn: int) -> tuple[int, bool]:
    base = 1000 + _swing(task, turn) // 10
    return (base // 2 if arm == "other" else base), True


def _noise_only(arm: str, task: int, turn: int) -> tuple[int, bool]:
    """The candidate needs half, and the baseline differs from itself by more than that."""
    if arm == "other":
        return 500, True
    # In most tasks the second run of the baseline needs nearly nothing, by luck.
    return (50 if arm == "baseline-again" and task % 4 else 1000), True


def _worse(arm: str, _task: int, _turn: int) -> tuple[int, bool]:
    return (2000 if arm == "other" else 1000), True


def _cheap_and_wrong(arm: str, task: int, _turn: int) -> tuple[int, bool]:
    return (500, task % 2 == 0) if arm == "other" else (1000, True)


def test_a_clear_gain_in_enough_tasks_is_a_win() -> None:
    word, reasons = result(_clear).verdict("other")
    assert word == "win", reasons


def test_the_same_gain_in_too_few_tasks_is_undecided() -> None:
    word, reasons = result(_clear, tasks=4, repetitions=3).verdict("other")
    assert word == "undecided"
    assert any("12 pairs" in reason and "125" in reason for reason in reasons), reasons


def test_each_reason_is_said_once() -> None:
    # Without a solved task no number has a value for each of them, and all for the same reason.
    measure = {"primary": "success", "target": 1.0, "allowed": {"tokens": 1.5, "cost": 1.5}}
    measure |= {"limit": 4, "margin": 0.1}
    made = result(lambda arm, *_: (1000, arm != "other"), tasks=4, measure=measure)
    _, reasons = made.verdict("other")
    assert any("no verified success" in reason for reason in reasons)
    assert len(reasons) == len(set(reasons))


def test_a_gain_that_is_only_noise_is_undecided() -> None:
    made = result(_noise_only)
    word, reasons = made.verdict("other")
    assert word == "undecided"
    assert GAINS_LITTLE in reasons
    # Without that noise the same gain is a win, so it is the noise that decides here.
    calm = result(lambda arm, *_: (500 if arm == "other" else 1000, True))
    assert calm.verdict("other")[0] == "win"


def test_a_loss_is_not_said_to_be_as_small_as_the_noise() -> None:
    """The judge says of every candidate without a gain that its difference is not larger than the
    noise. Twice the tokens, between two runs that are the same, are a larger difference."""
    word, reasons = result(_worse, tasks=6, repetitions=3).verdict("other")
    assert word == "undecided"
    assert not any("the difference is not larger" in reason for reason in reasons), reasons
    assert GAINS_LITTLE in reasons


def test_more_tokens_are_no_win_and_so_are_few_tokens_for_wrong_answers() -> None:
    assert result(_worse).verdict("other")[0] == "no win"
    assert result(_cheap_and_wrong).verdict("other")[0] == "no win"


def test_one_hidden_note_among_the_hits_ends_it_whatever_the_numbers_say() -> None:
    """stands in: a leak, because the memory program has none that a test could cause."""
    made = result(_clear, specials=["leaks"])
    assert made.verdict("other")[0] == "win"
    at = next(i for i, item in enumerate(made.attempts) if item.arm == "other")
    leaked = replace(made.attempts[at], specials={"leaks": 1.0})
    word, reasons = replace(
        made, attempts=(*made.attempts[:at], leaked, *made.attempts[at + 1 :])
    ).verdict("other")
    assert word == "no win"
    assert reasons[0] == "1 hidden or unconfirmed notes were shown, and none is allowed"


def test_a_task_without_a_usual_value_leaves_everything_undecided() -> None:
    made = result(_clear)
    first = replace(made.attempts[0], fresh_tokens=None, outcome="crashed", why="it crashed")
    broken = replace(made, attempts=(first, *made.attempts[1:]))
    word, reasons = broken.verdict("other")
    assert (word, broken.evaluation) == ("undecided", None)
    assert "task-00" in reasons[0]


def test_one_unknown_number_makes_a_sum_unknown_and_not_smaller() -> None:
    made = result(_clear, tasks=2, repetitions=1)
    attempts = tuple(
        replace(item, fresh_tokens=None, usd=None) if item.arm == "other" else item
        for item in made.attempts
    )
    numbers = arm_numbers(replace(made, attempts=attempts), "other")
    assert (numbers["fresh_tokens"], numbers["usd"]) == (None, None)
    assert (numbers["cached_tokens"], numbers["attempts"]) == (0, 2)


def test_the_experiment_counts_its_own_time_apart() -> None:
    made = result(_clear, tasks=2, repetitions=1)
    cost = overhead(made)
    assert cost["program_ms"] == 8 * 1000
    assert cost["around_ms"] == 8 * 100
    assert cost["elapsed_ms"] == 4_000_000
    assert cost["arena_ms"] == 4_000_000 - 8_000 - 800
    assert cost["earlier_attempts"] == 2


def test_an_attempt_that_does_not_count_is_named_with_its_reason() -> None:
    made = result(_clear, tasks=2, repetitions=1)
    lost = replace(made.attempts[-1], outcome="crashed", incident=True, why="somebody stopped it")
    (told,) = left_out(replace(made, attempts=(*made.attempts[:-1], lost)))
    assert (told["counts_as_failure"], told["why"]) == (False, "somebody stopped it")


def test_a_stored_result_is_the_same_result(tmp_path: Path) -> None:
    made = result(_clear, tasks=2, repetitions=1)
    save(made, tmp_path / "e1.json")
    read = load(tmp_path / "e1.json")
    assert read.to_json() == made.to_json()
    assert plain(read) == plain(made)
    assert isinstance(read, Result)


def test_a_stored_result_with_a_number_changed_by_hand_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "e1.json"
    save(result(_clear, tasks=2, repetitions=1), path)
    text = path.read_text(encoding="utf-8")
    for old, new in (('"solved"', '"failed"'), (",500,", ",400,"), ("08:00:00Z", "07:00:00Z")):
        assert old in text
        path.write_text(text.replace(old, new, 1), encoding="utf-8")
        with pytest.raises(ExperimentError, match="changed after it was written") as refused:
            load(path)
        assert refused.value.code == "ERR_EXPERIMENT_RECORD"


@pytest.mark.parametrize("text", ["", "[]", "{}", '{"format": "experiment_result/0"}'])
def test_a_broken_result_is_refused(tmp_path: Path, text: str) -> None:
    path = tmp_path / "e1.json"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ExperimentError) as refused:
        load(path)
    assert refused.value.code == "ERR_EXPERIMENT_RECORD"
