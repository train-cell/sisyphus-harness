"""The page of the final Arena report: one command rebuilds it from the stored data, twice the same
except for one marked line, pending live rows are marked, and no sentence compares us with another
product while the live run is missing (card M8.4, plan §0, §1.2, §11, H8, H11)."""

from __future__ import annotations

import ast
import getpass
import platform
import re
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest
from harness_experiments.final.build import build_text, without_mark, write_page
from harness_experiments.final.figures import known_figures
from harness_experiments.final.page import MARK
from harness_experiments.final.sources import reasons_of, unsourced
from harness_experiments.kernel import ROOT

FINAL = ROOT / "python/harness_experiments/final"
NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
LATER = datetime(2026, 12, 25, 9, 30, tzinfo=UTC)
PRODUCTS = ("Codex", "Claude Code", "Pi", "Hermes", "Antigravity", "Anthropic", "OpenAI", "Claude")


@pytest.fixture(scope="module")
def page() -> str:
    return build_text(ROOT, NOW)


def _section(page: str, heading: str) -> str:
    """The text under one `## heading`, up to the next one."""
    start = page.index(f"## {heading}")
    end = page.find("\n## ", start + 1)
    return page[start : len(page) if end == -1 else end]


def _rows(section: str) -> list[list[str]]:
    """The cells of each body row of the tables of a section; headers and rules are left out."""
    found: list[list[str]] = []
    in_table = False
    for line in section.splitlines():
        if not line.startswith("|"):
            in_table = False
            continue
        if not in_table:
            in_table = True
            continue
        if line.startswith("| ---"):
            continue
        found.append([cell.strip() for cell in line.strip("|").split(" | ")])
    return found


