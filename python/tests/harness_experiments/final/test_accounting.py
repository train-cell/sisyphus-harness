"""Every attempt is in the count once, unknown numbers stay unknown, and Greek tasks are compared
with their English twins (plan §11.3, H8, §0.15, card M8.4). The stored results are read as they
are; a test that needs a missing attempt makes one by saving the result again through the real
writer."""

from __future__ import annotations

from collections import Counter
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.report.recorded import load as load_record
from harness_experiments.final.accounting import (
    all_in,
    check_record_counts,
    check_result_counts,
    money_text,
    number_text,
    result_table,
    success_cost_text,
)
from harness_experiments.final.build import build_text
from harness_experiments.final.errors import FinalError
from harness_experiments.final.greek import twins
from harness_experiments.kernel import ROOT
from harness_experiments.result import load, save
from tests.harness_experiments.final.conftest import NOW
from tests.harness_experiments.final.reading import by_name, rows, section


def test_every_attempt_of_every_stored_result_is_in_the_count() -> None:
    for name in ("e1", "e2", "e3", "e4", "e5"):
        check_result_counts(load(ROOT / f"evals/experiments/recorded/{name}.json"))
    check_record_counts(load_record(ROOT / "evals/dev/arms/recorded"))


def test_a_missing_attempt_stops_the_build(tree: Path) -> None:
    path = tree / "evals/experiments/recorded/e2.json"
    result = load(path)
    # One attempt less, saved again by the real writer, so that the file itself is valid.
    save(replace(result, attempts=result.attempts[:-1]), path)
    with pytest.raises(FinalError, match="ERR_FINAL_ATTEMPTS"):
        build_text(tree, NOW)


def test_a_group_without_a_success_is_undefined_with_its_totals() -> None:
    assert success_cost_text(0.02, 4) == "$0.0050"
    assert success_cost_text(0.02, 0) == "undefined (totals: $0.0200, no success)"


def test_unknown_stays_unknown_and_is_never_zero() -> None:
    assert number_text(None) == "unknown"
    assert number_text(0) == "0"
    assert money_text(None) == "unknown"
    assert money_text(0.0) == "0.0000"
    assert success_cost_text(None, 3) == "unknown"
    assert success_cost_text(None, 0) == "undefined (totals: unknown, no success)"


def test_each_way_to_end_has_its_own_column_and_they_add_up() -> None:
    """An attempt that ran out of time or crashed is not hidden among the failed ones."""
    result = load(ROOT / "evals/experiments/recorded/e4.json")
    ends = ["timeout", "crashed", "crashed"]
    changed = []
    for item in result.attempts:
        if item.arm == "always-both" and ends:
            changed.append(replace(item, outcome=ends.pop()))
        else:
            changed.append(item)
    found = by_name(result_table("e4", replace(result, attempts=tuple(changed))))
    assert found["`always-both`"][1:6] == ["21", "18", "0", "1", "2"]
    assert found["`words-first`"][1:6] == ["21", "18", "3", "0", "0"]


def test_the_columns_of_the_page_add_up_to_the_attempts(page: str) -> None:
    text = section(page, "Accounting of every attempt")
    tables = text.split("\n### ")[1:]
    assert [table.split(":")[0] for table in tables] == [
        *("E1", "E2", "E3", "E4", "E5", "E6", "G1", "Arena record")
    ]
    whole = Counter[str]()
    for table in tables:
        name = table.split(":")[0]
        start = 2 if name in ("E6", "G1") else 1
        for cells in rows(table):
            count, *ends = (int(cell.replace(",", "")) for cell in cells[start : start + 5])
            assert count == sum(ends), cells
            whole[name] += count
    assert whole["E6"] == 4410 and whole["Arena record"] == 720 and whole["E1"] == 45
    assert whole["G1"] == 2178 + 888


def test_unknown_money_of_the_evaluation_makes_the_whole_cost_unknown() -> None:
    result = load(ROOT / "evals/experiments/recorded/e3.json")
    assert all_in(result, "by-kind").total is not None
    first = replace(result.attempts[0], usd=None)
    bill = all_in(replace(result, attempts=(first, *result.attempts[1:])), "by-kind")
    assert first.part == "earlier" and bill.attempts is not None
    assert bill.evaluation is None and bill.total is None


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
