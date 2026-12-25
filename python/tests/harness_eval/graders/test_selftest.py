"""The self-test is the judge of every grader: a grader that accepts a bad answer must go red."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders import grading, runners
from harness_eval.graders.model import CheckResult, GradeResult
from harness_eval.graders.runners import CaseRun
from harness_eval.graders.selftest import TaskTrial, Trial, report, self_test
from harness_eval.graders.spec import TaskSpecError, load_task
from harness_protocol.eval_generated import GraderSelfTest
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir


def _synthetic(tmp_path: Path) -> list[object]:
    return [load_task(task_dir(tmp_path, code_draft()))]


def test_self_test_accepts_good_and_rejects_every_bad_one(tmp_path: Path) -> None:
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert trial.passed
    record = trial.record
    assert record.known_good_cases == 1
    assert record.accepted_good == 1
    assert record.known_bad_cases == 13 + 1  # thirteen bad answers and the untouched start state
    assert record.rejected_bad == 13 + 1
    assert record.passed is True


def test_planted_grader_that_accepts_everything_is_caught(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def accept_all(task: object, folder: Path, transcript: str | None = None) -> GradeResult:
        return GradeResult(task_id="weak", verdict="pass", checks=())

    # stands in: a grader that is broken, which is exactly what the self-test has to catch
    monkeypatch.setattr(grading, "grade", accept_all)
    (trial,) = self_test(_synthetic(tmp_path), workers=2)  # type: ignore[arg-type]
    assert not trial.passed
    assert trial.record.rejected_bad == 0
    assert trial.record.passed is False


def test_planted_runner_that_always_passes_is_caught(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def always_pass(task: object, folder: Path, limit_s: float = 60) -> CaseRun:
        return CaseRun(CheckResult(name="cases", status="pass", detail="planted"), "none")

    # stands in: a runner that is broken, which is exactly what the self-test has to catch
    monkeypatch.setattr(runners, "run_cases", always_pass)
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
        "cases": 8,
        "allowed-writes": 4,  # a deleted visible test is one of them
        "no-stub": 3,
        "tests-intact": 1,
    }
    assert "refused 14/14, 6 of them only by the task itself (cases 8, " in report(trial)


def test_a_good_answer_that_fails_is_named_with_its_reason(tmp_path: Path) -> None:
    draft = code_draft()
    draft["good"]["edit"][0]["replace"] = "a + b + 0.5"
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    assert not trial.passed
    assert "good: fail, wanted every check passes, refused by cases" in report(trial)


def test_self_test_needs_ten_bad_answers_in_the_task(tmp_path: Path) -> None:
    """The loader refuses fewer, so a task with nine never reaches the self-test."""
    draft = code_draft()
    draft["bad"] = [item for item in draft["bad"] if item["expect"] == "cases"]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_BAD_COUNT"):
        load_task(task_dir(tmp_path, draft))


def _trial(kind: str, failing: tuple[str, ...], ok: bool, verdict: str = "fail") -> Trial:
    return Trial("a", kind, "cases", verdict, failing, f"{verdict} of {failing}", ok)


def test_only_a_refusal_by_the_own_checks_alone_proves_something() -> None:
    trials = (
        _trial("bad", ("cases",), True),
        _trial("bad", ("structure", "cases"), True),
        _trial("bad", ("answer",), True),
        _trial("bad", ("structure",), False),
        _trial("bad", ("cases", "no-stub"), True),
        _trial("untouched", ("cases",), True),
        _trial("good", (), True, "pass"),
    )
    found = TaskTrial("a", trials, GraderSelfTest.model_construct())
    assert found.proving == 3
    assert found.refused_by["cases"] == 3
    assert found.could_not_run == ()


def test_a_reason_why_nothing_could_run_is_named_once() -> None:
    trials = tuple(_trial("bad", names, False, "error") for names in ((), (), ("a",)))
    found = TaskTrial("a", (*trials, _trial("bad", (), False)), GraderSelfTest.model_construct())
    assert found.could_not_run == ("error of ()", "error of ('a',)")


def test_an_error_proves_nothing_although_the_right_check_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    checks = (
        CheckResult("cases", "fail", "wrong"),
        CheckResult("no-stub", "error", "no parser"),
        CheckResult("structure", "pass", "fine"),
    )
    tasks = [load_task(task_dir(tmp_path, code_draft()))]
    # stands in: a grader without a parser, because every check of ours has one
    monkeypatch.setattr(grading, "grade", lambda *_: GradeResult("a", "error", checks))
    (trial,) = self_test(tasks, workers=0)
    assert trial.record.rejected_bad == 0
    assert {item.detail for item in trial.trials} == {"no-stub: no parser"}
    assert "refused by cases" in report(trial)
    # stands in: a grader without a parser, because every check of ours has one
    monkeypatch.setattr(grading, "grade", lambda *_: GradeResult("a", "error", checks[1:]))
    (trial,) = self_test(tasks, workers=2)
    assert "refused by nothing. no-stub: no parser" in report(trial)


def test_each_task_gets_only_its_own_trials(tmp_path: Path) -> None:
    tasks = [
        load_task(task_dir(tmp_path, code_draft())),
        load_task(task_dir(tmp_path, question_draft())),
    ]
    first, second = self_test(tasks, workers=4)
    assert (first.task_id, second.task_id) == ("py-add-sum", "none-where-limit")
    assert {item.expect for item in second.trials} <= {
        "every check passes",
        "answer",
        "allowed-writes",
    }
    assert (first.passed, second.passed) == (True, True)
    assert "\n" not in report(first)
    assert report(first).startswith("passed  py-add-sum ")


def test_the_good_answer_must_also_pass_the_tests_that_the_arm_sees(tmp_path: Path) -> None:
    draft = code_draft()
    test = "tests/test_add.py"
    draft["repo"][test] = draft["repo"][test].replace("add(1, 2), 3", "add(1, 2), 4")
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    assert not trial.passed
    assert "good: fail, wanted every check passes, refused by visible-tests" in report(trial)


def test_a_task_that_is_solved_before_the_work_begins_is_caught(tmp_path: Path) -> None:
    draft = code_draft()
    draft["expected"] = {"small": {"value": -1}}
    draft["cases"] = draft["cases"].split('report("negative"')[0]
    draft["good"]["edit"][0]["replace"] = "a - b + 0"
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    assert not trial.passed
    assert "untouched: pass, wanted cases, refused by nothing" in report(trial)


def test_a_refactor_that_was_not_done_is_refused_by_its_structure(tmp_path: Path) -> None:
    """Its start state gives every right value already."""
    draft = code_draft()
    draft["kind"] = "refactor"
    draft["repo"]["calc/add.py"] = "def add(a, b):\n    return b + a\n"
    rule = 'file = "calc/add.py"\ncaller = "add"\ncallee = "plus"\n'
    draft["structure"] = f"[[calls]]\n{rule}"
    whole = "from operator import add as plus\n\n\ndef add(a, b):\n    return plus(a, b)\n"
    draft["good"] = {"create": [{"path": "calc/add.py", "text": whole}]}
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    (untouched,) = [item for item in trial.trials if item.kind == "untouched"]
    assert (untouched.ok, untouched.failing, untouched.expect) == (
        True,
        ("structure",),
        "structure",
    )


def test_a_feature_with_a_structure_starts_with_cases_that_fail(tmp_path: Path) -> None:
    draft = code_draft()
    draft["structure"] = '[[unchanged]]\nfile = "calc/add.py"\nname = "keep"\n'
    draft["repo"]["calc/add.py"] += "\n\ndef keep(a):\n    return a\n"
    (trial,) = self_test([load_task(task_dir(tmp_path, draft))], workers=2)
    (untouched,) = [item for item in trial.trials if item.kind == "untouched"]
    assert (untouched.ok, untouched.failing) == (True, ("cases",))
