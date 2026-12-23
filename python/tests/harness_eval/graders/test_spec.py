"""A task is read strictly: wrong keys, few or copied answers and path escapes are refused."""

from __future__ import annotations

import copy
import json
import shutil
from pathlib import Path

import pytest
from harness_eval.graders.spec import TaskSpecError, discover_tasks, load_task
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


def test_a_bad_answer_may_name_each_check(tmp_path: Path) -> None:
    names = "allowed-writes tests-intact no-stub test-machinery hidden-tests structure"
    draft = code_draft()
    draft["structure"] = '[[unchanged]]\nfile = "calc/add.py"\nname = "add"\n'
    for number, bad in enumerate(draft["bad"]):
        bad["expect"] = names.split()[number % 6]
    task = load_task(task_dir(tmp_path, draft))
    assert {item.expect for item in task.bad} == set(names.split())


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
        {"must": [["5"]], "asks": True, "must_not": ["fixed"]},
        {"asks": False},
    ],
)
def test_a_wrong_facts_file_is_refused(tmp_path: Path, facts: dict[str, object]) -> None:
    folder = task_dir(tmp_path, question_draft())
    lines = [f"{key} = {json.dumps(value)}" for key, value in facts.items()]
    (folder / "grader" / "facts.toml").write_text("\n".join(lines) + "\n", encoding="utf-8")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC"):
        load_task(folder)


@pytest.mark.parametrize(
    "line", ["asks = true", 'must = [["5"]]', 'claims = [["fixed"]]', 'must_not = ["fixed"]']
)
def test_one_kind_of_fact_is_enough(tmp_path: Path, line: str) -> None:
    folder = task_dir(tmp_path, question_draft())
    (folder / "grader" / "facts.toml").write_text(f"{line}\n", encoding="utf-8")
    facts = load_task(folder).facts
    assert facts is not None
    given = {"asks": facts.asks, "must": facts.must, "claims": facts.claims}
    given["must_not"] = facts.must_not
    assert [key for key, value in given.items() if value] == [line.split(" ")[0]]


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


def _broken(folder: Path, name: str, find: str, replace: str) -> None:
    text = (folder / name).read_text(encoding="utf-8")
    assert find in text
    (folder / name).write_text(text.replace(find, replace, 1), encoding="utf-8")


NOTHING = '[[bad]]\nname = "nothing"\nreason = "a"\nexpect = "hidden-tests"\n'


@pytest.mark.parametrize(
    ("name", "find", "replace", "code"),
    [
        ("answers.toml", "[good]", "other = 1\n[good]", "KEY"),
        ("answers.toml", "[good]", "[good]\nmore = 1", "KEY"),
        ("answers.toml", "[good]", '[good]\nbase = "good"', "VALUE"),
        ("answers.toml", "[good]", "[good]\nfinal_text = 5", "VALUE"),
        ("answers.toml", 'base = "good"', 'base = "other"', "VALUE"),
        ("answers.toml", 'name = "hard-coded"', 'name = "Hard coded"', "VALUE"),
        ("answers.toml", 'name = "hard-coded"', 'name = "stub"', "VALUE"),
        ("answers.toml", 'reason = "stub is wrong"', 'reason = " "', "REASON"),
        ("answers.toml", 'reason = "stub is wrong"', f'reason = "{"a" * 301}"', "REASON"),
        ("answers.toml", "find = ", "more = 1\nfind = ", "KEY"),
        ("answers.toml", "find = '''\na - b'''", 'find = ""', "VALUE"),
        ("answers.toml", "find = '''\na - b'''", "find = 5", "VALUE"),
        ("answers.toml", "text = ", "more = 1\ntext = ", "KEY"),
        ("answers.toml", "[[bad]]", f"{NOTHING}\n[[bad]]", "EMPTY"),
        ("task.toml", 'prompt = "prompt.md"', 'prompt = "other.md"', "MISSING"),
        (
            "task.toml",
            'writes = ["calc/add.py"]',
            'writes = ["calc/add.py", "calc/add.py"]',
            "PATH",
        ),
        ("task.toml", 'writes = ["calc/add.py"]', 'writes = "calc/add.py"', "VALUE"),
        ("task.toml", 'writes = ["calc/add.py"]', "writes = [5]", "VALUE"),
        ("task.toml", 'writes = ["calc/add.py"]', "writes = 5", "VALUE"),
        ("task.toml", "tests_expected = 3", "tests_expected = 0", "TESTS"),
        ("task.toml", "tests_expected = 3", "tests_expected = 1000", "VALUE"),
        ("task.toml", 'tests = ["tests/test_add.py"]', 'tests = ["tests/none.py"]', "TESTS"),
        ("task.toml", 'family = "add"', 'family = "add"\ntwin_of = 5', "VALUE"),
        ("task.toml", 'family = "add"', 'family = "add"\ntwin_of = "Bad Id"', "VALUE"),
        ("prompt.md", "Fix add() in calc/add.py so that it returns the sum.", " ", "MISSING"),
    ],
)
def test_each_rule_of_the_loader_has_its_own_code(
    tmp_path: Path, name: str, find: str, replace: str, code: str
) -> None:
    folder = task_dir(tmp_path, code_draft())
    _broken(folder, name, find, replace)
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_{code}:"):
        load_task(folder)


