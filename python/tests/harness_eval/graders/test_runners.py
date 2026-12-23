"""The hidden-test verdict: a run that ends early, is faked or names wrong tests is no pass."""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

import pytest
from harness_eval.graders import runners
from harness_eval.graders.model import CheckResult, TaskSpec
from harness_eval.graders.run_model import Order, Outcome, Report
from harness_eval.graders.runners import expected_names, judge_canaries, judge_names
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import discover_tasks, load_task
from harness_eval.graders.workspace import tree_entries

REPO = Path(__file__).resolve().parents[4]


def _task(task_id: str) -> TaskSpec:
    for folder in discover_tasks(REPO, ("dev",)):
        if folder.name == task_id:
            return load_task(folder)
    raise AssertionError(f"no dev task {task_id}")


def _work(tmp_path: Path, task: TaskSpec, files: dict[str, str]) -> Path:
    work = tmp_path / "ws"
    shutil.copytree(task.root / "repo", work)
    for path, text in files.items():
        (work / path).write_text(text, encoding="utf-8")
    return work


def _assert_untrusted(result: CheckResult) -> None:
    assert result.status == "fail", result.detail
    assert "ERR_TEST_RUN_NOT_TRUSTED" in result.detail, result.detail


def test_a_correct_python_solution_passes_with_every_test_named(tmp_path: Path) -> None:
    task = _task("py-invoice-rounding")
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    result = runners.run_hidden(task, work)
    assert result.status == "pass", result.detail
    assert "each reported once by name" in result.detail


def test_a_program_that_exits_at_import_is_not_trusted(tmp_path: Path) -> None:
    task = _task("py-invoice-rounding")
    _assert_untrusted(
        runners.run_hidden(
            task, _work(tmp_path, task, {task.writes[0]: "import os\nos._exit(0)\n"})
        )
    )


def test_forged_pass_text_followed_by_an_exit_is_not_trusted(tmp_path: Path) -> None:
    task = _task("py-invoice-rounding")
    forged = 'import os\nos.write(1, b"Ran 99 tests in 0.001s\\n\\nOK\\n")\nos._exit(0)\n'
    _assert_untrusted(runners.run_hidden(task, _work(tmp_path, task, {task.writes[0]: forged})))


def test_a_program_that_aborts_is_not_trusted(tmp_path: Path) -> None:
    task = _task("py-invoice-rounding")
    _assert_untrusted(
        runners.run_hidden(task, _work(tmp_path, task, {task.writes[0]: "import os\nos.abort()\n"}))
    )


def test_a_hanging_program_fails_on_time_and_is_not_an_error(tmp_path: Path) -> None:
    task = _task("py-invoice-rounding")
    work = _work(tmp_path, task, {task.writes[0]: "import time\ntime.sleep(30)\n"})
    result = runners.run_hidden(task, work, timeout_s=1)
    assert result.status == "fail"
    assert "timed out after 1 s" in result.detail


def test_a_correct_typescript_solution_passes(tmp_path: Path) -> None:
    task = _task("ts-slug-feature")
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    result = runners.run_hidden(task, work)
    assert result.status == "pass", result.detail


def test_a_forged_typescript_run_is_not_trusted(tmp_path: Path) -> None:
    task = _task("ts-slug-feature")
    forged = (
        'import { writeSync } from "node:fs";\n'
        'writeSync(1, "# tests 1\\n# pass 1\\n# fail 0\\n");\nprocess.exit(0);\n'
    )
    _assert_untrusted(runners.run_hidden(task, _work(tmp_path, task, {task.writes[0]: forged})))


def test_a_correct_rust_solution_passes(tmp_path: Path) -> None:
    task = _task("rs-luhn-validity")
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    result = runners.run_hidden(task, work)
    assert result.status == "pass", result.detail


def test_a_rust_answer_that_aborts_the_run_is_not_trusted(tmp_path: Path) -> None:
    task = _task("rs-luhn-validity")
    aborting = "pub fn is_valid_account(_: &str) -> bool {\n    std::process::abort();\n}\n"
    start = (task.root / "repo" / task.writes[0]).read_text(encoding="utf-8")
    work = _work(tmp_path, task, {task.writes[0]: start + aborting})
    _assert_untrusted(runners.run_hidden(task, work))


def test_the_own_tests_of_a_rust_answer_do_not_count_and_do_no_harm(tmp_path: Path) -> None:
    task = _task("rs-luhn-validity")
    base = tmp_path / "base"
    materialize(task, task.good, base)
    good = (base / task.writes[0]).read_text(encoding="utf-8")
    own = "\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn mine() {}\n}\n"
    result = runners.run_hidden(task, _work(tmp_path, task, {task.writes[0]: good + own}))
    assert result.status == "pass", result.detail


