"""One command makes the page from the stored files, twice the same except for one marked line, and
`check` finds what is wrong with it (card M8.4, plan §0, §11)."""

from __future__ import annotations

import ast
import getpass
import json
import platform
import re
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from harness_experiments.final.build import PAGE, without_mark, write_page
from harness_experiments.final.page import MARK
from harness_experiments.final.registry import load_registry
from harness_experiments.kernel import ROOT
from tests.harness_experiments.final.conftest import NOW
from tests.harness_experiments.final.reading import section

FINAL = ROOT / "python/harness_experiments/final"
LATER = datetime(2026, 12, 25, 9, 30, tzinfo=UTC)
PRODUCTS = ("Codex", "Claude Code", "Pi", "Hermes", "Antigravity", "Anthropic", "OpenAI", "Claude")


def _command(*words: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "harness_experiments.final", *words],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )


def _all_passed(folder: Path) -> Path:
    """A full check in which every test of the scenarios has passed. The one of this checkout can
    be older than the tests, or not there."""
    proofs = [proof for one in load_registry(ROOT).scenarios for proof in one.proofs]
    tests = {test: "passed" for proof in proofs for test in proof.tests}
    path = folder / "last-full.json"
    path.write_text(json.dumps({"mode": "full", "tests": tests}), encoding="utf-8")
    return path


def test_build_rebuilds_the_page_from_the_stored_data(tmp_path: Path) -> None:
    out = tmp_path / "FINAL-REPORT.md"
    done = _command(
        *("build", "--root", str(ROOT), "--out", str(out), "--now", "2026-12-24T12:00:00Z")
    )
    assert done.returncode == 0, done.stderr
    text = out.read_text(encoding="utf-8")
    assert text.startswith("# Final Arena report")
    assert "| Arena record | stored: 828 attempts counted |" in text
    assert "| E1 | run on replay; `input-check`: undecided |" in text


def test_the_page_of_the_repository_is_the_one_of_its_stored_files(tmp_path: Path) -> None:
    """Whoever changes a stored file, the registry or the words makes the page again."""
    done = _command("check", "--last-check", str(_all_passed(tmp_path)))
    assert (done.returncode, done.stderr) == (0, ""), done.stderr


def test_two_builds_differ_only_in_the_marked_line(tmp_path: Path) -> None:
    first, second = tmp_path / "first.md", tmp_path / "second.md"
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


def test_check_finds_a_hand_edit_and_every_other_error_at_once(tree: Path) -> None:
    write_page(tree, tree / PAGE, NOW)
    passed = _all_passed(tree)
    words = ("check", "--root", str(tree), "--last-check", str(passed))
    assert _command(*words).returncode == 0

    text = (tree / PAGE).read_text(encoding="utf-8")
    (tree / PAGE).write_text(text.replace("undecided", "win", 1), encoding="utf-8")
    readme = (tree / "README.md").read_text(encoding="utf-8")
    (tree / "README.md").write_text(readme.replace("125 pairs", "12 pairs", 1), encoding="utf-8")
    record = json.loads(passed.read_text(encoding="utf-8"))
    test = next(name for name in record["tests"] if "three" in name)
    record["tests"][test] = "failed"
    passed.write_text(json.dumps(record), encoding="utf-8")

    done = _command(*words)
    assert done.returncode == 1
    assert "ERR_FINAL_DIFFERS" in done.stderr
    assert "ERR_FINAL_NUMBER: README.md:" in done.stderr
    assert f"ERR_FINAL_PROOF: not passed in the last full check: A8: {test}" in done.stderr


def test_check_says_when_nobody_has_seen_the_tests(tree: Path) -> None:
    write_page(tree, tree / PAGE, NOW)
    words = ("check", "--root", str(tree))
    done = _command(*words)
    assert done.returncode == 0 and "nobody has seen the tests" in done.stderr
    whole = _command(*words, "--complete")
    assert whole.returncode == 1 and "ERR_FINAL_PROOF: no full check is stored" in whole.stderr


def test_the_first_lines_say_what_replay_can_show_and_what_not(page: str) -> None:
    head = " ".join(page.splitlines()[:12])
    assert "What replay can show" in head
    assert "What it cannot show" in head


def test_no_sentence_compares_us_with_another_product(page: str) -> None:
    outside = page.replace(section(page, "Live runs"), "")
    for name in PRODUCTS:
        assert not re.search(rf"\b{re.escape(name)}\b", outside), name


def test_the_page_does_not_talk_about_itself(page: str) -> None:
    """It says what was found. What another page still needs is no part of that."""
    assert "pointer" not in page.lower()
    assert "should get" not in page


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


def test_benchmarks_still_checks_with_the_real_command() -> None:
    words = ["baseline", "--out", "docs/BENCHMARKS.md", "--check"]
    done = subprocess.run(
        [sys.executable, "-m", "harness_eval.report", *words],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert done.returncode == 0, done.stderr
