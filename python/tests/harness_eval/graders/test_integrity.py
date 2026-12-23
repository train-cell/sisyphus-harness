"""The judge stays the one that was installed, and a run that says nothing is an error."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from harness_eval.graders import grading, integrity, run_model, runners
from harness_eval.graders.__main__ import main
from harness_eval.graders.grading import grade
from harness_eval.graders.model import CheckResult, TaskSpec
from harness_eval.graders.processes import RunnerError
from harness_eval.graders.receipt import GradeReceipt, receipt_of
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from pydantic import ValidationError
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir


@pytest.fixture
def solved(tmp_path: Path) -> tuple[TaskSpec, Path]:
    task = load_task(task_dir(tmp_path, code_draft()))
    materialize(task, task.good, tmp_path / "ws")
    return task, tmp_path / "ws"


def test_a_grader_file_that_changed_after_the_start_is_an_error(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """On a copy of one file, so that the real grader is not touched."""
    copy = tmp_path / "trusted_unittest.py"
    shutil.copyfile(integrity.PACKAGE / "trusted_unittest.py", copy)
    monkeypatch.setattr(integrity, "INSTALLED", integrity.digests([copy]))
    assert grade(*solved).verdict == "pass"
    copy.write_text(copy.read_text(encoding="utf-8") + "# changed\n", encoding="utf-8")
    result = grade(*solved)
    assert result.verdict == "error"
    assert "ERR_GRADER_CHANGED" in result.checks[-1].detail


def test_every_file_of_the_judge_is_watched() -> None:
    names = {path.name for path in integrity.INSTALLED}
    assert {"trusted_unittest.py", "machinery.py", "audit.py", "tree.py"} <= names
    integrity.check_installed()


def test_a_task_that_changes_while_it_is_graded_is_an_error(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    task, work = solved
    hidden = next((task.root / "grader").rglob("*.py"))
    run = runners.RUNNERS["python"]

    def edits_the_task(spec: TaskSpec, order: run_model.Order) -> run_model.Report:
        report = run(spec, order)
        hidden.write_text("", encoding="utf-8")
        return report

    monkeypatch.setitem(runners.RUNNERS, "python", edits_the_task)
    result = grade(task, work)
    assert result.verdict == "error"
    assert "ERR_TASK_CHANGED" in result.checks[-1].detail


@pytest.mark.parametrize(
    "text",
    [
        "",
        "[]",
        "{",
        '{"token": "t"}',
        '{"token": "t", "tests": {}}',
        '{"token": 5, "tests": []}',
        '{"tests": []}',
        '{"token": "t", "tests": ["abc"]}',
        '{"token": "t", "tests": [["a", "fail", 5]]}',
        '{"token": "t", "tests": [[5, "fail", "a"]]}',
        '{"token": "t", "tests": [["a", "pass"]]}',
        '{"token": "t", "tests": [["a", "fine", ""]]}',
        '{"token": "t", "tests": [["a", 1, ""]]}',
        "[" * 100_000,
    ],
)
def test_a_report_of_the_wrong_shape_is_an_error(tmp_path: Path, text: str) -> None:
    target = tmp_path / "report.json"
    target.write_text(text, encoding="utf-8")
    with pytest.raises(RunnerError, match="report"):
        run_model.read_report(target)


def test_code_that_the_python_parser_cannot_hold_is_an_error(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    deep = "X = " + "-" * 20_000 + "1\n"
    (work / "calc" / "add.py").write_text(deep, encoding="utf-8")
    assert grade(task, work).verdict == "error"


def test_an_error_next_to_a_failed_check_is_still_an_error(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(grading, "no_stub", lambda *_: CheckResult("no-stub", "fail", "x"))
    monkeypatch.setattr(
        runners, "run_hidden", lambda *_: CheckResult("hidden-tests", "error", "no tool")
    )
    assert grade(*solved).verdict == "error"


def test_a_giant_file_is_refused_without_reading_it(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    with (work / "calc" / "add.py").open("ab") as handle:
        handle.truncate(1 << 40)  # one tebibyte that takes no space on the disk
    result = grade(task, work)
    assert result.verdict == "fail"
    assert "calc/add.py (giant)" in result.checks[0].detail


def test_the_receipt_is_checked_before_it_is_printed(solved: tuple[TaskSpec, Path]) -> None:
    receipt = receipt_of(grade(*solved))
    assert receipt.task_id == "py-add-sum"
    assert receipt.verdict == "pass"
    assert len(receipt.scorer_sha256) == 64
    broken = receipt.model_dump() | {"verdict": "passed"}
    with pytest.raises(ValidationError):
        GradeReceipt.model_validate(broken)
    failed = {"name": "no-stub", "status": "fail", "detail": "x"}
    with pytest.raises(ValidationError, match="verdict"):
        GradeReceipt.model_validate(receipt.model_dump() | {"checks": [failed]})
    with pytest.raises(ValidationError, match="verdict"):
        GradeReceipt.model_validate(receipt.model_dump() | {"checks": []})


def test_a_detail_with_a_name_that_is_not_text_can_still_be_printed(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from harness_eval.graders import __main__ as command
    from harness_eval.graders.model import CheckResult, GradeResult

    checks = (CheckResult("allowed-writes", "fail", "changed \udcff.txt"),)
    monkeypatch.setattr(command, "grade", lambda *_: GradeResult("a", "fail", checks, "0" * 64))
    assert main(["grade", "--task", str(tmp_path), "--workspace", str(tmp_path)]) == 1
    assert "udcff.txt" in json.loads(capsys.readouterr().out)["checks"][0]["detail"]


def test_a_crash_of_the_grader_ends_with_two_and_never_with_one(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from harness_eval.graders import __main__ as command

    def crashes(*_args: object) -> None:
        raise KeyError("a mistake in the grader")

    monkeypatch.setattr(command, "grade", crashes)
    assert main(["grade", "--task", str(tmp_path), "--workspace", str(tmp_path)]) == 2
    assert capsys.readouterr().out == ""


def test_a_question_task_without_a_text_file_is_a_failed_answer(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    assert main(["grade", "--task", str(folder), "--workspace", str(folder / "repo")]) == 1


ERRORS = [
    MemoryError("too deep"),
    RecursionError("too deep"),
    OSError("too deep"),
    ValueError("too deep"),
    subprocess.SubprocessError("too deep"),
]


@pytest.mark.parametrize("error", ERRORS)
@pytest.mark.parametrize("check", ["allowed_writes", "no_stub", "machinery_check"])
def test_a_check_that_cannot_run_is_an_error_and_never_a_pass(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch, check: str, error: Exception
) -> None:
    def fails(*_args: object, **_more: object) -> None:
        raise error

    monkeypatch.setattr(grading, check, fails)
    result = grade(*solved)
    assert result.verdict == "error"
    assert "too deep" in next(item.detail for item in result.checks if item.status == "error")


def test_the_grader_is_compared_before_and_after_the_hidden_tests(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    copy = tmp_path / "copy.py"
    calls = []
    for changes_when in ("before", "after"):
        copy.write_text("a = 1\n", encoding="utf-8")
        monkeypatch.setattr(integrity, "INSTALLED", integrity.digests([copy]))

        def judged(*_: object, when: str = changes_when) -> CheckResult:
            calls.append(when)
            copy.unlink()
            return CheckResult("hidden-tests", "pass", "")

        monkeypatch.setattr(runners, "run_hidden", judged)
        if changes_when == "before":
            copy.write_text("a = 2\n", encoding="utf-8")
        result = grade(*solved)
        assert "ERR_GRADER_CHANGED: copy.py" in result.checks[-1].detail
    assert calls == ["after"]


def test_the_digest_of_the_judge_names_each_file(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    task, _ = solved
    seen = {integrity.scorer_digest(task)}
    some = dict(list(integrity.INSTALLED.items())[1:])
    monkeypatch.setattr(integrity, "INSTALLED", some)
    seen.add(integrity.scorer_digest(task))
    (task.root / "grader" / "notes.txt").write_text("a", encoding="utf-8")
    seen.add(integrity.scorer_digest(task))
    assert len(seen) == 3
