"""A gate passes only on proven clauses, complete chunks and a clean, passed, full check (§18.0)."""

from pathlib import Path
from typing import Any

import gate
import pytest
from harness_dev import check, steps
from harness_dev.plan import load_plan
from harness_dev.repo import git
from harness_dev.results import NO_NETWORK_FILE, RESULT_FILE
from tests.conftest import SmallCheck
from tests.traces import HEAD, TEST, commit, write_ledger, write_no_network, write_results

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
    write_no_network(sandbox_repo)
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
        ({"ok": False}, "the last full check failed"),
        ({"commit": "none"}, "ran on another commit"),
    ],
)
def test_unusable_results_keep_the_gate_open(
    milestone: Path, changes: dict[str, Any], expected: str
) -> None:
    write_results(milestone, **{"tests": {TEST: "passed"}, **changes})
    assert any(expected in item for item in open_points(milestone))
    assert gate.main(["M0", "--root", str(milestone)]) == 1


def test_a_failed_trace_is_judged_anew(milestone: Path) -> None:
    """The check runs the trace too, and the gate checks the same rows again by itself."""
    steps = {"licenses": {"status": "passed"}, "trace": {"status": "failed"}}
    write_results(milestone, {TEST: "passed"}, ok=False, steps=steps)
    assert open_points(milestone) == []


def test_a_change_during_the_check_keeps_the_gate_open(
    milestone: Path, small_check: SmallCheck
) -> None:
    """Somebody commits while the check runs, and goes back to the first commit afterwards."""

    def edit(_context: steps.Context) -> steps.Outcome:
        (milestone / "scripts/env.sh").write_text("# other\n", encoding="utf-8")
        commit(milestone, "during the check")
        return steps.Outcome(steps.PASSED, tests={TEST: "passed"})

    small_check(steps.Step("edit", edit), trace=steps.PASSED)
    assert check.main(["--full", "--root", str(milestone)]) == 1
    git(milestone, "reset", "-q", "--hard", "HEAD~1")
    assert any("step same-files failed" in item for item in open_points(milestone))


def test_a_tree_that_is_dirty_now_keeps_the_gate_open(milestone: Path) -> None:
    """The files are the checked ones, but the last commit holds others."""
    (milestone / "scripts/tests/test_x.py").write_text("def test_a(): assert 1\n")
    commit(milestone, "repair")
    write_results(milestone, {TEST: "passed"})
    write_no_network(milestone)
    assert open_points(milestone) == []
    git(milestone, "reset", "-q", "--soft", "HEAD~1")
    assert any("uncommitted changes now" in item for item in open_points(milestone))


def test_records_may_be_committed_after_the_check_and_code_may_not(milestone: Path) -> None:
    """The landing commits the evidence after its check. A later commit of code is another one."""
    (milestone / "docs/HANDOFF.md").write_text("# Handoff\n", encoding="utf-8")
    commit(milestone, "record")
    assert open_points(milestone) == []
    commit(milestone, "empty")
    assert open_points(milestone) == []
    before = (milestone / "scripts/env.sh").read_text(encoding="utf-8")
    (milestone / "scripts/env.sh").write_text("# other\n", encoding="utf-8")
    commit(milestone, "code")
    assert any("ran on another commit" in item for item in open_points(milestone))
    (milestone / "scripts/env.sh").write_text(before, encoding="utf-8")
    commit(milestone, "code as before")
    assert open_points(milestone) == []


def test_the_tests_without_a_network_are_demanded(milestone: Path) -> None:
    target = milestone / NO_NETWORK_FILE
    target.unlink()
    assert any("without a network" in item for item in open_points(milestone))
    (milestone / RESULT_FILE).rename(target)
    write_results(milestone, {TEST: "passed"})
    assert any("test-rust did not pass" in item for item in open_points(milestone))


@pytest.mark.parametrize("state", ["skipped", None])
def test_a_test_that_only_passes_with_a_network_keeps_the_gate_open(
    milestone: Path, state: str | None
) -> None:
    """A step passes with skipped tests, so the gate compares each test of the two runs."""
    write_no_network(milestone, tests={TEST: state} if state else {"other.py::x": "passed"})
    assert any(TEST in item and "without a network" in item for item in open_points(milestone))


def test_a_browser_test_belongs_to_the_full_check_alone(milestone: Path) -> None:
    write_results(milestone, {TEST: "passed", "apps/web/e2e/a.spec.ts::opens": "passed"})
    assert open_points(milestone) == []


