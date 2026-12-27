"""E6, G1 and Suite A are read from their stored parts, and a part counts by its end (plan §11.5,
§11.6). Where a test needs another end, it changes a copy of the stored file and signs it again with
the writer of the pilot."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.report import markdown as md
from harness_experiments.final.build import build_text
from harness_experiments.final.errors import FinalError
from harness_experiments.final.pilots import counted, read_pilot
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.gaps import load_gaps
from harness_experiments.pilot.page import DIGEST, Shelf, store
from harness_protocol import canonical_json
from harness_protocol.canonical import canonical_sha256
from tests.harness_experiments.final.conftest import NOW
from tests.harness_experiments.final.reading import by_name, section
from tests.harness_experiments.growth_made import a_growth

E6 = Path("evals/experiments/recorded/e6.json")
SUITE = Path("evals/experiments/recorded/suite-a.json")


def _again(path: Path, change: Callable[[dict[str, Any]], None]) -> None:
    """The stored file with a change, and with the digest that fits it."""
    value = json.loads(path.read_text(encoding="utf-8"))
    value.pop(DIGEST)
    change(value["parts"])
    value[DIGEST] = canonical_sha256(value)
    path.write_text(canonical_json(value) + "\n", encoding="utf-8")


def test_a_story_that_ended_otherwise_is_shown_so_and_not_as_run(tree: Path) -> None:
    def other(parts: dict[str, Any]) -> None:
        parts["one-protected"]["got"] = {"status": "promoted", "code": None}
        parts["one-protected"]["ok"] = False

    _again(tree / E6, other)
    page = build_text(tree, NOW)
    state = by_name(section(page, "Status at a glance"))["E6"][1]
    assert state == (
        "run on replay; **1 of 5 parts did not end as the plan wants: `one-protected`**"
    )
    story = by_name(section(page, "Experiments (§11.6)"))[
        "Better numbers, and one protected task lost"
    ]
    assert story[1:] == ["rejected (`REJECT_PROTECTED_CASE`)", "promoted", "**no**"]


def test_a_scenario_whose_part_failed_is_not_the_wanted_end(tree: Path) -> None:
    def other(parts: dict[str, Any]) -> None:
        parts["a4"]["checks"][0]["ok"] = False

    _again(tree / SUITE, other)
    page = build_text(tree, NOW)
    states = {name: cells[3] for name, cells in by_name(section(page, "Scenarios")).items()}
    assert states["A4"] == "**run on replay, and it did not end as the plan wants**"
    assert states["A1"] == "run on replay, and it ended as the plan wants"


def test_a_file_that_somebody_changed_stops_the_build(tree: Path) -> None:
    path = tree / E6
    path.write_text(
        path.read_text(encoding="utf-8").replace("REJECT_NOT_FIXED", "REJECT_REGRESSION", 1),
        encoding="utf-8",
    )
    with pytest.raises(FinalError, match=r"ERR_FINAL_RESULT: e6\.json"):
        build_text(tree, NOW)


def test_a_file_without_one_of_its_parts_stops_the_build(tree: Path) -> None:
    _again(tree / E6, lambda parts: parts.pop("worse"))
    with pytest.raises(FinalError, match="ERR_FINAL_RESULT"):
        build_text(tree, NOW)


def test_the_attempts_of_one_trial_are_counted_once(page: str, tree: Path) -> None:
    """Two stories stand on the trial of the change that helps. The stored file has its attempts
    twice, and every attempt is in the count once (§11.3)."""
    stored = json.loads((ROOT / E6).read_text(encoding="utf-8"))["parts"]
    counts = {
        name: sum(sum(ends.values()) for ends in part["attempts"].values())
        for name, part in stored.items()
    }
    assert counts["taken-back"] == counts["kept"]
    once = sum(counts.values()) - counts["taken-back"]
    pilot = read_pilot(ROOT / E6, "e6")
    assert counted(pilot).total() == once == 4410
    assert f"### E6: {md.amount(once)} attempts counted in 4 trials" in page

    def other(parts: dict[str, Any]) -> None:
        parts["taken-back"]["attempts"]["candidate"]["solved"] += 1

    _again(tree / E6, other)
    with pytest.raises(FinalError, match="ERR_FINAL_ATTEMPTS"):
        build_text(tree, NOW)


def test_g1_is_counted_by_its_trials_and_judged_by_its_rule(tree: Path, tmp_path: Path) -> None:
    """Four packs, and two of them came as far as a trial. Every attempt of both is counted."""
    run = tmp_path / "run"
    (run / "results").mkdir(parents=True)
    about = {"quick": False, "gaps": load_gaps().sha256, "program": "ab" * 32, "commit": None}
    (run / "pilot.json").write_text(json.dumps(about), encoding="utf-8")

    def with_result(found: dict[str, Any]) -> str:
        (run / "results" / "g1.json").write_text(json.dumps(found), encoding="utf-8")
        store(run, Shelf(tmp_path / "PILOT.md", tree / "evals/experiments/recorded"))
        return build_text(tree, NOW)

    page = with_result(a_growth())
    assert "### G1: 720 attempts counted in 2 trials" in page
    assert "; G1: 648 of 720; Arena" in page
    assert by_name(section(page, "Scenarios"))["G1"][2] == (
        "run on replay, and it ended as the plan wants"
    )
    assert by_name(section(page, "Status at a glance"))["G1"][0] == (
        "run on replay; it ended as the plan wants"
    )
    bad = a_growth() | {"in_use": ["toolpack-grow-1"]}
    states = by_name(section(with_result(bad), "Scenarios"))
    assert states["G1"][2] == "**run on replay, and it did not end as the plan wants**"
