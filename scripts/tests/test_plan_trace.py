"""The trace fails on missing tests, sections, code, results and chunks (plan §19.3)."""

import re
from pathlib import Path

import pytest
from harness_dev import plan_trace
from harness_dev.plan import load_plan
from tests.traces import HEAD, TEST, commit, write_ledger, write_results

REPO = Path(__file__).resolve().parents[2]
PLAN = load_plan(REPO / "docs" / "PLAN.md")


@pytest.fixture
def traced(sandbox_repo: Path) -> Path:
    """A repository in which chunk M0.1 is complete and its test passed."""
    (sandbox_repo / "scripts/tests/test_x.py").write_text("def test_a(): assert True\n")
    merge = commit(sandbox_repo, "M0.1: merge")
    write_trace(sandbox_repo, merge)
    write_ledger(sandbox_repo, "M0.1")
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
        ({"Test": "`check:demo`"}, "is not-applicable"),
        ({"Test": "`check:renamed`"}, "is unknown"),
        ({"Plan": ""}, "has no plan section"),
        ({"Plan": "§99"}, "plan has no section 99"),
        ({"Plan": "§18.7"}, "plan has no section 18.7"),
        ({"Plan": "§B:nothing"}, "plan has no section B:nothing"),
        ({"Code": ""}, "names no code"),
        ({"Code": "`crates/gone`"}, "does not exist"),
        ({"Code": "`#check`"}, "does not exist"),
        ({"Code": "`/etc/hosts`"}, "does not exist"),
        ({"Code": "`scripts/../scripts/check.sh`"}, "does not exist"),
        ({"Code": "`Scripts/Check.sh`"}, "does not exist"),
        ({"Code": "`.cache/check/last-full.json`"}, "does not exist"),
        ({"Code": "`scripts/check.sh#no_such_symbol`"}, "does not contain"),
        ({"Result": "open"}, "not pass"),
        ({"Result": "pending-live: later"}, "belongs to a build gate"),
        ({"Result": "pending-live: later", "Covers": ""}, "only a further check of Appendix H14"),
        ({"Result": "replaced: D999"}, "D999 is not in docs/DECISIONS.md"),
        ({"Covers": ""}, "no row covers"),
        ({"Covers": "I:M0.1#99"}, "plan has no anchor"),
        ({"ID": "R1"}, "ID must look like"),
        ({"ID": "M0.2-R1"}, "ID must look like"),
        ({"Plan": "§J9"}, "plan has no section J9"),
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


@pytest.mark.parametrize("before", ["\n", " "], ids=["after a blank line", "indented"])
def test_a_row_outside_the_table_is_not_ignored(traced: Path, before: str) -> None:
    path = traced / "docs/trace/M0.1.md"
    row = "| M0.1-R9 | §3.2 |  | Something open |  |  | open |\n"
    path.write_text(path.read_text(encoding="utf-8") + before + row, encoding="utf-8")
    assert problems(traced) != []


@pytest.mark.parametrize("before", ["", "\n"], ids=["in the table", "after a blank line"])
def test_a_row_without_its_first_bar_is_not_ignored(traced: Path, before: str) -> None:
    """Markdown shows it as a row of the table."""
    path = traced / "docs/trace/M0.1.md"
    text = path.read_text(encoding="utf-8")
    path.write_text(f"{text}Plain words below a table are fine.\n", encoding="utf-8")
    assert problems(traced) == []
    row = "M0.1-R9 | §3.2 |  | Something open |  |  | open |\n"
    path.write_text(text + before + row, encoding="utf-8")
    assert any("does not begin with |" in item for item in problems(traced))


@pytest.mark.parametrize(
    ("chunk", "section"),
    [("M1.9", "J1"), ("M2.1", "J2"), ("M4.2", "J3"), ("M4.3", "J3"), ("M4.4", "J4")],
)
def test_a_chunk_that_builds_a_part_of_appendix_j_must_name_it(
    traced: Path, chunk: str, section: str
) -> None:
    """No card names Appendix J. The plan says at its end which chunk builds which part."""
    assert not any("§J" in item for item in problems(traced))
    path = traced / f"docs/trace/{chunk}.md"
    head = f"# {chunk}\n\nStatus: done\n\n{HEAD}"
    row = f"| {chunk}-R1 | §3.2 |  | Something | `scripts/check.sh` | `{TEST}` | pass |\n"
    path.write_text(head + row, encoding="utf-8")
    gap = f"{chunk}: no row refers to §{section}, which it builds"
    assert gap in problems(traced)
    path.write_text(head + row.replace("§3.2", f"§{section}"), encoding="utf-8")
    found = problems(traced)
    assert gap not in found and not any("plan has no section" in item for item in found)


def test_a_second_status_line_does_not_hide_the_chunk(traced: Path) -> None:
    write_trace(traced, merge_of(traced), Test="")
    path = traced / "docs/trace/M0.1.md"
    path.write_text(path.read_text(encoding="utf-8") + "\nStatus: building\n", encoding="utf-8")
    found = problems(traced)
    assert any("names no test" in item for item in found)
    assert any("Status is written twice" in item for item in found)


