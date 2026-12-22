"""The trace fails on missing tests, sections, code, results and chunks (plan §19.3)."""

import json
import subprocess
from pathlib import Path

import pytest
from harness_dev import plan_trace
from harness_dev.plan import load_plan
from harness_dev.repo import code_tree

REPO = Path(__file__).resolve().parents[2]
PLAN = load_plan(REPO / "docs" / "PLAN.md")
HEAD = (
    "| ID | Plan | Covers | Requirement | Code | Test | Result |\n|---|---|---|---|---|---|---|\n"
)
TEST = "scripts/tests/test_x.py::test_a"


def commit(root: Path, message: str) -> str:
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", str(root), "commit", "-q", "--allow-empty", "-m", message], check=True
    )
    done = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


@pytest.fixture
def traced(sandbox_repo: Path) -> Path:
    """A repository in which chunk M0.1 is complete and its test passed."""
    (sandbox_repo / "scripts/tests/test_x.py").write_text("def test_a(): assert True\n")
    merge = commit(sandbox_repo, "M0.1: merge")
    write_trace(sandbox_repo, merge)
    write_results(sandbox_repo, {TEST: "passed"})
    return sandbox_repo


def write_trace(root: Path, merge: str, **changes: str) -> None:
    folder = root / "docs" / "trace"
    folder.mkdir(exist_ok=True)
    text = f"# M0.1\n\nStatus: done\nMerge: {merge}\nReviews: two\nVerified: ran it\n\n{HEAD}"
    for number, anchor in enumerate(PLAN.anchors_of_chunk("M0.1"), start=1):
        cells = {
            "ID": f"M0.1-R{number}",
            "Plan": "§3.2",
            "Covers": anchor,
            "Requirement": "Something",
            "Code": "`scripts/check.sh`",
            "Test": f"`{TEST}`",
            "Result": "pass",
        }
        if number == 1:
            cells |= changes
        text += "| " + " | ".join(cells.values()) + " |\n"
    (folder / "M0.1.md").write_text(text, encoding="utf-8")


def write_results(root: Path, tests: dict[str, str]) -> None:
    folder = root / ".cache" / "check"
    folder.mkdir(parents=True, exist_ok=True)
    report = {
        "mode": "full",
        "steps": {"licenses": {"status": "passed"}, "format": {"status": "failed"}},
        "tests": tests,
        "code_tree": code_tree(root),
    }
    (folder / "last-full.json").write_text(json.dumps(report), encoding="utf-8")


def problems(root: Path, everything: bool = False) -> list[str]:
    return plan_trace.verify(root, everything, None)[0]


def merge_of(root: Path) -> str:
    return plan_trace.read_trace(root / "docs/trace/M0.1.md", root).header["Merge"]


def test_complete_chunk_passes(traced: Path) -> None:
    assert problems(traced) == []


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"Test": "`scripts/tests/test_x.py::test_gone`"}, "did not run"),
        ({"Test": "`scripts/tests/test_gone.py::test_a`"}, "does not exist"),
        ({"Test": ""}, "names no test"),
        ({"Test": "`check:format`"}, "is failed"),
        ({"Plan": ""}, "has no plan section"),
        ({"Plan": "§99"}, "plan has no section 99"),
        ({"Code": ""}, "names no code"),
        ({"Code": "`crates/gone`"}, "does not exist"),
        ({"Code": "`scripts/check.sh#no_such_symbol`"}, "does not contain"),
        ({"Result": "open"}, "not pass"),
        ({"Result": "pending-live: later"}, "belongs to a build gate"),
        ({"Covers": ""}, "no row covers"),
        ({"Covers": "I:M0.1#99"}, "plan has no anchor"),
        ({"ID": "R1"}, "ID must look like"),
    ],
)
def test_planted_gap_is_found(traced: Path, changes: dict[str, str], expected: str) -> None:
    write_trace(traced, merge_of(traced), **changes)
    assert any(expected in item for item in problems(traced)), problems(traced)


def test_name_without_parameters_covers_all_of_them(traced: Path) -> None:
    write_results(traced, {f"{TEST}[a]": "passed", f"{TEST}[b]": "passed"})
    assert problems(traced) == []
    write_results(traced, {f"{TEST}[a]": "passed", f"{TEST}[b]": "failed"})
    assert any("did not pass" in item for item in problems(traced))


def test_failed_test_is_found(traced: Path) -> None:
    write_results(traced, {TEST: "failed"})
    assert any("failed" in item for item in problems(traced))


def test_missing_results_are_not_a_pass(traced: Path) -> None:
    (traced / ".cache/check/last-full.json").unlink()
    assert any("run scripts/check.sh --full" in item for item in problems(traced))


@pytest.mark.parametrize("merge", ["", "0" * 40])
def test_missing_or_unknown_merge_commit_is_found(traced: Path, merge: str) -> None:
    write_trace(traced, merge)
    assert any("merge commit" in item for item in problems(traced))


def test_merge_commit_must_name_the_chunk(traced: Path) -> None:
    write_trace(traced, commit(traced, "something else"))
    assert any("does not name the chunk" in item for item in problems(traced))


def test_all_reports_missing_chunks_gates_and_sections(traced: Path) -> None:
    found = problems(traced, everything=True)
    assert "M8.6: has no trace file" in found
    assert "build gate M8: has not passed" in found
    assert any(item.startswith("§7.3: no row refers") for item in found)
    assert any(item.startswith("S:B3: no row covers") for item in found)
    assert any(item.startswith("H14:P7#E1: no row covers") for item in found)


def test_all_refuses_results_of_other_code(traced: Path) -> None:
    (traced / "scripts/tests/test_x.py").write_text("def test_a(): assert 1\n")
    commit(traced, "later change")
    assert any("ran on other code" in item for item in problems(traced, everything=True))


def test_plan_has_every_chunk_gate_and_scenario() -> None:
    assert len(PLAN.cards) == 61
    assert {name[:2] for name in PLAN.cards} == {f"M{n}" for n in range(9)}
    assert all(PLAN.anchors_with(f"G:M{n}#") for n in range(9))
    assert len(PLAN.scenario_milestone) == 12
    assert all(PLAN.anchors_with(f"H14:P{n}#E") for n in range(8))
    assert all(card.finish for card in PLAN.cards.values())
    assert PLAN.cards["M1.1"].high_risk and not PLAN.cards["M1.3"].high_risk
    assert PLAN.cards["M8.5"].optional and PLAN.cards["M0.6"].after == ("M0.4", "M0.5")


def test_new_trace_file_lists_the_card(sandbox_repo: Path) -> None:
    (sandbox_repo / "docs/trace").mkdir()
    assert plan_trace.main(["--root", str(sandbox_repo), "--new", "M1.4"]) == 0
    text = (sandbox_repo / "docs/trace/M1.4.md").read_text(encoding="utf-8")
    assert all(anchor in text for anchor in PLAN.anchors_of_chunk("M1.4"))
    assert plan_trace.main(["--root", str(sandbox_repo), "--new", "M1.4"]) == 2


def test_unreadable_plan_is_not_a_pass(sandbox_repo: Path) -> None:
    (sandbox_repo / "docs/PLAN.md").unlink()
    assert plan_trace.main(["--root", str(sandbox_repo)]) == 2
