"""Test output is read strictly: a run counts only when every test ran and none was skipped."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders import runners
from harness_eval.graders.model import CheckResult
from harness_eval.graders.runners import parse_rust, parse_tap, parse_unittest
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.conftest import code_draft, task_dir


def test_unittest_ok_counts_the_ran_tests() -> None:
    assert parse_unittest("Ran 3 tests in 0.001s\n\nOK\n") == (3, True, "")


def test_unittest_failure_and_skip_are_not_passes() -> None:
    assert parse_unittest("Ran 2 tests in 0s\n\nFAILED (failures=1)\n")[1] is False
    skipped = parse_unittest("Ran 2 tests in 0s\n\nOK (skipped=1)\n")
    assert skipped[1] is False
    assert "skipped" in skipped[2]


def test_tap_counts_and_refuses_skips_and_failures() -> None:
    ok = "# tests 4\n# pass 4\n# fail 0\n# skipped 0\n# todo 0\n# cancelled 0\n"
    assert parse_tap(ok) == (4, True, "")
    assert parse_tap("# tests 4\n# pass 3\n# fail 1\n")[1] is False
    assert parse_tap("# tests 4\n# pass 3\n# skipped 1\n")[1] is False


def test_rust_sums_every_test_result_line() -> None:
    output = (
        "running 2 tests\n"
        "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n"
        "running 1 test\n"
        "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\n"
    )
    assert parse_rust(output) == (3, True, "")
    assert parse_rust("test result: FAILED. 1 passed; 1 failed; 0 ignored\n")[1] is False
    assert parse_rust("test result: ok. 2 passed; 0 failed; 1 ignored\n")[1] is False


def test_no_test_output_at_all_is_a_failure() -> None:
    assert parse_unittest("")[1] is False
    assert parse_tap("")[1] is False
    assert parse_rust("")[1] is False


def test_a_hidden_test_that_hangs_is_a_failure_not_an_error(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    task = load_task(folder)
    work = tmp_path / "w"
    (work / "tests").mkdir(parents=True)
    (work / "tests" / "test_hang.py").write_text(
        "import time\nimport unittest\n\n\nclass T(unittest.TestCase):\n"
        "    def test_hang(self):\n        time.sleep(30)\n",
        encoding="utf-8",
    )
    result = runners.run_hidden(task, work, timeout_s=1)
    assert isinstance(result, CheckResult)
    assert result.status == "fail"
    assert "timed out after 1 s" in result.detail


def test_missing_node_is_an_error_never_a_pass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    (tmp_path / "w").mkdir()
    monkeypatch.setattr(runners, "_tool", lambda name: None)
    if task.code_language == "python":
        monkeypatch.setattr(runners.sys, "executable", "")
    result = runners.run_hidden(task, tmp_path / "w", timeout_s=5)
    assert result.status == "error"
