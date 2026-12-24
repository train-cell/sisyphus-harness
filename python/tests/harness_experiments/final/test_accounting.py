"""Every attempt is in the count once, unknown numbers stay unknown, and Greek tasks are compared
with their English twins (plan §11.3, H8, §0.15, card M8.4). The stored results are read as they
are; a test that needs a missing attempt makes one by saving the result again through the real
writer."""

from __future__ import annotations

import shutil
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import pytest
from harness_eval.report.recorded import load as load_record
from harness_experiments.final.accounting import (
    check_record_counts,
    check_result_counts,
    money_text,
    number_text,
    success_cost_text,
)
from harness_experiments.final.build import build_text
from harness_experiments.final.errors import FinalError
from harness_experiments.final.greek import twins
from harness_experiments.kernel import ROOT
from harness_experiments.result import load, save

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
DATA = ("evals/dev/arms/recorded", "evals/experiments/recorded", "evals/experiments/final")


def test_every_attempt_of_every_stored_result_is_in_the_count() -> None:
    for name in ("e1", "e2", "e3", "e4", "e5"):
        check_result_counts(load(ROOT / f"evals/experiments/recorded/{name}.json"))
    check_record_counts(load_record(ROOT / "evals/dev/arms/recorded"))


def test_a_missing_attempt_stops_the_build(tmp_path: Path) -> None:
    for folder in DATA:
        shutil.copytree(ROOT / folder, tmp_path / folder)
    path = tmp_path / "evals/experiments/recorded/e2.json"
    result = load(path)
    # One attempt less, saved again by the real writer, so that the file itself is valid.
    save(replace(result, attempts=result.attempts[:-1]), path)
    with pytest.raises(FinalError, match="ERR_FINAL_ATTEMPTS"):
        build_text(tmp_path, NOW)


def test_a_group_without_a_success_is_undefined_with_its_totals() -> None:
    assert success_cost_text(0.02, 4) == "$0.0050"
    assert success_cost_text(0.02, 0) == "undefined (totals: $0.0200, 0 successes)"


def test_unknown_stays_unknown_and_is_never_zero() -> None:
    assert number_text(None) == "unknown"
    assert number_text(0) == "0"
    assert money_text(None) == "unknown"
    assert money_text(0.0) == "0.0000"
    assert success_cost_text(None, 3) == "unknown"
    assert success_cost_text(None, 0) == "undefined (totals: unknown, 0 successes)"


def test_greek_tasks_are_compared_with_their_english_twins() -> None:
    result = load(ROOT / "evals/experiments/recorded/e2.json")
    pairs = twins(result.protocol["tasks"])
    assert ("callers-el", "callers-en") in pairs
    assert ("symbols-el", "symbols-en") in pairs
    assert all(greek.endswith("-el") for greek, _ in pairs)


def test_greek_task_names_pass_the_comparison_and_the_checks() -> None:
    names = ["καλημέρα-el", "καλημέρα-en", "ts-title-bugfix-gr", "ts-title-bugfix", "μόνο-el"]
    assert twins(names) == [
        ("καλημέρα-el", "καλημέρα-en"),
        ("ts-title-bugfix-gr", "ts-title-bugfix"),
    ]
