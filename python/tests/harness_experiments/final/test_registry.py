"""The registry says which results the final report expects, and the report reads the ones that
are there (plan §11.5, §11.6, card M8.4). Only data is copied in these tests; the code is the real
one."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import pytest
from harness_experiments.final.build import build_text
from harness_experiments.final.errors import FinalError
from harness_experiments.final.registry import load_registry
from harness_experiments.kernel import ROOT
from harness_experiments.result import load, save

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
RESULTS = {"e1", "e2", "e3", "e4", "e5", "e6", "suite-a", "suite-b", "suite-g"}
DATA = ("evals/dev/arms/recorded", "evals/experiments/recorded", "evals/experiments/final")


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    """A copy of the stored data, so that a test can add or remove one result."""
    for folder in DATA:
        shutil.copytree(ROOT / folder, tmp_path / folder)
    return tmp_path


def _registry(root: Path) -> dict[str, object]:
    found: dict[str, object] = json.loads(
        (root / "evals/experiments/final/registry.json").read_text(encoding="utf-8")
    )
    return found


def _row(page: str, label: str) -> str:
    """The first table row that starts with the label, for example `| E6 |`."""
    rows = [line for line in page.splitlines() if line.startswith(f"| {label} |")]
    assert rows, label
    return rows[0]


# stands in: the recorded result of E6, so that the page is tested before and after that run.
def _standin_e6(root: Path) -> None:
    """Stands in for E6 (nobody has run it yet): an E1 result, its id changed, saved again."""
    e1 = load(root / "evals/experiments/recorded/e1.json")
    save(
        replace(e1, settings={**e1.settings, "id": "e6"}),
        root / "evals/experiments/recorded/e6.json",
    )


def test_the_registry_names_every_result_its_file_its_question_and_its_chunk() -> None:
    registry = load_registry(ROOT)
    found = {item.id: item for item in registry.results}
    assert set(found) == RESULTS
    chunks = {name: found[name].chunk for name in sorted(RESULTS)}
    assert chunks == {
        "e1": "M2.8",
        "e2": "M2.8",
        "e3": "M2.8",
        "e4": "M2.8",
        "e5": "M2.8",
        "e6": "M4.8",
        "suite-a": "M4.8",
        "suite-b": "M5.5",
        "suite-g": "M5.6",
    }
    for item in registry.results:
        assert item.file == f"evals/experiments/recorded/{item.id}.json"
        assert len(item.answers) > 20
    assert {item.id for item in registry.scenarios} == {
        f"{letter}{number}" for letter in "ABG" for number in range(1, 5)
    }
    assert {item.id for item in registry.measures} == {"local-speed", "prompt-size"}


def test_a_registry_that_names_a_file_outside_the_recorded_folder_is_refused(tree: Path) -> None:
    value = _registry(tree)
    value["results"][0]["file"] = "../../../etc/e1.json"  # type: ignore[index]
    (tree / "evals/experiments/final/registry.json").write_text(json.dumps(value), encoding="utf-8")
    with pytest.raises(FinalError, match="ERR_FINAL_REGISTRY"):
        load_registry(tree)


def test_check_complete_fails_while_one_result_is_missing() -> None:
    """The real checkout has no E6 and no suite file yet, so the last gate must stay red."""
    command = [sys.executable, "-m", "harness_experiments.final", "check", "--complete"]
    done = subprocess.run(
        [*command, "--root", str(ROOT)], capture_output=True, text=True, check=False
    )
    assert done.returncode == 1
    assert "ERR_FINAL_INCOMPLETE" in done.stderr
    assert "e6" in done.stderr and "suite-a" in done.stderr


def test_a_missing_result_says_not_run_yet() -> None:
    page = build_text(ROOT, NOW)
    for label in ("E6", "Suite A", "Suite B", "Suite G"):
        assert "not run yet" in _row(page, label), label


def test_a_present_result_is_read_and_its_verdict_is_shown(tree: Path) -> None:
    # stands in: no E6 has been run; the file is an E1 result with the id of E6 (data only).
    _standin_e6(tree)
    row = _row(build_text(tree, NOW), "E6")
    assert "not run yet" not in row
    assert "undecided" in row


def test_a_present_suite_file_is_named_with_its_digest_and_not_read(tree: Path) -> None:
    (tree / "evals/experiments/recorded/suite-a.json").write_text(
        '{"format": "suite_result/1", "status": "tested-isolated", "scenarios": {}}\n',
        encoding="utf-8",
    )
    row = _row(build_text(tree, NOW), "Suite A")
    assert "present, not read yet" in row
    assert "not run yet" not in row


def test_a_result_that_does_not_read_stops_the_build(tree: Path) -> None:
    (tree / "evals/experiments/recorded/e6.json").write_text("not a result\n", encoding="utf-8")
    with pytest.raises(FinalError, match="ERR_FINAL_RESULT"):
        build_text(tree, NOW)


def test_a_result_with_another_id_than_its_registry_line_stops_the_build(tree: Path) -> None:
    # The file of E1 under the name of E6: its id says e1, so it is refused.
    shutil.copy(
        tree / "evals/experiments/recorded/e1.json", tree / "evals/experiments/recorded/e6.json"
    )
    with pytest.raises(FinalError, match="ERR_FINAL_RESULT"):
        build_text(tree, NOW)
