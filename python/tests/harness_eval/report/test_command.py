"""The check of the report: it runs nothing, compares, and says what is wrong (row R26)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.report import __main__ as command
from harness_eval.report.__main__ import main
from harness_eval.report.recorded import FOLDER, MAIN, load, record_digest, save
from harness_eval.report.runs import ARMS_FOLDER
from harness_eval.report.text import MARK, render
from tests.harness_eval.report.report_kit import REPO, REPORT, STORED, rewrite, with_table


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


def _with_first(change: Callable[[dict[str, object]], object]) -> Callable[[str], str]:
    """One stored attempt, changed by its column."""

    def changed(text: str) -> str:
        head, first, *rest = text.splitlines(keepends=True)
        row = dict(zip(json.loads(head), json.loads(first), strict=True))
        change(row)
        return "".join([head, json.dumps(list(row.values())) + "\n", *rest])

    return changed


@pytest.mark.parametrize(
    "change",
    [
        _with_first(lambda row: row.update(input_uncached_tokens=8771)),
        _with_first(lambda row: row.update(wall_ms=675)),
        _with_first(lambda row: row.update(evidence_sha256="0" * 64)),
        _with_first(lambda row: row.update(outcome="failed")),
        lambda text: "".join(text.splitlines(keepends=True)[:-1]),  # one attempt is missing
        lambda text: text + text.splitlines(keepends=True)[-1],  # one is there twice
    ],
    ids=["tokens", "time", "evidence", "outcome", "missing", "doubled"],
)
def test_a_changed_attempt_is_noticed_also_with_a_new_digest(
    repository: Path, capsys: pytest.CaptureFixture[str], change: Callable[[str], str]
) -> None:
    """Somebody who changes a table and puts its new digest into the record."""
    before = (repository / FOLDER / "main-dev.jsonl").read_text(encoding="utf-8")
    with_table(repository / FOLDER, "main-dev.jsonl", change)
    assert (repository / FOLDER / "main-dev.jsonl").read_text(encoding="utf-8") != before

    assert check(repository) in (1, 2)
    assert "report: ERR_" in capsys.readouterr().err


def test_a_changed_digest_in_the_record_is_noticed(repository: Path) -> None:
    rewrite(repository / FOLDER, lambda data: data["runs"][3].update(journal_sha256="0" * 64))
    assert check(repository) == 1


def test_a_report_that_is_missing_is_said(
    repository: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (repository / "docs" / REPORT.name).unlink()

    assert check(repository) == 2
    assert "ERR_REPORT_FILE: " in capsys.readouterr().err


def test_what_changed_since_the_runs_is_named(
    repository: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The report stays the one of its attempts, and the reader learns that the suite moved on."""
    # stands in: our code as it was on the day of the stored runs
    monkeypatch.setattr(command, "code_digest", lambda: load(STORED).runs[0].judge_sha256)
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


def test_code_that_changed_since_the_runs_is_named(
    repository: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The runner, the graders or the statistics are newer than the stored attempts."""
    # stands in: our code on some later day; no test may change the installed one
    monkeypatch.setattr(command, "code_digest", lambda: "0" * 64)
    assert check(repository) == 0
    assert capsys.readouterr().err == (
        "report: note: the code of the runner, the graders and the statistics changed since the "
        "runs of this report\n"
    )


def test_the_digest_of_the_code_is_said_to_be_that_of_the_runs() -> None:
    """The statistics compute the numbers again at each check, so theirs may be a newer code."""
    text = REPORT.read_text(encoding="utf-8")
    [digest] = re.findall(r"at the time of the runs: `([0-9a-f]{64})`", text)
    assert {run.judge_sha256 for run in load(STORED).runs} == {digest}
