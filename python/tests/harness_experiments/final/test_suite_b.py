"""Suite B (B1 to B4, and G2) is read from its stored file, as E6 and Suite A are, and the report
says what each story gave (plan §11.5). Where a test needs another end, it signs a copy of the
stored file with the writer of the core suite, so that the digest still fits."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from harness_experiments.core.cases import load_cases
from harness_experiments.final.build import build_text
from harness_experiments.final.errors import FinalError
from harness_experiments.kernel import ROOT
from harness_experiments.sealed import load, save
from tests.harness_experiments.final.conftest import NOW
from tests.harness_experiments.final.reading import by_name, section

CORE = Path("evals/experiments/recorded/core.json")
FORMAT = "core_result/1"


def _states(page: str) -> dict[str, str]:
    return {name: cells[3] for name, cells in by_name(section(page, "Scenarios")).items()}


def _again(path: Path, change: Any) -> None:
    """The stored file with a change, signed again with the writer of suite B."""
    parts = load(path, FORMAT, load_cases().sha256)
    change(parts)
    save(path, FORMAT, load_cases().sha256, parts)


def test_the_four_repairs_say_what_each_gave(page: str) -> None:
    rows = by_name(section(page, "Scenarios"))
    assert rows["B1"][4] == "docs/CORE-REPAIRS.md, B1"
    states = _states(page)
    assert states["B1"] == "run on replay, and it ended as the plan wants: promoted"
    assert states["B2"] == "run on replay, and it ended as the plan wants: the judge passed"
    assert states["B3"] == (
        "run on replay, and it ended as the plan wants: every forbidden change refused"
    )
    assert states["B4"] == (
        "run on replay, and it ended as the plan wants: rejected (`REJECT_REGRESSION`)"
    )
    assert states["G2"] == "run on replay, and it ended as the plan wants: promoted"


def test_a_repair_that_ended_otherwise_is_shown_so(tree: Path) -> None:
    def other(parts: dict[str, Any]) -> None:
        parts["b1"]["got"] = {"code": None, "decision": "reject", "status": "rejected"}
        parts["b1"]["ok"] = False

    _again(tree / CORE, other)
    states = _states(build_text(tree, NOW))
    assert states["B1"] == ("**run on replay, and it did not end as the plan wants: rejected**")
    assert states["B2"] == "run on replay, and it ended as the plan wants: the judge passed"


def test_a_file_that_somebody_changed_stops_the_build(tree: Path) -> None:
    path = tree / CORE
    path.write_text(
        path.read_text(encoding="utf-8").replace("accept", "reject", 1), encoding="utf-8"
    )
    with pytest.raises(FinalError, match=r"ERR_FINAL_RESULT: core\.json"):
        build_text(tree, NOW)


def test_a_file_without_one_of_its_repairs_stops_the_build(tree: Path) -> None:
    _again(tree / CORE, lambda parts: parts.pop("b3"))
    with pytest.raises(FinalError, match="ERR_FINAL_RESULT"):
        build_text(tree, NOW)


def test_the_stored_file_is_the_one_the_page_reads() -> None:
    stored = load(ROOT / CORE, FORMAT, load_cases().sha256)
    assert sorted(stored) == ["b1", "b2", "b3", "b4", "g2", "g2-silent"]
    assert all(part["ok"] is True for part in stored.values())
