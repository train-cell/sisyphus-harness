"""The suite of a run (plan §11.2, decision D13): the loader of the graders is the only one, the
digest names the exact suite, and a start state brings no repository of its own."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.task import load_suite, load_task
from harness_eval.graders.frozen import freeze
from harness_eval.graders.model import TaskSpec
from tests.harness_eval.arena.arena_kit import make_suite


def refusal(root: Path) -> ArenaError:
    with pytest.raises(ArenaError) as refused:
        load_suite(root)
    return refused.value


def test_a_task_is_exactly_what_the_loader_of_the_graders_says(tmp_path: Path) -> None:
    suite = load_suite(make_suite(tmp_path, "sum-two", "sum-one"))

    assert [task.spec.id for task in suite.tasks] == ["sum-one", "sum-two"]
    assert all(isinstance(task.spec, TaskSpec) for task in suite.tasks)
    assert suite.tasks[0].spec.prompt.startswith("Η συνάρτηση `total` πρέπει να αθροίζει.")
    assert suite.tasks[0].spec.time_limit_s == 600


@pytest.mark.parametrize(
    ("file", "find", "replace", "code"),
    [
        ("task.toml", 'kind = "bug_fix"', 'kind = "magic"', "ERR_TASK_SPEC_VALUE"),
        ("task.toml", "time_limit_s = 600", "time_limit_s = 5", "ERR_TASK_SPEC_VALUE"),
        ("task.toml", 'id = "sum-one"', 'id = "sum-ten"', "ERR_TASK_SPEC_ID"),
        ("prompt.md", "calc", "cal\0c", "ERR_TASK_INVALID"),
    ],
)
def test_a_wrong_task_is_refused_with_the_code_of_the_loader(
    tmp_path: Path, file: str, find: str, replace: str, code: str
) -> None:
    path = make_suite(tmp_path) / "tasks" / "sum-one" / file
    text = path.read_text(encoding="utf-8")
    assert find in text
    path.write_text(text.replace(find, replace), encoding="utf-8")

    error = refusal(tmp_path)

    assert error.code == code
    assert "sum-one" in error.message


def test_two_tasks_of_one_run_never_have_the_same_id(tmp_path: Path) -> None:
    # The id is the name of the folder, and all tasks of a suite lie beside each other.
    tasks = make_suite(tmp_path) / "tasks"
    shutil.copytree(tasks / "sum-one", tasks / "sum-two")
    assert refusal(tmp_path).code == "ERR_TASK_SPEC_ID"

    # A suite is one split: folders of splits below `tasks` are no tasks.
    shutil.rmtree(tasks / "sum-two")
    for split in ("dev", "frozen"):
        shutil.copytree(tasks / "sum-one", tasks / split / "sum-one")
    shutil.rmtree(tasks / "sum-one")
    assert refusal(tmp_path).code.startswith("ERR_TASK_SPEC")


def test_a_prompt_that_is_not_utf8_is_refused(tmp_path: Path) -> None:
    prompt = make_suite(tmp_path) / "tasks" / "sum-one" / "prompt.md"
    prompt.write_bytes("Διόρθωσε".encode("cp1253"))

    assert refusal(tmp_path).code.startswith("ERR_TASK")


def test_an_empty_suite_is_an_error(tmp_path: Path) -> None:
    assert refusal(tmp_path).code == "ERR_SUITE_EMPTY"
    (tmp_path / "tasks").mkdir()
    assert refusal(tmp_path).code == "ERR_SUITE_EMPTY"


def test_a_link_inside_the_suite_is_refused(tmp_path: Path) -> None:
    make_suite(tmp_path)
    (tmp_path / "tasks" / "sum-one" / "repo" / "secret").symlink_to(tmp_path.parent)

    assert refusal(tmp_path).code == "ERR_SUITE_SYMLINK"
    with pytest.raises(ArenaError, match="ERR_SUITE_SYMLINK"):
        load_task(tmp_path / "tasks" / "sum-one")


@pytest.mark.parametrize(
    "place",
    [".git/HEAD", ".git/hooks/pre-commit", "deep/down/.git/config", ".GIT/config", "lib/.git"],
)
def test_a_start_state_with_a_repository_is_refused(tmp_path: Path, place: str) -> None:
    repo = make_suite(tmp_path) / "tasks" / "sum-one" / "repo"
    (repo / place).parent.mkdir(parents=True, exist_ok=True)
    # `lib/.git` as a file is what a submodule has.
    (repo / place).write_text("gitdir: ../elsewhere\n", encoding="utf-8")

    error = refusal(tmp_path)

    assert error.code == "ERR_START_STATE_GIT"
    assert "hooks" in error.message


@pytest.mark.parametrize("place", ["__pycache__/a.pyc", "node_modules/a.js", "calc/total.pyc"])
def test_a_start_state_with_build_products_is_refused(tmp_path: Path, place: str) -> None:
    # The grader does not see them, so an arm would start from something that nobody checks.
    repo = make_suite(tmp_path) / "tasks" / "sum-one" / "repo"
    (repo / place).parent.mkdir(parents=True, exist_ok=True)
    (repo / place).write_text("x", encoding="utf-8")

    assert refusal(tmp_path).code == "ERR_START_STATE_BUILD"


def test_the_digest_changes_with_every_byte_name_and_file(tmp_path: Path) -> None:
    root = make_suite(tmp_path)
    task = root / "tasks" / "sum-one"
    seen = {load_suite(root).digest}

    prompt = task / "prompt.md"
    prompt.write_text(prompt.read_text(encoding="utf-8") + " ", encoding="utf-8")
    seen.add(load_suite(root).digest)
    hidden = task / "grader" / "tests" / "test_hidden_total.py"
    hidden.write_text(hidden.read_text(encoding="utf-8") + "#", encoding="utf-8")
    seen.add(load_suite(root).digest)
    hidden.rename(hidden.with_name("test_other_total.py"))
    seen.add(load_suite(root).digest)
    (task / "repo" / "notes.txt").write_text("", encoding="utf-8")
    seen.add(load_suite(root).digest)

    assert len(seen) == 5


def test_the_digest_does_not_depend_on_times_or_the_order_of_creation(tmp_path: Path) -> None:
    first = make_suite(tmp_path / "a", "sum-one", "sum-two")
    second = make_suite(tmp_path / "b", "sum-two", "sum-one")
    for path in second.rglob("*"):
        os.utime(path, (1, 1))

    assert load_suite(first).digest == load_suite(second).digest


def frozen_suite(repository: Path) -> Path:
    root = make_suite(repository / "evals" / "frozen")
    freeze(repository, confirm=True)
    return root


def test_the_frozen_suite_runs_only_when_it_fits_its_own_list(tmp_path: Path) -> None:
    root = frozen_suite(tmp_path)
    assert load_suite(root).tasks[0].spec.split == "frozen"

    prompt = root / "tasks" / "sum-one" / "prompt.md"
    prompt.write_text(prompt.read_text(encoding="utf-8") + "\n", encoding="utf-8")

    error = refusal(root)
    assert error.code == "ERR_SUITE_FROZEN"
    assert "prompt.md" in error.message


def test_the_frozen_suite_without_its_list_is_refused(tmp_path: Path) -> None:
    root = frozen_suite(tmp_path)
    (root / "FROZEN.sha256").unlink()

    assert refusal(root).code == "ERR_SUITE_FROZEN"


def test_a_copy_of_the_frozen_suite_somewhere_else_is_refused(tmp_path: Path) -> None:
    # Its list would be compared with nothing.
    root = frozen_suite(tmp_path / "repository")
    shutil.copytree(root, tmp_path / "copy" / "of" / "it")

    assert refusal(tmp_path / "copy" / "of" / "it").code == "ERR_SUITE_FROZEN"