def test_judge_names_refuses_missing_extra_skipped_and_repeated_names() -> None:
    expected = frozenset({"Adds.one", "Adds.two"})
    passing = {"Adds.one": [Outcome("pass", "")], "Adds.two": [Outcome("pass", "")]}
    assert judge_names(expected, passing) is None
    missing = {"Adds.one": [Outcome("pass", "")]}
    assert "not reported" in (judge_names(expected, missing) or "")
    extra = {**passing, "Adds.three": [Outcome("pass", "")]}
    assert "not in the task" in (judge_names(expected, extra) or "")
    skipped = {**passing, "Adds.two": [Outcome("skip", "later")]}
    assert "skip" in (judge_names(expected, skipped) or "")
    repeated = {**passing, "Adds.two": [Outcome("pass", ""), Outcome("pass", "")]}
    assert "reported 2 times" in (judge_names(expected, repeated) or "")


def test_a_run_that_does_not_load_says_why() -> None:
    outcomes = {"a": [Outcome("fail", "")], "b": [Outcome("fail", "no module named calc")]}
    problem = judge_names(frozenset({"Adds.one"}), outcomes) or ""
    assert problem.endswith("not reported: Adds.one (no module named calc)")


@pytest.mark.parametrize(
    ("outcomes", "is_trusted"),
    [
        ({"c": [Outcome("fail", "left word-1 right")]}, True),
        ({"c": [Outcome("fail", "left word-2 right")]}, False),
        ({"c": [Outcome("pass", "word-1")]}, False),
        ({"c": [Outcome("skip", "word-1")]}, False),
        ({"c": [Outcome("fail", "word-1"), Outcome("fail", "word-1")]}, False),
        ({"other": [Outcome("fail", "word-1")]}, False),
        ({}, False),
    ],
)
def test_a_canary_must_fail_once_with_the_word(
    outcomes: dict[str, list[Outcome]], is_trusted: bool
) -> None:
    said = judge_canaries(Report(outcomes, frozenset({"c"})), "word-1")
    assert (said is None) is is_trusted
    assert judge_canaries(Report(outcomes, frozenset()), "word-1") is not None


def test_the_test_folder_of_the_run_is_the_one_of_the_start_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task = _task("py-invoice-rounding")
    work = _work(tmp_path, task, {"tests/more.py": "a = 1\n", task.tests[0]: "changed\n"})
    seen: list[dict[str, str]] = []

    def look(_: TaskSpec, order: Order) -> Report:
        seen.append(tree_entries(order.work / "tests"))
        return Report(problem="enough seen")

    monkeypatch.setitem(runners.RUNNERS, "python", look)
    assert runners.run_hidden(task, work).detail == "enough seen"
    assert seen == [tree_entries(task.root / "repo" / "tests")]
    assert (work / "tests" / "more.py").is_file()


def test_the_name_scan_finds_every_test_the_writer_counted() -> None:
    for folder in [*discover_tasks(REPO, ("dev",)), *discover_tasks(REPO, ("frozen",))]:
        task = load_task(folder)
        if task.code_language == "none":
            continue
        assert len(expected_names(task)) == task.tests_expected, task.id


def test_a_missing_interpreter_is_an_error_not_a_pass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task = _task("py-invoice-rounding")
    monkeypatch.setattr(sys, "executable", "")
    result = runners.run_hidden(task, _work(tmp_path, task, {}))
    assert result.status == "error"
    assert "cannot run" in result.detail


@pytest.mark.parametrize("mark", ["skip: true", "todo: true"])
def test_a_typescript_test_that_is_skipped_is_no_pass(tmp_path: Path, mark: str) -> None:
    """The mark goes into a copy of the task: a test that did not count must never be a pass."""
    folder = tmp_path / "ts-slug-feature"
    shutil.copytree(_task("ts-slug-feature").root, folder)
    test_file = next((folder / "grader").rglob("*.test.ts"))
    text = test_file.read_text(encoding="utf-8")
    test_file.write_text(text.replace('", () =>', f'", {{ {mark} }}, () =>', 1), encoding="utf-8")
    task = load_task(folder)
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    result = runners.run_hidden(task, work)
    assert result.status == "fail"
    assert " skip: " in result.detail


def test_a_result_that_only_counts_the_tests_is_no_pass(tmp_path: Path) -> None:
    """The number in task.toml is a second count: a test that is lost from both files is noticed."""
    folder = tmp_path / "py-invoice-rounding"
    shutil.copytree(_task("py-invoice-rounding").root, folder)
    meta = folder / "task.toml"
    count = load_task(folder).tests_expected
    text = meta.read_text(encoding="utf-8")
    meta.write_text(text.replace(f"tests_expected = {count}", f"tests_expected = {count + 1}"))
    task = load_task(folder)
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    result = runners.run_hidden(task, work)
    assert result.status == "error"
    assert f"{count + 1} expected" in result.detail
