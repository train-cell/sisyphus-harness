"""The command line returns honest exit codes: 0 pass, 1 fail, 2 could not run."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from tests.harness_eval.graders.conftest import code_draft, task_dir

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