@pytest.mark.parametrize(
    "name", ["packages/a/test/a.test.ts::serves /e2e/ too", "packages/a/test/e2e/a.test.ts::opens"]
)
def test_only_the_browser_tests_are_left_out_of_the_run_without_a_network(
    milestone: Path, name: str
) -> None:
    write_results(milestone, {TEST: "passed", name: "passed"})
    assert any(name in item and "without a network" in item for item in open_points(milestone))


def test_an_uncommitted_record_keeps_the_gate_open(milestone: Path) -> None:
    """The proof itself must be in the commit, not only the code."""
    path = milestone / "docs/trace/gate-M0.md"
    path.write_text(path.read_text(encoding="utf-8") + "\nA later word.\n", encoding="utf-8")
    assert any("docs/trace/gate-M0.md" in item for item in open_points(milestone))


@pytest.mark.parametrize("flag", ["--assume-unchanged", "--skip-worktree"])
def test_a_change_that_git_was_told_to_hide_keeps_the_gate_open(milestone: Path, flag: str) -> None:
    git(milestone, "update-index", flag, "scripts/env.sh")
    (milestone / "scripts/env.sh").write_text("# other\n", encoding="utf-8")
    write_results(milestone, {TEST: "passed"})
    write_no_network(milestone)
    assert git(milestone, "status", "--porcelain") == ""
    assert any("scripts/env.sh" in item for item in open_points(milestone))


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"steps": {"test-rust": {"status": "passed"}}}, "network-closed did not pass"),
        ({"steps": {"test-rust": {"status": "passed"}}}, "test-python did not pass"),
        ({"steps": {"test-rust": {"status": "passed"}}}, "build-web did not pass"),
        ({"steps": {"test-rust": {"status": "passed"}}}, "build-rust did not pass"),
        ({"ok": False}, "failed"),
        ({"dirty": True}, "uncommitted changes"),
        ({"mode": "partial"}, "is not a run without a network"),
        ({"code_tree": "other"}, "ran on other code"),
        ({"commit": "none"}, "ran on another commit"),
    ],
)
def test_unusable_results_without_a_network_keep_the_gate_open(
    milestone: Path, changes: dict[str, Any], expected: str
) -> None:
    write_no_network(milestone, **changes)
    assert any(expected in item for item in open_points(milestone))


def test_whoever_runs_the_tests_without_a_network_builds_their_page_first() -> None:
    """The page is in no commit, so a fresh checkout has none, and the tests that open it fail."""
    by_name = {step.name: step for step in steps.STEPS}
    assert "build-web" in by_name["test-typescript"].needs
    assert "build-web" in gate.NETWORK_STEPS
    chosen = f"scripts/check.sh --only {','.join(gate.NETWORK_STEPS)}"
    for place in ("scripts/land.sh", "scripts/no-network.sh", "docs/guides/BUILD-AGENTS.md"):
        text = " ".join((REPO / place).read_text(encoding="utf-8").split())
        assert chosen in text, f"{place} runs other steps than the gate asks for"


def test_the_tests_without_a_network_wait_for_all_that_they_start() -> None:
    """A step does not wait for one that nobody chose. Without `build-rust` the kernel of a fresh
    checkout is missing, and in every other one it is replaced while the tests start it."""
    needs = {step.name: step.needs for step in steps.STEPS}
    tests = [name for name in gate.NETWORK_STEPS if name.startswith("test-")]
    assert tests == ["test-rust", "test-typescript", "test-python"]
    left_out = {need for name in tests for need in needs[name]} - set(gate.NETWORK_STEPS)
    assert left_out == set()


def test_the_gate_says_which_checks_are_pending_live(
    milestone: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert gate.main(["M0", "--root", str(milestone)]) == 0
    assert "pending live: none" in capsys.readouterr().out
    path = milestone / "docs/trace/gate-M0.md"
    proof = f"H14:P0#E1 | Something | `scripts/check.sh` | `{TEST}` | pass"
    text = path.read_text(encoding="utf-8")
    assert proof in text
    path.write_text(
        text.replace(proof, "H14:P0#E1 | Something |  |  | pending-live: needs Linux"),
        encoding="utf-8",
    )
    commit(milestone, "one check waits")
    assert gate.main(["M0", "--root", str(milestone)]) == 0
    assert "pending live: 1 (H14:P0#E1)" in capsys.readouterr().out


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
    git(milestone, "checkout", "-q", ".")
    assert any("ran on other code" in item for item in open_points(milestone))
