"""A task is read strictly: wrong keys, few or copied answers and path escapes are refused."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from harness_eval.graders.spec import TaskSpecError, load_task
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir


def test_loads_a_complete_code_task(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    task = load_task(folder)
    assert task.id == "py-add-sum"
    assert task.code_language == "python"
    assert task.writes == ("calc/add.py",)
    assert task.tests_expected == 3
    assert task.good.edits[0].replace == "a + b"
    assert len(task.bad) == 13
    assert {answer.expect for answer in task.bad} >= {"hidden-tests", "no-stub", "tests-intact"}


def test_loads_a_question_task_with_its_facts(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    assert task.kind == "question"
    assert task.writes == ()
    assert task.facts is not None
    assert task.facts.must[0] == ("retry_limit",)
    assert task.facts.claims == (("is 7", "fixed"),)
    assert task.facts.asks is False


def test_unknown_key_in_task_toml_is_refused(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    with (folder / "task.toml").open("a", encoding="utf-8") as handle:
        handle.write('secret_grader_hint = "x"\n')
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_KEY"):
        load_task(folder)


def test_id_must_match_the_folder_name(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft(), name="other-name")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_ID"):
        load_task(folder)


def test_fewer_than_ten_bad_answers_are_refused(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"] = draft["bad"][:9]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_BAD_COUNT"):
        load_task(task_dir(tmp_path, draft))


def test_copied_bad_answers_are_refused(tmp_path: Path) -> None:
    draft = copy.deepcopy(code_draft())
    draft["bad"][1] = copy.deepcopy(draft["bad"][0]) | {"name": "renamed"}
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_COPY"):
        load_task(task_dir(tmp_path, draft))


def test_bad_answer_equal_to_the_good_one_is_refused(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"][0] = {"name": "same", "reason": "same", "expect": "hidden-tests"} | draft["good"]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_COPY"):
        load_task(task_dir(tmp_path, draft))


def test_unknown_expected_check_is_refused(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"][0]["expect"] = "looks-fine"
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_EXPECT"):
        load_task(task_dir(tmp_path, draft))


@pytest.mark.parametrize("bad_path", ["../escape.py", "/etc/passwd", "calc/../../x.py", "a\\b.py"])
def test_path_escapes_are_refused(tmp_path: Path, bad_path: str) -> None:
    draft = code_draft()
    draft["writes"] = [bad_path]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_PATH"):
        load_task(task_dir(tmp_path, draft))


def test_read_only_task_may_not_list_writes(tmp_path: Path) -> None:
    draft = question_draft()
    draft["writes"] = ["config/service.toml"]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_READ_ONLY"):
        load_task(task_dir(tmp_path, draft))


def test_code_task_needs_visible_tests_and_hidden_tests(tmp_path: Path) -> None:
    draft = code_draft()
    draft["tests"] = []
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_TESTS"):
        load_task(task_dir(tmp_path, draft))


def test_question_task_needs_facts(tmp_path: Path) -> None:
    draft = question_draft()
    del draft["facts"]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_FACTS"):
        load_task(task_dir(tmp_path, draft))


def test_missing_task_folder_is_an_error_not_a_skip(tmp_path: Path) -> None:
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_MISSING"):
        load_task(tmp_path / "absent")


def test_answer_hidden_from_repo_is_not_copied_into_the_start_state(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    names = {path.name for path in (folder / "repo").rglob("*") if path.is_file()}
    assert "answers.toml" not in names
    assert "task.toml" not in names


@pytest.mark.parametrize(
    "facts",
    [
        {"claims": ["fixed"]},
        {"claims": [["fixed"], []]},
        {"must": [[""]]},
        {"must": ["retry_limit"]},
        {"must": []},
        {"must": [["5"]], "asks": "yes"},
        {"must": [["5"]], "unknown": [["x"]]},
        {"must": [["5"]], "claims": [["fixed"]], "must_not": ["fixed"]},
    ],
)
def test_a_wrong_facts_file_is_refused(tmp_path: Path, facts: dict[str, object]) -> None:
    folder = task_dir(tmp_path, question_draft())
    lines = [f"{key} = {json.dumps(value)}" for key, value in facts.items()]
    (folder / "grader" / "facts.toml").write_text("\n".join(lines) + "\n", encoding="utf-8")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC"):
        load_task(folder)


def test_a_task_that_only_has_to_ask_is_complete(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    (folder / "grader" / "facts.toml").write_text("asks = true\n", encoding="utf-8")
    facts = load_task(folder).facts
    assert facts is not None
    assert facts.asks is True


def test_a_missing_prompt_is_an_error_of_the_task(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    (folder / "prompt.md").unlink()
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_MISSING"):
        load_task(folder)


@pytest.mark.parametrize(
    ("line", "replacement"),
    [
        ('family = "add"', "family = 5"),
        ('family = "add"', 'family = ""'),
        ("tests_expected = 3", 'tests_expected = "3"'),
        ("tests_expected = 3", "tests_expected = true"),
        ('writes = ["calc/add.py"]', 'writes = ["calc/add.py", "tests/test_add.py"]'),
        ('writes = ["calc/add.py"]', 'writes = ["calc/new.py"]'),
        ('writes = ["calc/add.py"]', "writes = []"),
        ('grader = "python -m harness_eval.graders grade"', 'grader = "true"'),
        ('kind = "bug_fix"', "kind = []"),
        ("protected = false", 'protected = "no"'),
    ],
)
def test_a_wrong_value_in_task_toml_is_refused(tmp_path: Path, line: str, replacement: str) -> None:
    folder = task_dir(tmp_path, code_draft())
    text = (folder / "task.toml").read_text(encoding="utf-8")
    assert line in text
    (folder / "task.toml").write_text(text.replace(line, replacement), encoding="utf-8")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC"):
        load_task(folder)
