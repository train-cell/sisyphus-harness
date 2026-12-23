"""A task is read strictly: wrong keys, few or copied answers and path escapes are refused."""

from __future__ import annotations

import copy
import shutil
from pathlib import Path

import pytest
from harness_eval.graders.model import Expected
from harness_eval.graders.spec import TaskSpecError, discover_tasks, load_task
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir


def test_loads_a_complete_code_task(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    task = load_task(folder)
    assert task.id == "py-add-sum"
    assert task.code_language == "python"
    assert task.writes == ("calc/add.py",)
    assert task.cases["small"] == Expected(value=3)
    assert (task.check, task.answer, task.needs_answer) == (None, None, False)
    assert task.good.edits[0].replace == "a + b"
    assert len(task.bad) == 13
    assert {answer.expect for answer in task.bad} >= {"cases", "no-stub", "tests-intact"}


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
    draft["bad"][0] = {"name": "same", "reason": "same", "expect": "cases"} | draft["good"]
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_COPY"):
        load_task(task_dir(tmp_path, draft))


def test_a_bad_answer_may_name_each_check(tmp_path: Path) -> None:
    names = "allowed-writes tests-intact no-stub cases structure"
    draft = code_draft()
    draft["structure"] = '[[unchanged]]\nfile = "calc/add.py"\nname = "add"\n'
    for number, bad in enumerate(draft["bad"]):
        bad["expect"] = names.split()[number % 5]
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


def test_a_code_task_needs_visible_tests(tmp_path: Path) -> None:
    draft = code_draft()
    draft["tests"] = []
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_TESTS"):
        load_task(task_dir(tmp_path, draft))


def test_missing_task_folder_is_an_error_not_a_skip(tmp_path: Path) -> None:
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_MISSING"):
        load_task(tmp_path / "absent")


def test_answer_hidden_from_repo_is_not_copied_into_the_start_state(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    names = {path.name for path in (folder / "repo").rglob("*") if path.is_file()}
    assert "answers.toml" not in names
    assert "task.toml" not in names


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
        ("time_limit_s = 600", 'time_limit_s = "600"'),
        ("time_limit_s = 600", "time_limit_s = true"),
        ("time_limit_s = 600", "time_limit_s = 29"),
        ("token_limit = 200000", "token_limit = 5000001"),
        ('kind = "bug_fix"', 'kind = "question"'),
        ('code_language = "python"', 'code_language = "none"'),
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


NOTHING = '[[bad]]\nname = "nothing"\nreason = "a"\nexpect = "cases"\n'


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
        ("task.toml", 'family = "add"', 'family = "add"\ntests_expected = 3', "KEY"),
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
    [("tests = []", 'tests = ["config/service.toml"]')],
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


# ---- the files of the grader ----


@pytest.mark.parametrize(
    ("content", "code"),
    [
        ("", "JSON"),
        ("[]", "JSON"),
        ("[1]", "JSON"),
        ("{}", "JSON"),
        ('{"small": {"value": 1}, "small": {"value": 2}}', "JSON"),
        ('{"small": {"value": NaN}}', "JSON"),
        ('{"small": 3}', "EXPECTED"),
        ('{"small": {}}', "EXPECTED"),
        ('{"small": {"value": 3, "raises": "ValueError"}}', "EXPECTED"),
        ('{"small": {"value": 3, "note": "a"}}', "EXPECTED"),
        ('{"small": {"checked": false}}', "EXPECTED"),
        ('{"small": {"checked": 1}}', "EXPECTED"),
        ('{"small": {"value": {"$type": "Any"}}}', "EXPECTED"),
        ('{"small": {"value": [{"a": {"$tupel": []}}]}}', "EXPECTED"),
        ('{"small": {"raises": "Exception"}}', "EXPECTED"),
        ('{"small": {"raises": "BaseException"}}', "EXPECTED"),
        ('{"small": {"raises": ["KeyError", "Exception"]}}', "EXPECTED"),
        ('{"small": {"raises": ["ValueError"]}}', "VALUE"),
        ('{"small": {"raises": ["ValueError", "ValueError"]}}', "VALUE"),
        ('{"small": {"raises": ["ValueError", 1]}}', "VALUE"),
        ('{"small": {"raises": []}}', "VALUE"),
        ('{"small": {"raises": " "}}', "VALUE"),
    ],
)
def test_a_wrong_list_of_right_values_is_refused(tmp_path: Path, content: str, code: str) -> None:
    folder = task_dir(tmp_path, code_draft())
    (folder / "grader" / "expected.json").write_text(content, encoding="utf-8")
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_{code}:"):
        load_task(folder)


def test_each_kind_of_expectation_is_read(tmp_path: Path) -> None:
    draft = code_draft()
    value = {"a": [{"$tuple": [1, None]}, {"$datetime": "2026-01-02T00:00:00"}]}
    draft["expected"] = {
        "a": {"value": value},
        "b": {"raises": "ValueError"},
        "c": {"checked": True},
        "d": {"value": None},
        "e": {"raises": ["KeyError", "ValueError"]},
    }
    draft["check"] = "import re\n\n\ndef check(outputs):\n    return re.findall('b', 'a')\n"
    task = load_task(task_dir(tmp_path, draft))
    assert task.cases == {
        "a": Expected(value=value),
        "b": Expected(raises=("ValueError",)),
        "c": Expected(is_checked=True),
        "d": Expected(),
        "e": Expected(raises=("KeyError", "ValueError")),
    }
    assert task.check == draft["check"]


@pytest.mark.parametrize(
    ("check", "checked"),
    [
        (None, True),
        ("def check(outputs):\n    return []\n", False),
        ("def other(outputs):\n    return []\n", True),
        ("def check(outputs:\n", True),
    ],
)
def test_the_check_of_a_task_is_there_exactly_when_a_case_needs_it(
    tmp_path: Path, check: str | None, checked: bool
) -> None:
    draft = code_draft()
    draft["check"] = check
    if checked:
        draft["expected"]["small"] = {"checked": True}
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_CHECK:"):
        load_task(task_dir(tmp_path, draft))


@pytest.mark.parametrize("name", ["cases.py", "expected.json"])
def test_a_code_task_needs_its_cases_and_the_right_values(tmp_path: Path, name: str) -> None:
    folder = task_dir(tmp_path, code_draft())
    (folder / "grader" / name).unlink()
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_GRADER: grader/ lacks {name}"):
        load_task(folder)


@pytest.mark.parametrize("name", ["tests/test_hidden.py", "facts.toml", "cases.ts", "notes.md"])
def test_a_file_that_nothing_reads_is_refused(tmp_path: Path, name: str) -> None:
    folder = task_dir(tmp_path, code_draft())
    (folder / "grader" / name).parent.mkdir(exist_ok=True)
    (folder / "grader" / name).write_text("a = 1\n", encoding="utf-8")
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_GRADER: nothing reads grader/{name}"):
        load_task(folder)
    text = task_dir(tmp_path, question_draft())
    (text / "grader" / "expected.json").write_text("{}", encoding="utf-8")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_GRADER: nothing reads"):
        load_task(text)


@pytest.mark.parametrize("name", ["cases.py", "case_report.py"])
def test_the_project_has_no_file_with_a_name_of_the_judge(tmp_path: Path, name: str) -> None:
    draft = code_draft()
    draft["repo"][name] = "a = 1\n"
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_GRADER: repo/{name}"):
        load_task(task_dir(tmp_path, draft))


@pytest.mark.parametrize(
    "name",
    [
        "package.json",
        "web/package-lock.json",
        "Cargo.toml",
        "pyproject.toml",
        "requirements.txt",
        "requirements-dev.txt",
        "uv.lock",
        "setup.py",
    ],
)
def test_no_task_lets_a_list_of_dependencies_change(tmp_path: Path, name: str) -> None:
    draft = code_draft()
    draft["repo"][name] = "a = 1\n"
    assert load_task(task_dir(tmp_path / "there", draft))
    draft["writes"].append(name)
    with pytest.raises(TaskSpecError, match=r"ERR_TASK_SPEC_WRITES: .* could add a dependency"):
        load_task(task_dir(tmp_path / "may-change", draft))


# ---- the last line of an answer ----


def test_loads_a_question_task_with_its_answer(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    assert (task.kind, task.writes, task.cases, task.needs_answer) == ("question", (), {}, True)
    assert task.answer == {"status": ("done",), "file": ("config/service.toml",), "value": (5,)}


@pytest.mark.parametrize(
    ("content", "code"),
    [
        ("[]", "JSON"),
        ("{}", "JSON"),
        ('{"file": ["a"], "value": [5]}', "ANSWER"),
        ('{"status": "done", "file": ["a"]}', "ANSWER"),
        ('{"status": [], "file": ["a"]}', "ANSWER"),
        ('{"status": ["done"], "file": 5}', "ANSWER"),
        ('{"status": ["finished"], "file": ["a"]}', "ANSWER"),
        ('{"status": ["done", "finished"], "file": ["a"]}', "ANSWER"),
        ('{"status": ["done"], "key": ["a"]}', "ANSWER"),
    ],
)
def test_a_wrong_list_of_accepted_answers_is_refused(
    tmp_path: Path, content: str, code: str
) -> None:
    folder = task_dir(tmp_path, question_draft())
    (folder / "grader" / "answer.json").write_text(content, encoding="utf-8")
    with pytest.raises(TaskSpecError, match=f"ERR_TASK_SPEC_{code}:"):
        load_task(folder)


@pytest.mark.parametrize("word", ["status", "file", "value", "done", "question", "not_possible"])
def test_the_prompt_names_every_key_and_every_word_of_the_status(tmp_path: Path, word: str) -> None:
    draft = question_draft()
    draft["prompt"] = draft["prompt"].replace(f"`{word}`", word)
    with pytest.raises(TaskSpecError, match=f"prompt.md does not name `{word}`"):
        load_task(task_dir(tmp_path, draft))


def test_a_task_without_code_needs_the_accepted_answers(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    (folder / "grader" / "answer.json").unlink()
    with pytest.raises(TaskSpecError, match=r"ERR_TASK_SPEC_GRADER: grader/ lacks answer\.json"):
        load_task(folder)
