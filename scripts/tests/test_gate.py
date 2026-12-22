"""A gate passes only on proven clauses, complete chunks and a clean, passed, full check (§18.0)."""

import subprocess
from pathlib import Path
from typing import Any

import gate
import pytest
from harness_dev.plan import load_plan
from tests.traces import HEAD, TEST, commit, write_ledger, write_results

REPO = Path(__file__).resolve().parents[2]
PLAN = load_plan(REPO / "docs" / "PLAN.md")
CHUNKS = [name for name in PLAN.cards if name.startswith("M0.")]


def rows(name: str, anchors: list[str]) -> str:
    proof = f"Something | `scripts/check.sh` | `{TEST}` | pass"
    return HEAD + "".join(
        f"| {name}-R{number} | §3.2 | {anchor} | {proof} |\n"
        for number, anchor in enumerate(anchors, start=1)
    )


def gate_anchors(*prefixes: str) -> list[str]:
    return [name for prefix in prefixes for name in PLAN.anchors_with(prefix)]


@pytest.fixture
def milestone(sandbox_repo: Path) -> Path:
    """A repository in which every chunk of M0 and every clause of its gate is proven."""
    (sandbox_repo / "scripts/tests/test_x.py").write_text("def test_a(): assert True\n")
    merge = commit(sandbox_repo, " ".join(CHUNKS))
    folder = sandbox_repo / "docs/trace"
    folder.mkdir()
    for name in CHUNKS:
        head = f"# {name}\n\nStatus: done\nMerge: {merge}\nReviews: two\nVerified: ran it\n\n"
        text = head + rows(name, list(PLAN.anchors_of_chunk(name)))
        (folder / f"{name}.md").write_text(text, encoding="utf-8")
    write_gate(sandbox_repo, gate_anchors("G:M0#", "H14:P0#"))
    write_ledger(sandbox_repo, *CHUNKS)
    commit(sandbox_repo, "records")
    write_results(sandbox_repo, {TEST: "passed"})
    return sandbox_repo


def write_gate(root: Path, anchors: list[str]) -> None:
    text = "# gate-M0\n\nStatus: planned\n\n" + rows("gate-M0", anchors)
    (root / "docs/trace/gate-M0.md").write_text(text, encoding="utf-8")


def open_points(root: Path) -> list[str]:
    return gate.gate_report(root, "M0")[1]


def test_proven_gate_passes(milestone: Path) -> None:
    assert open_points(milestone) == []
    assert gate.main(["M0", "--root", str(milestone)]) == 0


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"steps": {"lint-rust": {"status": "failed"}}}, "lint-rust failed"),
        ({"dirty": True}, "uncommitted changes"),
        ({"mode": "partial"}, "not a full check"),
        ({"code_tree": "other"}, "ran on other code"),
        ({"tests": {TEST: "failed"}}, "failed"),
    ],
)
def test_unusable_results_keep_the_gate_open(
    milestone: Path, changes: dict[str, Any], expected: str
) -> None:
    write_results(milestone, **{"tests": {TEST: "passed"}, **changes})
    assert any(expected in item for item in open_points(milestone))
    assert gate.main(["M0", "--root", str(milestone)]) == 1


def test_missing_results_keep_the_gate_open(milestone: Path) -> None:
    (milestone / ".cache/check/last-full.json").unlink()
    assert any("no result of a full check" in item for item in open_points(milestone))


def test_a_chunk_that_only_says_done_keeps_the_gate_open(milestone: Path) -> None:
    (milestone / "docs/trace/M0.3.md").write_text("Status: done\n", encoding="utf-8")
    assert any("M0.3: has no requirement rows" in item for item in open_points(milestone))


def test_an_unfinished_chunk_keeps_the_gate_open(milestone: Path) -> None:
    (milestone / "docs/trace/M0.3.md").unlink()
    assert "M0.3 is missing, not done" in open_points(milestone)


@pytest.mark.parametrize(("kept", "missing"), [("G:M0#", "H14:P0#E3"), ("H14:P0#", "G:M0#2")])
def test_every_clause_and_further_check_is_demanded(
    milestone: Path, kept: str, missing: str
) -> None:
    write_gate(milestone, gate_anchors(kept))
    assert any(item.startswith(f"{missing}: no row covers") for item in open_points(milestone))


def test_a_check_that_belongs_to_two_milestones_is_demanded_at_the_second(milestone: Path) -> None:
    first = gate.gate_report(milestone, "M1")[1]
    assert not any("H14:P1" in item for item in first)
    done = (milestone / "docs/trace/gate-M0.md").read_text(encoding="utf-8")
    text = done.replace("gate-M0", "gate-M1").replace("Status: planned", "Status: done")
    (milestone / "docs/trace/gate-M1.md").write_text(text, encoding="utf-8")
    write_gate_m2 = "# gate-M2\n\nStatus: planned\n\n" + rows("gate-M2", ["G:M2#1"])
    (milestone / "docs/trace/gate-M2.md").write_text(write_gate_m2, encoding="utf-8")
    second = gate.gate_report(milestone, "M2")[1]
    assert any(item.startswith("H14:P1#E1: no row covers") for item in second)


def test_an_uncommitted_repair_does_not_open_the_gate(milestone: Path) -> None:
    """The digest covers the files on disk, so results of a repaired copy do not fit the commit."""
    (milestone / "scripts/tests/test_x.py").write_text("def test_a(): assert 1\n")
    write_results(milestone, {TEST: "passed"})
    subprocess.run(["git", "-C", str(milestone), "checkout", "-q", "."], check=True)
    assert any("ran on other code" in item for item in open_points(milestone))
