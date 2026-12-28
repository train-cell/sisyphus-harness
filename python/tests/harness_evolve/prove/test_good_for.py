"""What a change has to show before the gate counts it as better (plan §10.1 step 7, §11.4)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict
from pathlib import Path

import pytest
from harness_eval.gate.trial import FIX
from harness_eval.stats import Metric
from harness_evolve.observe.diagnose import CAPABILITY_GAP, MODEL_LIMIT, WRONG_PROJECT
from harness_evolve.observe.examples import About
from harness_evolve.prove.prover import good_for
from harness_memory.distill.place import keep

CASE = f"case-{'0' * 32}"
SAYS_IT: Mapping[str, object] = {"exempt_reason": "correctness"}


@pytest.fixture
def home(tmp_path: Path) -> Path:
    (tmp_path / "evals" / "cases" / CASE).mkdir(parents=True)
    return tmp_path


def _kept(home: Path, cause: str, at: str | None) -> None:
    about = About(CASE, cause, None, None, at)
    keep(home / "evals" / "cases" / CASE / "case.json", asdict(about))


def test_a_language_that_nobody_read_is_measured_with_the_tasks_that_it_opens(home: Path) -> None:
    """The kernel calls it no wrong result, so its word is missing. A comparison by tokens could
    never find the gain: no task of the open suites asks for this language."""
    _kept(home, CAPABILITY_GAP, "language:go")
    assert good_for(home, CASE, {}, has_own=False) == FIX


def test_what_the_kernel_calls_wrong_has_to_go_right(home: Path) -> None:
    _kept(home, WRONG_PROJECT, "read")
    assert good_for(home, CASE, SAYS_IT, has_own=False) == FIX


def test_what_brings_its_own_examples_has_to_solve_them(home: Path) -> None:
    _kept(home, CAPABILITY_GAP, "tool:unknown")
    assert good_for(home, CASE, {}, has_own=True) == FIX


@pytest.mark.parametrize(
    ("cause", "at"),
    [
        (MODEL_LIMIT, None),
        (CAPABILITY_GAP, "tool:unknown"),
        (CAPABILITY_GAP, None),
        # A language for which there are no examples: a trial of them would have nothing to try.
        (CAPABILITY_GAP, "language:cobol"),
    ],
)
def test_everything_else_has_to_save_tokens(home: Path, cause: str, at: str | None) -> None:
    _kept(home, cause, at)
    assert good_for(home, CASE, {}, has_own=False) == str(Metric.TOKENS)


@pytest.mark.parametrize("case_id", [f"case-{'1' * 32}", "lesson-0-1", "../../secrets"])
def test_a_case_that_nobody_has_shown_says_nothing(home: Path, case_id: str) -> None:
    assert good_for(home, case_id, {}, has_own=False) == str(Metric.TOKENS)
    assert good_for(home, case_id, SAYS_IT, has_own=False) == FIX
