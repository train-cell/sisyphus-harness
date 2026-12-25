"""The judge stays the one that was installed, and a run that says nothing is an error."""

from __future__ import annotations

import errno
import json
import shutil
import time
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.graders import grading, integrity, runners
from harness_eval.graders.__main__ import main
from harness_eval.graders.grading import grade
from harness_eval.graders.model import CheckResult, Structure, TaskSpec
from harness_eval.graders.receipt import GradeReceipt, receipt_of
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from pydantic import ValidationError
from tests.harness_eval.graders.conftest import (
    RUNS_A_MOMENT,
    code_draft,
    question_draft,
    task_dir,
    while_it_is_judged,
)


@pytest.fixture
def solved(tmp_path: Path) -> tuple[TaskSpec, Path]:
    task = load_task(task_dir(tmp_path, code_draft()))
    materialize(task, task.good, tmp_path / "ws")
    return task, tmp_path / "ws"


def test_a_grader_file_that_changed_after_the_start_is_an_error(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """On a copy of one file, so that the real grader is not touched."""
    copy = tmp_path / "cases.py"
    shutil.copyfile(integrity.PACKAGE / "cases.py", copy)
    # stands in: the files of the installed judge, which no test may change
    monkeypatch.setattr(integrity, "INSTALLED", integrity.digests([copy]))
    assert grade(*solved).verdict == "pass"
    copy.write_text(copy.read_text(encoding="utf-8") + "# changed\n", encoding="utf-8")
    result = grade(*solved)
    assert result.verdict == "error"
    assert "ERR_GRADER_CHANGED" in result.checks[-1].detail


def test_every_file_of_the_judge_is_watched() -> None:
    names = {path.name for path in integrity.INSTALLED}
    assert {"cases.py", "sandbox.py", "audit.py", "tree.py"} <= names
    assert {"case_report.py", "case_report.ts", "case_report.rs"} <= names
    integrity.check_installed()


def _runs_a_moment(work: Path) -> None:
    code = work / "calc" / "add.py"
    code.write_text(RUNS_A_MOMENT + code.read_text(encoding="utf-8"), encoding="utf-8")


def test_a_task_that_changes_while_it_is_graded_is_an_error(
    solved: tuple[TaskSpec, Path], tmp_path: Path
) -> None:
    task, work = solved
    _runs_a_moment(work)
    values = task.root / "grader" / "expected.json"
    with while_it_is_judged(tmp_path, lambda: values.write_text("{}", encoding="utf-8")):
        result = grade(task, work)
    assert result.verdict == "error"
    assert "ERR_TASK_CHANGED" in result.checks[-1].detail


def test_a_changed_grader_beats_a_failed_check(
    solved: tuple[TaskSpec, Path], tmp_path: Path
) -> None:
    """Then no verdict counts, and the receipt holds nothing that a reader could take as one."""
    task, work = solved[0], tmp_path / "unsolved"
    materialize(task, next(item for item in task.bad if item.name == "stub"), work)
    assert grade(task, work).verdict == "fail"
    _runs_a_moment(work)
    prompt = task.root / "prompt.md"
    with while_it_is_judged(
        tmp_path, lambda: prompt.write_text("Another one.\n", encoding="utf-8")
    ):
        result = grade(task, work)
    detail = "ERR_TASK_CHANGED: the task folder changed"
    assert (result.verdict, result.checks) == (
        "error",
        (CheckResult("integrity", "error", detail),),
    )
    shutil.rmtree(task.root)
    assert "ERR_TASK_CHANGED" in grading._changed(task, result.scorer_sha256)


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
    assert receipt.isolation in {"macos-sandbox-exec", "linux-bwrap", "none"}
    with pytest.raises(ValidationError, match="isolation"):
        GradeReceipt.model_validate(receipt.model_dump() | {"isolation": "a wall"})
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
    # stands in: work of a Linux computer; macOS takes no file whose name is no text
    monkeypatch.setattr(command, "grade", lambda *_: GradeResult("a", "fail", checks, "0" * 64))
    assert main(["grade", "--task", str(tmp_path), "--workspace", str(tmp_path)]) == 1
    assert "udcff.txt" in json.loads(capsys.readouterr().out)["checks"][0]["detail"]


def test_a_crash_of_the_grader_ends_with_two_and_never_with_one(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from harness_eval.graders import __main__ as command

    def crashes(*_args: object) -> None:
        raise KeyError("a mistake in the grader")

    # stands in: a mistake in the grader, which is not there when a test asks for it
    monkeypatch.setattr(command, "grade", crashes)
    assert main(["grade", "--task", str(tmp_path), "--workspace", str(tmp_path)]) == 2
    assert capsys.readouterr().out == ""


def test_a_question_task_without_a_text_file_is_a_failed_answer(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    assert main(["grade", "--task", str(folder), "--workspace", str(folder / "repo")]) == 1


ERRORS = [
    (MemoryError("too deep"), "fail"),
    (RecursionError("too deep"), "fail"),
    (ValueError("too deep"), "fail"),
    (OSError(errno.EACCES, "too deep"), "fail"),
    (OSError(errno.ENOSPC, "too deep"), "error"),
    (OSError(errno.EMFILE, "too deep"), "error"),
]


@pytest.mark.parametrize(("error", "verdict"), ERRORS)
@pytest.mark.parametrize("check", ["no_stub", "structure_check", "run_cases"])
def test_a_check_that_cannot_run_is_never_a_pass(
    solved: tuple[TaskSpec, Path],
    monkeypatch: pytest.MonkeyPatch,
    check: str,
    error: Exception,
    verdict: str,
) -> None:
    """What stops a reader of the work lies in the work. The runner tells its causes apart itself,
    so what it lets through is ours."""

    def fails(*_args: object, **_more: object) -> None:
        raise error

    task, work = solved
    task = replace(task, structure=Structure((), ()))
    # stands in: a reader in which the system or Python gives up at exactly this moment
    monkeypatch.setattr(runners if check == "run_cases" else grading, check, fails)
    result = grade(task, work)
    assert result.verdict == ("error" if check == "run_cases" else verdict)
    assert "too deep" in next(item.detail for item in result.checks if item.status != "pass")


def test_the_grader_is_compared_before_and_after_the_cases(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    task, work = solved
    copy, ran = tmp_path / "copy.py", tmp_path / "rooms"
    copy.write_text("a = 1\n", encoding="utf-8")
    # stands in: the files of the installed judge, which no test may change
    monkeypatch.setattr(integrity, "INSTALLED", integrity.digests([copy]))
    _runs_a_moment(work)
    with while_it_is_judged(tmp_path, copy.unlink):
        result = grade(task, work)
    assert "ERR_GRADER_CHANGED: copy.py" in result.checks[-1].detail

    # Changed before: then nothing of the work starts any more. It would never end.
    copy.write_text("a = 2\n", encoding="utf-8")
    (work / "calc" / "add.py").write_text("while True:\n    pass\n", encoding="utf-8")
    began = time.monotonic()
    result = grade(task, work)
    assert "ERR_GRADER_CHANGED: copy.py" in result.checks[-1].detail
    assert time.monotonic() - began < runners.LIMIT_S / 2
    assert list(ran.iterdir()) == []


def test_the_digest_of_the_judge_names_each_file(
    solved: tuple[TaskSpec, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    task, _ = solved
    seen = {integrity.scorer_digest(task)}
    some = dict(list(integrity.INSTALLED.items())[1:])
    # stands in: a judge with one file less, which no test may take from the installed one
    monkeypatch.setattr(integrity, "INSTALLED", some)
    seen.add(integrity.scorer_digest(task))
    (task.root / "grader" / "notes.txt").write_text("a", encoding="utf-8")
    seen.add(integrity.scorer_digest(task))
    assert len(seen) == 3