def test_a_recorded_chunk_cannot_lose_its_trace(traced: Path) -> None:
    (traced / "docs/trace/M0.1.md").unlink()
    assert problems(traced) == ["M0.1: is in the evidence ledger, but its trace is not done"]


def test_a_done_chunk_needs_a_row_in_the_ledger(traced: Path) -> None:
    write_ledger(traced)
    assert problems(traced) == ["M0.1: is done, but has no row in the evidence ledger"]


def test_a_trace_file_must_belong_to_the_plan(traced: Path) -> None:
    (traced / "docs/trace/M9.9.md").write_text("Status: planned\n", encoding="utf-8")
    assert problems(traced) == ["docs/trace/M9.9.md: the plan has no such chunk or gate"]


@pytest.mark.parametrize("chunk", [None, "M0.1"])
def test_results_of_other_code_never_count(traced: Path, chunk: str | None) -> None:
    (traced / "scripts/tests/test_x.py").write_text("def test_a(): assert 1\n")
    found = plan_trace.verify(traced, False, chunk)[0]
    assert any("ran on other code" in item for item in found)


def test_a_failed_step_of_the_last_check_is_reported(traced: Path) -> None:
    write_results(traced, {TEST: "passed"}, steps={"licenses": {"status": "failed"}})
    assert any("licenses failed in the last full check" in item for item in problems(traced))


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
    assert any(item.startswith("§J4: no row refers") for item in found)
    assert any(item.startswith("S:B3: no row covers") for item in found)
    assert any(item.startswith("H14:P7#E1: no row covers") for item in found)


def test_all_refuses_results_of_other_code(traced: Path) -> None:
    (traced / "scripts/tests/test_x.py").write_text("def test_a(): assert 1\n")
    commit(traced, "later change")
    assert any("ran on other code" in item for item in problems(traced, everything=True))


def test_plan_matches_an_independent_count() -> None:
    """Rows that the parser does not understand would silently drop out of the plan."""
    text = (REPO / "docs/PLAN.md").read_text(encoding="utf-8")
    assert set(PLAN.cards) == set(re.findall(r"(?m)^- \[ \] \*\*(M\d\.\d) ", text))
    assert len(PLAN.cards) == len(re.findall(r"(?m)^\| \*\*M\d\.\d\*\*", text))
    assert len(PLAN.phases) == len(re.findall(r"(?m)^\*\*Exit\*\*", text)) == 8
    assert PLAN.phases["P5"] == ("M2", "M5") and PLAN.phases["P6"] == ("M7", "M8")
    assert {f"H{number}" for number in range(1, 16)} <= set(PLAN.sections)
    owner = set(re.findall(r"(?m)^### (J\d+) ", text))
    assert owner == {f"J{number}" for number in range(1, 6)} <= set(PLAN.sections)
    # Every part has a chunk that builds it. J5 is the table of the scenarios and of this work.
    assert {name for names in PLAN.built_by.values() for name in names} == owner - {"J5"}
    assert set(PLAN.built_by) <= set(PLAN.cards)
    numbered = set(re.findall(r"(?m)^### (\d+\.\d+) ", text))
    assert numbered <= PLAN.headings and "18.7" not in PLAN.headings
    after = {name for card in PLAN.cards.values() for name in card.after}
    assert after <= set(PLAN.cards)


def test_plan_has_every_chunk_gate_and_scenario() -> None:
    assert len(PLAN.cards) == 61
    assert {name[:2] for name in PLAN.cards} == {f"M{n}" for n in range(9)}
    assert all(PLAN.anchors_with(f"G:M{n}#") for n in range(9))
    scenarios = {"A": 9, "B": 4, "G": 4}
    assert set(PLAN.scenario_milestone) == {
        f"{letter}{number}" for letter, last in scenarios.items() for number in range(1, last + 1)
    }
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
    assert plan_trace.main(["--root", str(sandbox_repo), "--new", "M4.3"]) == 0
    text = (sandbox_repo / "docs/trace/M4.3.md").read_text(encoding="utf-8")
    assert re.search(r"(?m)^Sections to read: .*, J3$", text)


def test_new_gate_file_lists_every_clause_scenario_and_check(sandbox_repo: Path) -> None:
    (sandbox_repo / "docs/trace").mkdir()
    assert plan_trace.main(["--root", str(sandbox_repo), "--new", "gate-M4"]) == 0
    text = (sandbox_repo / "docs/trace/gate-M4.md").read_text(encoding="utf-8")
    assert all(name in text for name in ("G:M4#8", "S:A1", "S:A4", "H14:P3#E1", "gate-M4-R1 "))
    assert "S:B1" not in text and "H14:P5" not in text


def test_unreadable_plan_is_not_a_pass(sandbox_repo: Path) -> None:
    (sandbox_repo / "docs/PLAN.md").unlink()
    assert plan_trace.main(["--root", str(sandbox_repo)]) == 2
