"""The registry says which results and scenarios the final report expects, and the report reads what
is there (plan §11.5, §11.6, Appendix J5, card M8.4). Only data is changed in these tests."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.final.build import build_text
from harness_experiments.final.errors import FinalError
from harness_experiments.final.proofs import check_rows, not_seen
from harness_experiments.final.registry import REGISTRY, load_registry
from harness_experiments.kernel import ROOT
from tests.harness_experiments.final.conftest import NOW
from tests.harness_experiments.final.reading import by_name, section

RECORDED = Path("evals/experiments/recorded")
CHUNKS = {
    **dict.fromkeys(("e1", "e2", "e3", "e4", "e5"), "M2.8"),
    **{"e6": "M4.8", "suite-a": "M4.8", "core": "M5.3", "g1": "M5.2"},
}


def _change(root: Path, change: Callable[[dict[str, Any]], None]) -> None:
    value = json.loads((root / REGISTRY).read_text(encoding="utf-8"))
    change(value)
    (root / REGISTRY).write_text(json.dumps(value), encoding="utf-8")


def _scenario(value: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = next(item for item in value["scenarios"] if item["id"] == name)
    return found


def _state(page: str, name: str) -> str:
    return by_name(section(page, "Status at a glance"))[name][1]


def test_the_registry_names_every_result_its_file_its_question_and_its_chunk() -> None:
    registry = load_registry(ROOT)
    assert {item.id: item.chunk for item in registry.results} == CHUNKS
    for item in registry.results:
        assert item.file == f"{RECORDED}/{item.id}.json"
        assert len(item.answers) > 20
    assert {item.id for item in registry.measures} == {"local-speed", "prompt-size"}


def test_every_test_that_shows_a_scenario_is_there_and_its_row_names_it() -> None:
    scenarios = load_registry(ROOT).scenarios
    check_rows(ROOT, scenarios)
    tests = [test for one in scenarios for proof in one.proofs for test in proof.tests]
    assert len(tests) >= 14
    for test in tests:
        # The name of a test can be put together when it runs, that of its group is written out.
        path, _, name = test.partition("::")
        assert name.split(" > ")[0] in (ROOT / path).read_text(encoding="utf-8"), test


@pytest.mark.parametrize(
    ("change", "says"),
    [
        (lambda value: value["results"][0].update(file="../../../etc/e1.json"), "must lie in"),
        (lambda value: value["results"][5].update(reader="suite"), "reader 'suite' is unknown"),
        (lambda value: _scenario(value, "A3").update(suite="suite-a"), "exactly one of"),
        (lambda value: _scenario(value, "A3").pop("proof"), "exactly one of"),
        (lambda value: _scenario(value, "A1").update(suite="e1"), "no result with parts"),
        (lambda value: _scenario(value, "A5").update(proof=[]), "a proof is a list"),
        (lambda value: value["scenarios"].append(value["scenarios"][0]), "twice"),
    ],
)
def test_a_registry_with_a_wrong_line_is_refused(
    tree: Path, change: Callable[[dict[str, Any]], None], says: str
) -> None:
    _change(tree, change)
    with pytest.raises(FinalError) as found:
        load_registry(tree)
    assert found.value.code == "ERR_FINAL_REGISTRY" and says in found.value.message


def test_a_proof_stops_the_build_when_its_row_is_gone_open_or_about_something_else(
    tree: Path,
) -> None:
    trace = tree / "docs/trace/M4.4.md"
    text = trace.read_text(encoding="utf-8")
    line = next(line for line in text.splitlines() if line.startswith("| M4.4-R24 |"))
    test = "crates/harness-kernel/tests/last_good.rs::a_file_that_a_person_has_edited_stays"
    for other, says in (
        ("", "has no row M4.4-R24"),
        (line.removesuffix("| pass |") + "| open |", "M4.4-R24 is open"),
        (line.replace(test, "crates/other.rs::other"), "does not name"),
    ):
        assert other != line
        trace.write_text(text.replace(line, other), encoding="utf-8")
        with pytest.raises(FinalError) as found:
            build_text(tree, NOW)
        assert found.value.code == "ERR_FINAL_PROOF" and says in found.value.message


def test_a_test_counts_only_when_the_last_full_check_saw_it_pass(tmp_path: Path) -> None:
    scenarios = load_registry(ROOT).scenarios
    tests = [test for one in scenarios for proof in one.proofs for test in proof.tests]
    path = tmp_path / "last-full.json"
    assert not_seen(path, scenarios) is None

    def write(mode: str, ran: dict[str, str]) -> None:
        path.write_text(json.dumps({"mode": mode, "tests": ran}), encoding="utf-8")

    write("full", dict.fromkeys(tests, "passed"))
    assert not_seen(path, scenarios) == []
    write("full", {**dict.fromkeys(tests[1:], "passed"), tests[1]: "skipped"})
    assert not_seen(path, scenarios) == [f"A3: {tests[0]}", f"A3: {tests[1]}"]
    # A check of a part is no full check, and a damaged record is no yes.
    write("partial", dict.fromkeys(tests, "passed"))
    assert not_seen(path, scenarios) is None
    path.write_text("{", encoding="utf-8")
    with pytest.raises(FinalError, match="ERR_FINAL_PROOF"):
        not_seen(path, scenarios)


def test_a_test_with_several_cases_counts_when_every_case_has_passed(tmp_path: Path) -> None:
    """pytest names each case, `test_x[0-ring_1]`, and the trace names the test."""
    scenarios = load_registry(ROOT).scenarios
    tests = [test for one in scenarios for proof in one.proofs for test in proof.tests]
    cases = next(test for test in tests if test.endswith("change_at_each_level"))
    path = tmp_path / "last-full.json"

    def found(**ran: str) -> list[str] | None:
        others = dict.fromkeys((test for test in tests if test != cases), "passed")
        named = {f"{cases}[{case}]": result for case, result in ran.items()}
        value = {"mode": "full", "tests": {**others, **named}}
        path.write_text(json.dumps(value), encoding="utf-8")
        return not_seen(path, scenarios)

    assert found(one="passed", two="passed") == []
    assert found(one="passed", two="failed") == [f"A7: {cases}"]
    assert found() == [f"A7: {cases}"]


def test_check_complete_names_everything_that_is_missing(tree: Path) -> None:
    (tree / RECORDED / "e6.json").unlink()
    command = [sys.executable, "-m", "harness_experiments.final", "check", "--complete"]
    done = subprocess.run(
        [*command, "--root", str(tree)], capture_output=True, text=True, check=False
    )
    assert done.returncode == 1
    line = next(line for line in done.stderr.splitlines() if "ERR_FINAL_INCOMPLETE" in line)
    assert "e6 (M4.8)" in line
    # Suite B is stored, and G2 is one of its stories.
    assert not [name for name in ("A3", "A5", "A9", "G2", "G4", "suite-a") if name in line]


def test_a_missing_result_says_not_run_yet_and_who_brings_it(tree: Path) -> None:
    for name in ("e4", "e6", "suite-a", "g1"):
        (tree / RECORDED / f"{name}.json").unlink()
    page = build_text(tree, NOW)
    assert _state(page, "E4") == "not run yet, expected from M2.8"
    for label in ("E6", "Suite A"):
        assert _state(page, label) == "not run yet, expected from M4.8"
    assert _state(page, "G1") == "not run yet, expected from M5.2"
    experiments = by_name(section(page, "Experiments (§11.6)"))
    assert experiments["E6"][4] == experiments["E4"][4] == "not run yet"
    for name in ("A1", "G1"):
        assert by_name(section(page, "Scenarios"))[name][3] == "not run yet"
    assert _state(page, "17 scenarios") == "5 run on replay, 8 shown by tests, 4 not run yet"


def test_a_scenario_without_a_run_and_a_test_says_who_brings_it(tree: Path) -> None:
    """No scenario of today is open. One that is opened again is no `done` by silence."""

    def open_again(value: dict[str, Any]) -> None:
        one = _scenario(value, "G2")
        del one["suite"]
        one["chunk"] = "gate-M5"

    assert load_registry(tree).missing(tree) == ()
    _change(tree, open_again)
    assert load_registry(tree).missing(tree) == ("G2 (gate-M5)",)
    cells = by_name(section(build_text(tree, NOW), "Scenarios"))["G2"]
    assert cells[3:5] == ["not run yet", "expected from the gate of M5"]


@pytest.mark.parametrize("name", ["e3", "e6", "suite-a", "g1"])
def test_a_result_that_does_not_read_stops_the_build(tree: Path, name: str) -> None:
    (tree / RECORDED / f"{name}.json").write_text("not a result\n", encoding="utf-8")
    with pytest.raises(FinalError, match="ERR_FINAL_RESULT"):
        build_text(tree, NOW)


def test_a_result_with_another_id_than_its_registry_line_stops_the_build(tree: Path) -> None:
    shutil.copy(tree / RECORDED / "e1.json", tree / RECORDED / "e2.json")
    with pytest.raises(FinalError, match=r"holds e1, the registry expects e2"):
        build_text(tree, NOW)
