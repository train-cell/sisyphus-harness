"""The self-test is the judge of every grader: a grader that accepts a bad answer must go red."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders import grading, runners
from harness_eval.graders.model import CheckResult, GradeResult
from harness_eval.graders.selftest import report, self_test
from harness_eval.graders.spec import TaskSpecError, load_task
from tests.harness_eval.graders.conftest import code_draft, task_dir


def _synthetic(tmp_path: Path) -> list[object]:
    return [load_task(task_dir(tmp_path, code_draft()))]


def test_self_test_accepts_good_and_rejects_every_bad_one(tmp_path: Path) -> None:
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert trial.passed
    record = trial.record
    assert record.known_good_cases == 1
    assert record.accepted_good == 1
    assert record.known_bad_cases == 13 + 6  # thirteen bad answers and six imitations
    assert record.rejected_bad == 13 + 6
    assert record.passed is True


def test_planted_grader_that_accepts_everything_is_caught(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def accept_all(task: object, folder: Path, transcript: str | None = None) -> GradeResult:
        return GradeResult(task_id="weak", verdict="pass", checks=())

    monkeypatch.setattr(grading, "grade", accept_all)
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert not trial.passed
    assert trial.record.rejected_bad == 0
    assert trial.record.passed is False


def test_planted_hidden_test_runner_that_always_passes_is_caught(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def always_pass(task: object, folder: Path, timeout_s: int = 60) -> CheckResult:
        return CheckResult(name="hidden-tests", status="pass", detail="planted")

    monkeypatch.setattr(runners, "run_hidden", always_pass)
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert not trial.passed
    hard_coded = [item for item in trial.trials if item.answer == "hard-coded"]
    assert hard_coded
    assert hard_coded[0].verdict != "fail"


def test_an_answer_that_does_not_apply_is_an_error_not_a_pass(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"][0]["edit"] = [{"path": "calc/add.py", "find": "not there", "replace": "x"}]
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    assert not trial.passed
    broken = next(item for item in trial.trials if item.answer == "hard-coded")
    assert broken.verdict == "error"
    assert "ERR_ANSWER_FIND" in broken.detail


def test_record_is_the_pydantic_grader_self_test(tmp_path: Path) -> None:
    from harness_protocol.eval_generated import GraderSelfTest

    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert isinstance(trial.record, GraderSelfTest)
    assert trial.record.grader_id == "py-add-sum"
    assert len(trial.record.scorer_sha256) == 64


def test_a_bad_answer_that_another_check_refuses_does_not_count(tmp_path: Path) -> None:
    """The entry says why the answer is bad. Refused for another reason, it proves nothing."""
    draft = code_draft()
    stub = next(item for item in draft["bad"] if item["name"] == "stub")
    stub["expect"] = "tests-intact"
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    assert not trial.passed
    assert trial.record.rejected_bad == trial.record.known_bad_cases - 1
    text = report(trial)
    assert "stub: fail, wanted tests-intact, refused by no-stub" in text


def test_a_task_needs_six_bad_answers_that_only_its_own_checks_refuse(tmp_path: Path) -> None:
    draft = code_draft()
    (enough,) = self_test([load_task(task_dir(tmp_path / "six", draft))], workers=2)
    assert (enough.proving, enough.passed) == (6, True)
    own = next(item for item in draft["bad"] if item["name"] == "swapped")
    own.update(expect="allowed-writes", create=[{"path": "more.txt", "text": "x\n"}])
    (few,) = self_test([load_task(task_dir(tmp_path / "five", draft))], workers=2)
    assert few.record.rejected_bad == few.record.known_bad_cases
    assert (few.proving, few.passed) == (5, False)
    assert few.record.passed is False
    assert "5 bad answers are refused only by" in report(few)


def test_the_report_counts_the_refusals_of_each_check(tmp_path: Path) -> None:
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert trial.refused_by == {
        "hidden-tests": 8,
        "allowed-writes": 4,  # a deleted visible test is one of them
        "no-stub": 3,
        "tests-intact": 1,
    }
    assert "refused 19/19, 6 of them only by the task itself (hidden-tests 8, " in report(trial)


def test_a_good_answer_that_fails_is_named_with_its_reason(tmp_path: Path) -> None:
    draft = code_draft()
    draft["good"]["edit"][0]["replace"] = "a + b + 0.5"
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    assert not trial.passed
    assert "good: fail, wanted every check passes, refused by hidden-tests" in report(trial)


def test_self_test_needs_ten_bad_answers_in_the_task(tmp_path: Path) -> None:
    """The loader refuses fewer, so a task with nine never reaches the self-test."""
    draft = code_draft()
    draft["bad"] = [item for item in draft["bad"] if item["expect"] == "hidden-tests"]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_BAD_COUNT"):
        load_task(task_dir(tmp_path, draft))
