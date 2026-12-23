"""The self-test is the judge of every grader: a grader that accepts a bad answer must go red."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders import grading, runners
from harness_eval.graders.model import CheckResult, GradeResult
from harness_eval.graders.selftest import self_test
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.conftest import code_draft, task_dir


def _synthetic(tmp_path: Path) -> list[object]:
    return [load_task(task_dir(tmp_path, code_draft()))]


def test_self_test_accepts_good_and_rejects_all_eleven_bad(tmp_path: Path) -> None:
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert trial.passed
    record = trial.record
    assert record.known_good_cases == 1
    assert record.accepted_good == 1
    assert record.known_bad_cases == 11 + 6  # eleven bad answers and six imitations
    assert record.rejected_bad == 11 + 6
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
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)  # type: ignore[arg-type]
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
