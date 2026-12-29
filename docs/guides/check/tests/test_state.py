"""The state in both READMEs is what the evidence ledger said at the commit that they name (R69)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from doc_check.state import (
    HANDOFF,
    LEDGER,
    PAGES,
    filled,
    named_commit,
    parts_of,
    rows_of,
    state_at,
)
from harness_experiments.final.sources import CLAIMS

ROOT = Path(__file__).resolve().parents[4]
LEDGER_TEXT = (ROOT / LEDGER).read_text(encoding="utf-8")
HANDOFF_TEXT = (ROOT / HANDOFF).read_text(encoding="utf-8")
MADE_UP = """| Chunk | Claim | Label | Command | Result | Commit |
| ----- | ----- | ----- | ------- | ------ | ------ |
| M0.1 | a | tested-isolated | `x` | 3 steps passed, 5 tests passed | aaaaaaaaaaaa |
| gate-M0 | b, with M1.1 in its words | tested-isolated | `x` | 1200 tests passed | bbbbbbbbbbbb |
| M1.1 | c | tested-isolated | `x` | 1300 tests passed, 2 skipped | cccccccccccc |
"""
TABLE = "| M0.1 | a | done |\n| M1.1 | b | done |\n| M1.2 | c | building |\n"


def text(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8")


@pytest.mark.parametrize("name", PAGES)
def test_a_readme_says_what_the_ledger_said_at_the_commit_that_it_names(name: str) -> None:
    page = text(name)

    assert filled(name, page, state_at(LEDGER_TEXT, HANDOFF_TEXT, named_commit(page))) == page


def test_both_name_the_same_commit() -> None:
    assert named_commit(text(PAGES[0])) == named_commit(text(PAGES[1]))


def test_the_page_about_real_tests_names_a_check_with_the_number_that_it_had() -> None:
    page = re.sub(r"\s+", " ", text("docs/guides/REAL-TESTS.md"))
    found = re.search(r"([\d,]+) in the full check at `([0-9a-f]{12})`", page)

    assert found is not None
    assert state_at(LEDGER_TEXT, HANDOFF_TEXT, found[2]).tests == int(found[1].replace(",", ""))


def test_a_later_row_changes_nothing_for_an_earlier_commit() -> None:
    first = state_at(MADE_UP, TABLE, "bbbbbbbbbbbb")
    last = state_at(MADE_UP, TABLE)

    assert (first.done, first.gates, first.tests) == ({0: 1, 1: 0}, frozenset({0}), 1200)
    assert (last.done, last.gates, last.tests) == ({0: 1, 1: 1}, frozenset({0}), 1300)
    assert last.parts == {0: 1, 1: 2} and last.commit == "cccccccccccc"
    assert (first.row, last.row) == ("gate-M0", "M1.1")


@pytest.mark.parametrize("row", ["gate-M4", "M8.2"])
def test_the_page_names_the_row_too_so_that_the_final_report_finds_the_number(row: str) -> None:
    """`harness_experiments.final` takes the number of tests from the row that the README names."""
    commit = next(cells[-1] for cells in rows_of(LEDGER_TEXT) if cells[0] == row)
    page = filled(PAGES[0], text(PAGES[0]), state_at(LEDGER_TEXT, HANDOFF_TEXT, commit))
    claim = next(one for one in CLAIMS if one.file == LEDGER)
    said = re.search(claim.words, page)

    assert said is not None and said["row"] == row
    there = re.search(claim.find.format(row=re.escape(row)), LEDGER_TEXT)
    assert there is not None and there["n"] == said["n"].replace(",", "")


def test_a_commit_that_no_row_has_is_an_error() -> None:
    with pytest.raises(ValueError, match="no row with the commit"):
        state_at(MADE_UP, TABLE, "dddddddddddd")


@pytest.mark.parametrize("name", PAGES)
def test_the_newest_state_reaches_each_place_of_a_page(name: str) -> None:
    """A page of an old state, and one that has lost a place."""
    page = text(name)
    first = filled(name, page, state_at(LEDGER_TEXT, HANDOFF_TEXT, rows_of(LEDGER_TEXT)[5][-1]))

    assert first != page and named_commit(first) == rows_of(LEDGER_TEXT)[5][-1]
    assert filled(name, first, state_at(LEDGER_TEXT, HANDOFF_TEXT, named_commit(page))) == page
    with pytest.raises(ValueError, match="there should be"):
        filled(name, page.replace("| M3 · ", "| M3 "), state_at(LEDGER_TEXT, HANDOFF_TEXT))


def test_the_plan_has_61_parts_in_nine_stages() -> None:
    assert sum(parts_of(HANDOFF_TEXT).values()) == 61 and len(parts_of(HANDOFF_TEXT)) == 9
