"""The check of the report: it runs nothing, compares, and says what is wrong (row R26)."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.report.__main__ import main
from harness_eval.report.recorded import FOLDER, MAIN, load, record_digest, save
from harness_eval.report.runs import ARMS_FOLDER
from harness_eval.report.text import MARK, render
from tests.harness_eval.report.report_kit import REPO, REPORT, STORED


@pytest.fixture
def repository(tmp_path: Path) -> Path:
    """A copy of everything that the check reads."""
    for folder in ("evals/dev", "evals/frozen"):
        shutil.copytree(REPO / folder, tmp_path / folder)
    (tmp_path / "docs").mkdir()
    shutil.copy(REPORT, tmp_path / "docs")
    return tmp_path


def check(root: Path) -> int:
    out = root / "docs" / REPORT.name
    return main(["baseline", "--root", str(root), "--out", str(out), "--check"])


def test_the_report_in_the_repository_is_the_one_of_its_attempts() -> None:
    """The command as the guide has it, from the root of the repository."""
    command = [sys.executable, "-m", "harness_eval.report", "baseline"]
    done = subprocess.run(
        [*command, "--out", "docs/BENCHMARKS.md", "--check"],
        cwd=REPO,
        capture_output=True,
        text=True,
        check=False,
    )
    assert (done.returncode, done.stdout) == (0, ""), done.stderr
    assert "ERR_" not in done.stderr


def test_a_changed_number_in_the_report_is_noticed(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert check(repository) == 0
    path = repository / "docs" / REPORT.name
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace("| `cheaper` | 144 |", "| `cheaper` | 145 |"), encoding="utf-8")
    assert path.read_text(encoding="utf-8") != text

    assert check(repository) == 1
    assert "ERR_REPORT_DIFFERS: " in capsys.readouterr().err


def test_the_marked_line_is_checked_too(repository: Path) -> None:
    path = repository / "docs" / REPORT.name
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    [place] = [number for number, line in enumerate(lines) if line.startswith(MARK)]
    lines[place] = lines[place].replace("Z to 20", "Z to 21")
    path.write_text("".join(lines), encoding="utf-8")

    assert check(repository) == 1


def test_a_changed_attempt_gives_no_report(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    table = repository / FOLDER / "main-dev.jsonl"
    table.write_text(table.read_text("utf-8").replace("failed", "solved", 1), encoding="utf-8")

    assert check(repository) == 2
    assert "ERR_REPORT_RECORD: main-dev.jsonl was changed" in capsys.readouterr().err


def test_a_report_that_is_missing_is_said(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (repository / "docs" / REPORT.name).unlink()

    assert check(repository) == 2
    assert "ERR_REPORT_FILE: " in capsys.readouterr().err


def test_what_changed_since_the_runs_is_named(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The report stays the one of its attempts, and the reader learns that the suite moved on."""
    assert check(repository) == 0
    assert capsys.readouterr().err == ""

    prompt = next((repository / "evals" / "dev" / "tasks").glob("*/prompt.md"))
    prompt.write_text(prompt.read_text("utf-8") + "\nΕπιπλέον κείμενο.\n", encoding="utf-8")
    profiles = repository / ARMS_FOLDER / "profiles.json"
    profiles.write_text(profiles.read_text("utf-8") + "\n", encoding="utf-8")

    assert check(repository) == 0
    assert capsys.readouterr().err == (
        "report: note: evals/dev changed since the runs of this report\n"
        "report: note: the scripts in evals/dev/arms changed since the runs of this report\n"
    )


def test_a_wrong_verdict_is_an_error_also_when_the_report_says_it(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The names of two arms are exchanged in the attempts, and the report is written anew."""
    record = load(STORED)
    names = {"equal": "worse", "worse": "equal"}
    runs = tuple(
        replace(
            run,
            attempts=tuple(replace(i, arm=names.get(i.arm, i.arm)) for i in run.attempts),
        )
        if run.part == MAIN
        else run
        for run in record.runs
    )
    other = replace(record, runs=runs)
    save(other, repository / FOLDER)
    text = render(other, record_digest(repository / FOLDER))
    (repository / "docs" / REPORT.name).write_text(text, encoding="utf-8")

    assert check(repository) == 1
    said = capsys.readouterr().err
    assert "`equal` is worse, and by its script it is undecided" in said
    assert "`worse` is undecided, and by its script it is worse" in said


def test_the_stored_plan_is_the_one_that_was_registered() -> None:
    """`record.json` shows the plan for a reader; its digest is the one of the main runs."""
    record = load(STORED)
    data = json.loads((STORED / "record.json").read_text(encoding="utf-8"))
    assert {run["plan_sha256"] for run in data["runs"][2:]} == {record.plan.digest()}
    assert data["plan"]["primary"] == "tokens"
