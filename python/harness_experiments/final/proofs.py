"""Scenarios that tests show and no stored run (plan Appendix J5, §0.3).

The registry names a row of docs/trace and tests of that row. Two questions are answered here, and
from two places: whether the row names the test and says `pass` (docs/trace, when the page is made),
and whether the test ran and passed in the last full check of this checkout (`.cache/check`, only
when somebody asks with `check`). The second one is no part of the page, because the page has to be
the same in every checkout of the same files.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from harness_experiments.final.errors import FinalError
from harness_experiments.final.registry import Proof, Scenario

TRACES = Path("docs/trace")
LAST_CHECK = Path(".cache/check/last-full.json")
CELL = re.compile(r"(?<!\\)\|")
NAME = re.compile(r"`([^`]+)`")
# pytest names each case of a test, `test_x[0-ring_1]`, and a trace names the test. All cases count.
CASE = re.compile(r"(?<=\w)\[.*\]$")
# The columns of a trace: ID, Plan, Covers, Requirement, Code, Test, Result.
TEST, RESULT, COLUMNS = 5, 6, 7


def check_rows(root: Path, scenarios: Iterable[Scenario]) -> None:
    """Every row that the registry names stands in docs/trace, passes there and names the test."""
    for scenario in scenarios:
        for proof in scenario.proofs:
            _check_row(root, scenario.id, proof)


def _check_row(root: Path, scenario: str, proof: Proof) -> None:
    place = TRACES / f"{proof.row.rpartition('-R')[0]}.md"
    cells = _row(root / place, proof.row)
    if cells is None:
        raise FinalError("ERR_FINAL_PROOF", f"{scenario}: {place} has no row {proof.row}")
    if cells[RESULT] != "pass":
        raise FinalError("ERR_FINAL_PROOF", f"{scenario}: {proof.row} is {cells[RESULT] or 'open'}")
    named = NAME.findall(cells[TEST])
    for test in proof.tests:
        if not any(_is_named(test, name) for name in named):
            raise FinalError("ERR_FINAL_PROOF", f"{scenario}: {proof.row} does not name {test}")


def _is_named(test: str, name: str) -> bool:
    """A row can name every test of a file: `tests/ability.rs::*`."""
    return test == name or (name.endswith("::*") and test.startswith(name[:-1]))


def _row(path: Path, row: str) -> list[str] | None:
    if not path.is_file():
        return None
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith(f"| {row} |"):
            cells = [cell.strip() for cell in CELL.split(line.strip())[1:-1]]
            return cells if len(cells) == COLUMNS else None
    return None


def not_seen(path: Path, scenarios: Iterable[Scenario]) -> list[str] | None:
    """The tests that the full check stored at `path` has not seen pass, each with its scenario.
    None when no full check is stored there, so that nobody takes that for a yes."""
    try:
        value: Any = json.loads(path.read_text(encoding="utf-8"))
        if value["mode"] != "full":
            return None
        ran: dict[str, str] = dict(value["tests"])
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError, ValueError, TypeError, KeyError) as error:
        raise FinalError("ERR_FINAL_PROOF", f"{path.name} is no record of a check") from error
    results: dict[str, set[str]] = {}
    for name, found in ran.items():
        results.setdefault(CASE.sub("", name), set()).add(found)
    return [
        f"{scenario.id}: {test}"
        for scenario in scenarios
        for proof in scenario.proofs
        for test in proof.tests
        if results.get(CASE.sub("", test)) != {"passed"}
    ]