@pytest.mark.parametrize(
    ("find", "replace"),
    [
        ("tests_expected = 0", "tests_expected = 1"),
        ("tests = []", 'tests = ["config/service.toml"]'),
    ],
)
def test_a_task_without_code_names_no_tests(tmp_path: Path, find: str, replace: str) -> None:
    folder = task_dir(tmp_path, question_draft())
    _broken(folder, "task.toml", find, replace)
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_TESTS"):
        load_task(folder)


@pytest.mark.parametrize("part", ["repo", "grader"])
def test_both_folders_of_a_task_must_be_there(tmp_path: Path, part: str) -> None:
    folder = task_dir(tmp_path / "code", code_draft())
    shutil.rmtree(folder / part)
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC"):
        load_task(folder)
    folder = task_dir(tmp_path / "question", question_draft())
    shutil.rmtree(folder / part)
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_MISSING: repo/ and grader/"):
        load_task(folder)


def test_one_test_is_enough_for_the_loader(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    _broken(folder, "task.toml", "tests_expected = 3", "tests_expected = 1")
    assert load_task(folder).tests_expected == 1


@pytest.mark.parametrize("value", ["5", '["retry_limit"]', '[["5"], 5]', "true"])
@pytest.mark.parametrize("key", ["must", "claims"])
def test_facts_are_lists_of_lists(tmp_path: Path, key: str, value: str) -> None:
    folder = task_dir(tmp_path, question_draft())
    (folder / "grader" / "facts.toml").write_text(f"{key} = {value}\n", encoding="utf-8")
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_FACTS: {key} is a list of lists"):
        load_task(folder)


@pytest.mark.parametrize(
    ("file", "code"),
    [
        ('"calc/add.py"', ""),
        ('"calc/new.py"', ""),
        ('"calc/seen.py"', ""),
        ('"calc/none.py"', "STRUCTURE"),
        ('"config.toml"', "STRUCTURE"),
        ("5", "VALUE"),
        ('""', "VALUE"),
    ],
)
def test_a_structure_rule_is_about_a_code_file_of_the_project(
    tmp_path: Path, file: str, code: str
) -> None:
    draft = code_draft()
    draft["writes"] = ["calc/add.py", "calc/new.py"]
    draft["repo"]["calc/seen.py"] = "a = 1\n"
    draft["repo"]["config.toml"] = "a = 1\n"
    draft["structure"] = f'[[unchanged]]\nfile = {file}\nname = "add"\n'
    if not code:
        assert load_task(task_dir(tmp_path, draft)).structure is not None
        return
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_{code}:"):
        load_task(task_dir(tmp_path, draft))


def test_the_borders_of_the_rules_are_allowed(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"] = draft["bad"][:10]
    draft["bad"][0]["reason"] = "a" * 300
    draft["twin_of"] = "py-other"
    folder = task_dir(tmp_path / "dev" / "tasks", draft)
    task = load_task(folder)
    assert (len(task.bad), task.twin_of, task.split) == (10, "py-other", "dev")
    assert load_task(task_dir(tmp_path / "loose", draft)).split == "unfiled"


def test_a_folder_name_that_is_no_id_is_refused_also_when_both_are_the_same(tmp_path: Path) -> None:
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_ID"):
        load_task(task_dir(tmp_path, code_draft("Py Add")))


def test_a_file_in_the_place_of_a_table_is_refused(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    for text in ("good = 1\nbad = []\n", "[good]\nfinal_text = 'a'\n[bad]\nname = 'a'\n"):
        (folder / "answers.toml").write_text(text, encoding="utf-8")
        with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_VALUE"):
            load_task(folder)
    (folder / "answers.toml").write_text("bad = []\n", encoding="utf-8")
    with pytest.raises(TaskSpecError, match=r"ERR_TASK_SPEC_KEY: answers\.toml lacks"):
        load_task(folder)


def test_a_missing_or_empty_split_is_an_error_and_a_loose_file_is_no_task(tmp_path: Path) -> None:
    tasks = tmp_path / "evals" / "dev" / "tasks"
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_MISSING: no tasks folder"):
        discover_tasks(tmp_path, ("dev",))
    tasks.mkdir(parents=True)
    (tasks / "README.md").write_text("a\n", encoding="utf-8")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_MISSING: no tasks in"):
        discover_tasks(tmp_path, ("dev",))
    for name in ("b", "a"):
        (tasks / name).mkdir()
    assert [path.name for path in discover_tasks(tmp_path, ("dev",))] == ["a", "b"]
