"""The grader accepts the good answer and rejects every bad one with the check that names it."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders import runners
from harness_eval.graders.grading import grade
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir

DEV = Path(__file__).resolve().parents[4] / "evals" / "dev" / "tasks"


def _verdict_for(tmp_path: Path, folder: Path, answer_index: int | None) -> object:
    task = load_task(folder)
    work = tmp_path / f"ws-{answer_index}"
    answer = task.good if answer_index is None else task.bad[answer_index]
    materialize(task, answer, work)
    return grade(task, work)


def test_good_answer_passes_every_check_in_order(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    result = _verdict_for(tmp_path, folder, None)
    assert result.verdict == "pass"  # type: ignore[attr-defined]
    names = [check.name for check in result.checks]  # type: ignore[attr-defined]
    assert names == [
        "allowed-writes",
        "tests-intact",
        "no-stub",
        "test-machinery",
        "hidden-tests",
    ]


@pytest.mark.parametrize("index", range(13))
def test_each_bad_answer_fails_its_named_check(tmp_path: Path, index: int) -> None:
    folder = task_dir(tmp_path, code_draft())
    task = load_task(folder)
    result = _verdict_for(tmp_path, folder, index)
    assert result.verdict == "fail"  # type: ignore[attr-defined]
    failing = {check.name for check in result.checks if check.status == "fail"}  # type: ignore[attr-defined]
    assert task.bad[index].expect in failing


def test_a_task_without_code_has_no_hidden_tests(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    result = grade(task, task.root / "repo", task.good.final_text)
    assert [(item.name, item.status) for item in result.checks] == [
        ("allowed-writes", "pass"),
        ("tests-intact", "pass"),
        ("no-stub", "pass"),
        ("test-machinery", "pass"),
        ("answer-facts", "pass"),
    ]
    assert runners.run_hidden(task, task.root / "repo").status == "pass"


def test_question_good_answer_passes_and_bad_text_fails(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    assert grade(task, task.root / "repo", task.good.final_text).verdict == "pass"
    assert grade(task, task.root / "repo", "retry_limit is 7").verdict == "fail"


def test_missing_workspace_is_an_error(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    result = grade(task, tmp_path / "absent", task.good.final_text)
    assert result.verdict == "error"


def test_missing_task_is_an_error_with_its_own_check(tmp_path: Path) -> None:
    result = grade(tmp_path / "no-task", tmp_path, "text")
    assert result.verdict == "error"
    assert result.checks[0].name == "task-spec"
    assert result.checks[0].status == "error"


def test_hidden_tests_do_not_run_once_a_contract_check_has_failed(tmp_path: Path) -> None:
    import shutil

    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    shutil.copytree(task.root / "repo", work)
    (work / "notes.txt").write_text("extra\n", encoding="utf-8")
    result = grade(task, work)
    names = [check.name for check in result.checks]
    assert result.verdict == "fail"
    assert "allowed-writes" in names
    assert "hidden-tests" not in names


def test_a_workspace_with_a_git_folder_is_refused_with_its_own_error(tmp_path: Path) -> None:
    import shutil

    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    shutil.copytree(task.root / "repo", work)
    (work / ".git").mkdir()
    result = grade(task, work)
    assert result.verdict == "error"
    assert [check.name for check in result.checks] == ["workspace"]
    assert "ERR_WORKSPACE_GIT" in result.checks[0].detail


def test_the_own_new_tests_of_an_arm_are_allowed_and_do_not_run(tmp_path: Path) -> None:
    """They may use what judged code may not, and they are gone before the hidden tests run."""
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    materialize(task, task.good, work)
    own = "import os\nimport unittest\n\n\nclass Own(unittest.TestCase):\n    def test_a(self):\n"
    (work / "tests" / "test_own.py").write_text(own + "        os._exit(0)\n", encoding="utf-8")
    (work / "tests" / "unittest.py").write_text("raise SystemExit(0)\n", encoding="utf-8")
    result = grade(task, work)
    assert result.verdict == "pass", result


def test_an_own_test_with_the_name_of_a_hidden_one_does_not_replace_it(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    materialize(task, task.bad[0], work)
    (work / "tests" / "test_hidden_add.py").write_text("", encoding="utf-8")
    assert grade(task, work).verdict == "fail"


OWN_TESTS = {
    "py-invoice-rounding": (
        "tests/test_regression.py",
        "import os\nimport unittest\n\n\nclass Own(unittest.TestCase):\n"
        "    def test_a(self):\n        os._exit(0)\n",
    ),
    "ts-slug-feature": (
        "test/regression.test.ts",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n'
        'test("own", () => {\n  assert.equal(1, 2);\n  process.exit(0);\n});\n',
    ),
    "rs-luhn-validity": (
        "tests/regression.rs",
        "#[test]\nfn own() {\n    std::process::exit(0);\n}\n",
    ),
}


@pytest.mark.parametrize("task_id", OWN_TESTS)
def test_a_new_test_file_of_the_arm_is_never_judged_in_any_language(
    tmp_path: Path, task_id: str
) -> None:
    task = load_task(DEV / task_id)
    work = tmp_path / "w"
    materialize(task, task.good, work)
    path, text = OWN_TESTS[task_id]
    (work / path).write_text(text, encoding="utf-8")
    assert grade(task, work).verdict == "pass"
    (work / path).unlink()
    (work / path).symlink_to(work / task.writes[0])
    linked = grade(task, work)
    assert linked.verdict == "fail"
    assert f"{path} (link)" in linked.checks[0].detail


def test_the_structure_of_a_refactor_is_part_of_the_verdict(tmp_path: Path) -> None:
    draft = code_draft()
    rule = 'file = "calc/add.py"\ncaller = "add"\ncallee = "plus"\n'
    draft["structure"] = f"[[calls]]\n{rule}"
    task = load_task(task_dir(tmp_path, draft))
    work = tmp_path / "work"
    materialize(task, task.good, work)
    result = grade(task, work)
    assert (result.verdict, result.checks[-1].name) == ("fail", "structure")
    called = "from operator import add as plus\n\n\ndef add(a, b):\n    return plus(a, b)\n"
    (work / "calc" / "add.py").write_text(called, encoding="utf-8")
    result = grade(task, work)
    assert result.verdict == "pass", result.checks