def test_build_rebuilds_the_page_from_the_stored_data(tmp_path: Path) -> None:
    out = tmp_path / "FINAL-REPORT.md"
    done = subprocess.run(
        [
            sys.executable,
            "-m",
            "harness_experiments.final",
            "build",
            "--root",
            str(ROOT),
            "--out",
            str(out),
            "--now",
            "2026-12-24T12:00:00Z",
        ],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert done.returncode == 0, done.stderr
    text = out.read_text(encoding="utf-8")
    assert text.startswith("# Final Arena report")
    assert "828 attempts counted" in text
    assert "| E1 | run on replay; `input-check`: undecided |" in text


def test_two_builds_differ_only_in_the_marked_line(tmp_path: Path) -> None:
    first = tmp_path / "first.md"
    second = tmp_path / "second.md"
    write_page(ROOT, first, NOW)
    write_page(ROOT, second, LATER)
    before, after = first.read_text(encoding="utf-8"), second.read_text(encoding="utf-8")
    assert before != after
    assert without_mark(before) == without_mark(after)
    changed = [
        (old, new)
        for old, new in zip(before.splitlines(), after.splitlines(), strict=True)
        if old != new
    ]
    assert len(changed) == 1
    assert changed[0][0].startswith(MARK) and changed[0][1].startswith(MARK)


def test_check_finds_a_hand_edit_of_the_page(tmp_path: Path) -> None:
    out = tmp_path / "FINAL-REPORT.md"
    write_page(ROOT, out, NOW)
    command = [
        sys.executable,
        "-m",
        "harness_experiments.final",
        "check",
        "--root",
        str(ROOT),
        "--out",
        str(out),
    ]
    assert subprocess.run(command, capture_output=True, text=True, check=False).returncode == 0
    out.write_text(out.read_text(encoding="utf-8").replace("828", "829", 1), encoding="utf-8")
    done = subprocess.run(command, capture_output=True, text=True, check=False)
    assert done.returncode == 1
    assert "ERR_FINAL_DIFFERS" in done.stderr


def test_each_pending_live_row_has_its_command_cost_and_owner_steps(page: str) -> None:
    rows = _rows(_section(page, "Live runs (pending)"))
    assert len(rows) == 8
    for cells in rows:
        assert len(cells) == 5, cells
        assert cells[1] == "pending"
        assert cells[2] and cells[3] and cells[4], cells


def test_a_pending_row_is_never_called_passed(page: str) -> None:
    for cells in _rows(_section(page, "Live runs (pending)")):
        assert cells[1] == "pending"
    assert "passed" not in page.lower()


def test_the_first_lines_say_what_replay_can_show_and_what_not(page: str) -> None:
    head = " ".join(page.splitlines()[:12])
    assert "What replay can show" in head
    assert "What it cannot show" in head


def test_no_sentence_compares_us_with_another_product(page: str) -> None:
    outside = page.replace(_section(page, "Live runs (pending)"), "")
    for name in PRODUCTS:
        assert not re.search(rf"\b{re.escape(name)}\b", outside), name


def test_each_candidate_shows_its_bounds_pairs_families_and_the_noise_band(page: str) -> None:
    rows = {
        cells[0] + " " + cells[1]: cells
        for cells in _rows(_section(page, "Comparisons with their bounds"))
    }
    e1 = rows["E1 `input-check`"]
    assert e1[3] == "+0.0 (-45.2 to +45.2)"
    assert e1[4] == "0.837 (0.104 to 7.624)"
    assert e1[7:10] == ["15", "5", "0, 0, 5"]
    assert "Arena `equal`" in rows and "Arena `cheaper`" in rows
    noise = _rows(_section(page, "Noise band"))
    assert [cells[0] for cells in noise] == ["E1", "E2", "E3", "E4", "E5", "Arena"]


def test_the_page_agrees_with_the_experiment_report_for_e1(page: str) -> None:
    """The numbers of E1 in docs/EXPERIMENTS.md are the same as those of the page."""
    experiments = (ROOT / "docs/EXPERIMENTS.md").read_text(encoding="utf-8")
    assert "| tokens for each solved task, ratio | 0.837 | 0.104 | 7.624 |" in experiments
    assert "0.837 (0.104 to 7.624)" in page


def test_a_result_that_is_not_a_win_stays_with_its_reason(page: str) -> None:
    rows = {
        cells[0] + " " + cells[1]: cells
        for cells in _rows(_section(page, "Comparisons with their bounds"))
    }
    search = rows["E2 `search`"]
    assert search[2] == "undecided"
    assert "it gains nothing" in search[10]
    worse = rows["Arena `worse`"]
    assert worse[2] == "no win"
    assert "at least 19.4 points fewer are solved" in worse[10]


def test_the_page_names_the_splits_and_the_missing_ones(page: str) -> None:
    splits = _section(page, "Splits (§11.2)")
    assert "Private validation" in splits and "Sealed confirmation" in splits
    assert splits.count("pending: outside the checkout") == 2
    assert "3ed39a7e17730cecbe5e3121f6d5de5b0c56e6003c900327ca73ec00a19d7928" in splits


def test_the_trial_counts_and_the_defer_rule_are_on_the_page(page: str) -> None:
    trial = _section(page, "Trial protocol (H11) and all-in money (H8)")
    assert "| Unique tasks | Repetitions | Families | Pairs |" in trial
    assert "exploration only: too few pairs or families" in trial
    assert "Indexing and background work are not recorded" in trial
    assert "undecided" in _section(page, "Comparisons with their bounds")


def test_the_sealed_confirmation_is_pending_on_the_page(page: str) -> None:
    assert (
        "| Sealed confirmation | outside the checkout | no | pending: outside the checkout |"
        in page
    )
    live = _rows(_section(page, "Live runs (pending)"))
    assert any(
        cells[0].startswith("Sealed confirmation") and cells[1] == "pending" for cells in live
    )


def test_the_package_imports_no_network_module_and_starts_no_program() -> None:
    forbidden = {"socket", "urllib", "http", "requests", "ssl", "ftplib", "smtplib", "subprocess"}
    for path in sorted(FINAL.glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            names: list[str] = []
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            for name in names:
                assert name.split(".")[0] not in forbidden, f"{path.name} imports {name}"


def test_the_page_has_no_home_path_or_personal_data(page: str) -> None:
    assert "/Users/" not in page
    user = getpass.getuser()
    host = platform.node()
    assert user not in page and (not host or host not in page)


def test_every_number_outside_code_has_a_source(page: str) -> None:
    """README, BENCHMARKS and this page: each number outside code is a stored value, a figure that
    the statistics or the accounting computed from one, or a listed constant with its reason."""
    known = known_figures(ROOT)
    reasons = reasons_of(ROOT)
    missing: dict[str, list[str]] = {}
    for name, text in (
        ("README.md", (ROOT / "README.md").read_text(encoding="utf-8")),
        ("docs/BENCHMARKS.md", (ROOT / "docs/BENCHMARKS.md").read_text(encoding="utf-8")),
        ("docs/FINAL-REPORT.md", page),
    ):
        found = unsourced(text, known, reasons)
        if found:
            missing[name] = found
    assert missing == {}


def test_benchmarks_still_checks_with_the_real_command() -> None:
    done = subprocess.run(
        [
            sys.executable,
            "-m",
            "harness_eval.report",
            "baseline",
            "--out",
            "docs/BENCHMARKS.md",
            "--check",
        ],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert done.returncode == 0, done.stderr


def test_the_page_names_the_other_pages_and_says_about_the_pointer(page: str) -> None:
    other = _section(page, "Other pages")
    for path in ("docs/EXPERIMENTS.md", "docs/BENCHMARKS.md", "docs/guides/ARENA.md"):
        assert path in other
    assert "pointer" in page or "one line that points here" in page


def test_a_missing_number_or_file_is_never_filled_with_zero(page: str) -> None:
    e6 = [cells for cells in _rows(_section(page, "Experiments (§11.6)")) if cells[0] == "E6"]
    assert e6 == [["E6", "unknown", "unknown", "not run yet", "unknown"]]
    for cells in _rows(_section(page, "Scenarios (§11.5)")):
        if cells[4].startswith("not run yet"):
            assert not any(char.isdigit() for char in cells[4])


def test_every_target_of_1_2_has_a_status_and_a_source(page: str) -> None:
    """Six targets of §1.2, each with one status and the source that says why (plan §1.2)."""
    rows = _rows(_section(page, "§1.2 point by point"))
    assert len(rows) == 6
    for cells in rows:
        assert cells[2] in {"reached on replay", "not reached on replay", "pending"}, cells
        assert cells[3], cells


def test_the_two_release_tests_are_pending(page: str) -> None:
    rows = _rows(_section(page, "§1.3 release tests"))
    assert [cells[0].split(":")[0] for cells in rows] == ["Portable", "Useful"]
    assert all(cells[2] == "pending" for cells in rows)


def test_every_scenario_of_11_5_has_a_row(page: str) -> None:
    """A1 to G4 of §11.5: twelve rows, and none shown as run while its suite file is missing."""
    rows = _rows(_section(page, "Scenarios (§11.5)"))
    ids = [cells[0] for cells in rows]
    assert ids == ["A1", "A2", "A3", "A4", "B1", "B2", "B3", "B4", "G1", "G2", "G3", "G4"]
    for cells in rows:
        assert cells[4].startswith("not run yet"), cells


def test_each_experiment_of_11_6_has_a_row(page: str) -> None:
    """E1 to E6 of §11.6: E1 to E5 read from their stored results, E6 not run yet."""
    names = [cells[0] for cells in _rows(_section(page, "Experiments (§11.6)"))]
    assert names == ["E1", "E2", "E3", "E4", "E5", "E6"]
    states = {cells[0]: cells[3] for cells in _rows(_section(page, "Experiments (§11.6)"))}
    assert states["E5"] == "run on replay"
    assert states["E6"] == "not run yet"


def test_the_all_in_money_says_what_it_leaves_out(page: str) -> None:
    """H8: indexing and background work are not recorded, so the all-in money is not complete."""
    assert "Indexing and background work are not recorded" in page


def test_the_page_names_the_all_off_gap(page: str) -> None:
    """§4 rule 6: the all-off configuration is not in the stored experiments; the page says so."""
    assert "all-off configuration of §4 rule 6 is not in the stored experiments" in page
