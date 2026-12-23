"""The command line returns honest exit codes: 0 pass, 1 fail, 2 could not run."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir

REPO = Path(__file__).resolve().parents[4]


def _run(args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "harness_eval.graders", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
        env={
            "PYTHONPATH": str(REPO / "python"),
            "PATH": "/usr/bin:/bin",
            "PYTHONDONTWRITEBYTECODE": "1",
        },
    )


def test_freeze_without_the_flag_exits_two(tmp_path: Path) -> None:
    result = _run(["freeze", "--root", str(tmp_path)], tmp_path)
    assert result.returncode == 2
    assert "ERR_FROZEN_CONFIRM" in result.stderr


def test_verify_frozen_on_a_missing_suite_exits_two(tmp_path: Path) -> None:
    result = _run(["verify-frozen", "--root", str(tmp_path)], tmp_path)
    assert result.returncode == 2


def test_grade_prints_a_receipt_and_exit_zero_for_a_good_answer(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    work = tmp_path / "work"
    from harness_eval.graders.selftest import materialize
    from harness_eval.graders.spec import load_task

    materialize(load_task(folder), load_task(folder).good, work)
    result = _run(["grade", str(folder), str(work)], tmp_path)
    assert result.returncode == 0, result.stderr
    receipt = json.loads(result.stdout)
    assert receipt["verdict"] == "pass"
    assert next(item["name"] for item in receipt["checks"]) == "allowed-writes"


def test_grade_takes_its_folders_as_options_and_a_transcript_file(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    said = tmp_path / "said.txt"
    options = ["grade", "--task", str(folder), "--workspace", str(folder / "repo")]
    for text, code, verdict in (("retry_limit is 5.", 0, "pass"), ("No idea.", 1, "fail")):
        said.write_text(text, encoding="utf-8")
        result = _run([*options, "--transcript", str(said)], tmp_path)
        assert result.returncode == code, result.stderr
        assert json.loads(result.stdout)["verdict"] == verdict
    assert _run(options, tmp_path).returncode == 1  # no answer text is no answer


@pytest.mark.parametrize(
    "args",
    [[], ["--task", "a"], ["--workspace", "a"], ["a", "b", "--task", "c"], ["--work", "a"]],
)
def test_grade_without_two_folders_exits_two(tmp_path: Path, args: list[str]) -> None:
    result = _run(["grade", *args], tmp_path)
    assert result.returncode == 2
    assert result.stdout == ""


def test_a_transcript_that_is_not_text_exits_two(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    said = tmp_path / "said.txt"
    said.write_bytes(b"\xff\xfe\x00retry_limit 5")
    result = _run(["grade", str(folder), str(folder / "repo"), "--transcript", str(said)], tmp_path)
    assert result.returncode == 2


def test_grade_of_a_missing_task_exits_two(tmp_path: Path) -> None:
    result = _run(["grade", str(tmp_path / "none"), str(tmp_path)], tmp_path)
    assert result.returncode == 2


def test_self_test_json_is_one_document_and_nothing_else(tmp_path: Path) -> None:
    done = subprocess.run(
        [
            sys.executable,
            "-m",
            "harness_eval.graders",
            "self-test",
            "--root",
            str(REPO),
            "--split",
            "dev",
            "--task",
            "py-invoice-rounding",
            "--json",
        ],
        capture_output=True,
        text=True,
        check=False,
        cwd=tmp_path,
    )
    assert done.returncode == 0, done.stderr
    records = json.loads(done.stdout)
    assert len(records) == 1
    assert records[0]["known_bad_cases"] == 11 + 6
