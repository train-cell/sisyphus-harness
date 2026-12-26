"""A target of §1.2 gets its word from the statistics and never from a few lucky numbers (plan
§1.2, §4 rule 6, §11.4). The results here are made with numbers that the test chooses
(`made.py`); the judge that reads them is the real one."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest
from harness_eval.stats import Metric
from harness_experiments.final.greek import gap
from harness_experiments.final.inputs import Inputs, read_inputs
from harness_experiments.final.targets import (
    NOT_MEASURED,
    NOT_REACHED,
    REACHED,
    UNDECIDED,
    Target,
    greek_word,
    is_plain,
    targets,
)
from harness_experiments.kernel import ROOT
from harness_experiments.result import Result
from tests.harness_experiments.made import result


@pytest.fixture(scope="module")
def stored() -> Inputs:
    return read_inputs(ROOT)


def _with(stored: Inputs, *results: Result) -> Inputs:
    """The page's inputs with these results in the place of E1, E2 and so on."""
    names = ("e1", "e2", "e3", "e4", "e5")
    return replace(stored, results=dict(zip(names, results, strict=False)))


def _tokens(inputs: Inputs) -> Target:
    return targets(inputs)[1]


def _saves(share: float) -> Callable[[str, int, int], tuple[int, bool]]:
    """The candidate needs this share of the tokens of the baseline, with a little spread."""

    def tokens(arm: str, task: int, turn: int) -> tuple[int, bool]:
        base = 1000 + 10 * ((task + turn) % 3)
        return (int(base * share) if arm == "other" else base), True

    return tokens


def test_a_win_with_enough_pairs_and_a_bound_below_the_cut_reaches_the_target(
    stored: Inputs,
) -> None:
    found = _tokens(_with(stored, result(_saves(0.3))))
    assert found.status == REACHED, found.source
    assert "`other`: win, at most 0.758 times" in found.source


def test_a_win_whose_bound_is_above_the_cut_does_not_reach_the_target(stored: Inputs) -> None:
    """Half of the tokens in 160 pairs is a win of the experiment. That it is 15 percent less is
    not proven by that: the bound says that it can be 2 percent."""
    made = result(_saves(0.5))
    assert made.verdict("other")[0] == "win"
    found = _tokens(_with(stored, made))
    assert found.status == UNDECIDED
    assert "at most 0.978 times. Wanted: a win with at most 0.85 times" in found.source
    assert "missing" not in found.source


def test_a_candidate_that_surely_needs_more_does_not_reach_the_target(stored: Inputs) -> None:
    assert _tokens(_with(stored, result(_saves(2.5)))).status == NOT_REACHED


def test_a_few_pairs_with_a_large_gain_stay_undecided_and_say_how_many_are_missing(
    stored: Inputs,
) -> None:
    found = _tokens(_with(stored, result(_saves(0.5), tasks=5, repetitions=3)))
    assert found.status == UNDECIDED
    assert "15 of at least 125 pairs, so 110 are missing" in found.source


@pytest.mark.parametrize(("lost", "verdict"), [(5, "no win"), (8, "undecided")])
def test_a_low_bound_without_a_registered_win_reaches_nothing(
    stored: Inputs, lost: int, verdict: str
) -> None:
    """Hardly any tokens, and one task of five or of eight is lost. The bound of the ratio is far
    below the cut, and the judge gives no win."""

    def tokens(arm: str, task: int, turn: int) -> tuple[int, bool]:
        return (20, task % lost != 0) if arm == "other" else (1000, True)

    made = result(tokens)
    assert made.evaluation is not None
    effect = made.evaluation.of("other").ratios[Metric.TOKENS].per_solved
    assert effect is not None and effect.upper is not None and effect.upper < 0.7
    assert made.verdict("other")[0] == verdict
    assert _tokens(_with(stored, made)).status == UNDECIDED


def test_a_baseline_with_a_feature_on_is_not_our_plain_baseline(stored: Inputs) -> None:
    """The same win, but over a program that has something switched on."""
    made = result(_saves(0.5))
    arms: dict[str, Any] = {
        name: {**arm, "setup": {"flags": ["orchestration.parallel"]}}
        for name, arm in made.settings["arms"].items()
    }
    other = replace(made, settings={**made.settings, "arms": arms})
    assert is_plain(made) and not is_plain(other)
    found = _tokens(_with(stored, other))
    assert found.status == NOT_MEASURED
    assert "E1 compares ways of working that all have a feature switched on" in found.source


def test_an_experiment_about_something_else_says_nothing_about_tokens(stored: Inputs) -> None:
    """The best number of many is no result: only the declared measure counts."""
    made = result(_saves(0.5))
    measure = {**made.settings["measure"], "primary": Metric.TIME.value}
    other = replace(made, settings={**made.settings, "measure": measure})
    assert _tokens(_with(stored, other)).status == NOT_MEASURED


def test_one_that_is_proven_to_miss_does_not_speak_for_the_others(stored: Inputs) -> None:
    inputs = _with(stored, result(_saves(2.5)), result(_saves(0.5), tasks=5, repetitions=3))
    assert _tokens(inputs).status == UNDECIDED


def _greek(twins: int, runs: int, *, lost: int = 0) -> tuple[str, str]:
    """`twins` pairs of tasks, each run `runs` times in both languages. In the first `lost` of them
    every Greek run fails."""
    couples = [(f"t{number}-el", f"t{number}-en") for number in range(twins)]
    marks = [
        (name, not (name.endswith("-el") and number < lost))
        for number, couple in enumerate(couples)
        for name in couple
        for _ in range(runs)
    ]
    return greek_word(gap([(couples, marks)]))


def test_no_gap_in_two_pairs_of_twins_proves_nothing() -> None:
    word, why = _greek(2, 3)
    assert word == UNDECIDED
    assert "119 more pairs and 27 more twins" in why


def test_no_gap_is_proven_only_with_enough_families_and_pairs() -> None:
    assert _greek(28, 5)[0] == UNDECIDED
    assert _greek(29, 4)[0] == UNDECIDED
    word, why = _greek(29, 5)
    assert word == REACHED and "10 points allowed" in why


def test_a_gap_that_is_proven_is_not_reached_and_a_possible_one_is_undecided() -> None:
    assert _greek(30, 5, lost=15)[0] == NOT_REACHED
    word, why = _greek(30, 5, lost=2)
    assert word == UNDECIDED and "a bound within 10 points" in why


def test_without_twins_nothing_is_measured() -> None:
    assert greek_word(gap([])) == (
        NOT_MEASURED,
        "no Greek task of the experiments has an English twin",
    )
