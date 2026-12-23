"""Task interface (plan §11.2, card M0.4): task.toml, prompt, repo/, grader/ and the suite digest.

M0.5 writes tasks with the same layout, so this file is the contract for both.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.task import ArenaError, load_suite, load_task, suite_digest

GREEK_PROMPT = (
    "Η συνάρτηση `total` επιστρέφει λάθος άθροισμα όταν η λίστα είναι κενή. Διόρθωσέ την.\n"
)
MIXED_PROMPT = "Fix the `total()` όταν η λίστα είναι κενή — please keep the signature.\n"
ENGLISH_PROMPT = "Fix `total()` so that an empty list returns zero.\n"


def _value(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    return json.dumps(value, ensure_ascii=False)


def task_toml(task_id: str, **overrides: object) -> str:
    fields: dict[str, object] = {
        "id": task_id,
        "family": "python-bugfix",
        "code_language": "python",
        "request_language": "el",
        "kind": "bug_fix",
        "prompt_file": "prompt.md",
        "time_limit_s": 300,
        "token_limit": 200000,
        "grader_command": ["python3", "{grader}/grade.py"],
        "protected": False,
    }
    fields.update(overrides)
    return "".join(f"{key} = {_value(value)}\n" for key, value in fields.items())


def make_task(
    suite: Path,
    task_id: str,
    prompt: str = GREEK_PROMPT,
    repo_file: str = "total.py",
    grader_text: str = "print('graded')\n",
    **overrides: object,
) -> Path:
    folder = suite / "tasks" / task_id
    (folder / "repo").mkdir(parents=True)
    (folder / "grader").mkdir()
    (folder / "task.toml").write_text(task_toml(task_id, **overrides), encoding="utf-8")
    (folder / "prompt.md").write_text(prompt, encoding="utf-8")
    (folder / "repo" / repo_file).write_text("def total(xs):\n    return 0\n", encoding="utf-8")
    (folder / "grader" / "grade.py").write_text(grader_text, encoding="utf-8")
    return folder


def test_loads_a_greek_task(tmp_path: Path) -> None:
    folder = make_task(tmp_path, "task-el-1")

    task = load_task(folder)

    assert task.spec.id == "task-el-1"
    assert task.spec.request_language == "el"
    assert task.spec.kind == "bug_fix"
    assert task.spec.protected is False
    assert task.prompt_text == GREEK_PROMPT
    assert task.repo_dir == folder / "repo"
    assert task.grader_dir == folder / "grader"


@pytest.mark.parametrize(
    ("language", "prompt"),
    [("el", GREEK_PROMPT), ("en", ENGLISH_PROMPT), ("mixed", MIXED_PROMPT)],
)
def test_accepts_each_request_language_and_reads_the_text_as_utf8(
    tmp_path: Path, language: str, prompt: str
) -> None:
    folder = make_task(tmp_path, "task-x", prompt=prompt, request_language=language)

    task = load_task(folder)

    assert task.spec.request_language == language
    assert task.prompt_text == prompt


@pytest.mark.parametrize(
    ("override", "code"),
    [
        ({"request_language": "fr"}, "ERR_TASK_INVALID"),
        ({"kind": "poem"}, "ERR_TASK_INVALID"),
        ({"code_language": "cobol"}, "ERR_TASK_INVALID"),
        ({"time_limit_s": 0}, "ERR_TASK_INVALID"),
        ({"token_limit": 0}, "ERR_TASK_INVALID"),
        ({"grader_command": []}, "ERR_TASK_INVALID"),
        ({"grader_command": [""]}, "ERR_TASK_INVALID"),
        ({"prompt_file": "../prompt.md"}, "ERR_TASK_INVALID"),
        ({"prompt_file": "/etc/prompt.md"}, "ERR_TASK_INVALID"),
        ({"protected": "yes"}, "ERR_TASK_INVALID"),
        ({"unexpected": 1}, "ERR_TASK_INVALID"),
        ({"id": "Not A Valid Id"}, "ERR_TASK_INVALID"),
    ],
)
def test_refuses_wrong_input(tmp_path: Path, override: dict[str, Any], code: str) -> None:
    folder = make_task(tmp_path, "task-bad", **override)

    with pytest.raises(ArenaError) as refused:
        load_task(folder)

    assert refused.value.code == code


def test_refuses_toml_that_does_not_parse(tmp_path: Path) -> None:
    folder = make_task(tmp_path, "task-broken")
    (folder / "task.toml").write_text("id = \n", encoding="utf-8")

    with pytest.raises(ArenaError) as refused:
        load_task(folder)

    assert refused.value.code == "ERR_TASK_INVALID"


@pytest.mark.parametrize("missing", ["prompt.md", "repo", "grader"])
def test_refuses_a_task_with_a_missing_part(tmp_path: Path, missing: str) -> None:
    folder = make_task(tmp_path, "task-gap")
    target = folder / missing
    if target.is_dir():
        for child in target.iterdir():
            child.unlink()
        target.rmdir()
    else:
        target.unlink()

    with pytest.raises(ArenaError) as refused:
        load_task(folder)

    assert refused.value.code == "ERR_TASK_MISSING_FILE"


def test_suite_lists_tasks_sorted_with_a_digest(tmp_path: Path) -> None:
    make_task(tmp_path, "task-b")
    make_task(tmp_path, "task-a")

    suite = load_suite(tmp_path)

    assert [task.spec.id for task in suite.tasks] == ["task-a", "task-b"]
    assert len(suite.digest) == 64
    assert suite.digest == suite_digest(tmp_path)


def test_duplicate_ids_are_an_error(tmp_path: Path) -> None:
    make_task(tmp_path, "one", id="same-id")
    make_task(tmp_path, "two", id="same-id")

    with pytest.raises(ArenaError) as refused:
        load_suite(tmp_path)

    assert refused.value.code == "ERR_SUITE_DUPLICATE_ID"


def test_an_empty_suite_is_an_error(tmp_path: Path) -> None:
    (tmp_path / "tasks").mkdir()

    with pytest.raises(ArenaError) as refused:
        load_suite(tmp_path)

    assert refused.value.code == "ERR_SUITE_EMPTY"


def test_a_symlink_inside_the_suite_is_refused(tmp_path: Path) -> None:
    make_task(tmp_path, "task-link")
    outside = tmp_path.parent / "outside-secret.txt"
    outside.write_text("not part of the suite\n", encoding="utf-8")
    (tmp_path / "tasks" / "task-link" / "repo" / "leak.txt").symlink_to(outside)

    with pytest.raises(ArenaError) as refused:
        load_suite(tmp_path)

    assert refused.value.code == "ERR_SUITE_SYMLINK"


def test_digest_is_the_same_for_the_same_content(tmp_path: Path) -> None:
    first, second = tmp_path / "first", tmp_path / "second"
    make_task(first, "task-a")
    make_task(second, "task-a")

    assert suite_digest(first) == suite_digest(second)


def test_digest_changes_with_one_byte_of_the_prompt(tmp_path: Path) -> None:
    folder = make_task(tmp_path, "task-a")
    before = suite_digest(tmp_path)

    (folder / "prompt.md").write_text(
        GREEK_PROMPT.replace("Διόρθωσέ", "Διόρθωσε"), encoding="utf-8"
    )

    assert suite_digest(tmp_path) != before


def test_digest_covers_the_grader_files(tmp_path: Path) -> None:
    folder = make_task(tmp_path, "task-a")
    before = suite_digest(tmp_path)

    (folder / "grader" / "grade.py").write_text("print('changed')\n", encoding="utf-8")

    assert suite_digest(tmp_path) != before


def test_digest_depends_on_the_path_not_only_the_content(tmp_path: Path) -> None:
    first, second = tmp_path / "first", tmp_path / "second"
    make_task(first, "task-a", repo_file="συνάρτηση.py")
    make_task(second, "task-a", repo_file="total.py")

    assert suite_digest(first) != suite_digest(second)


def test_digest_ignores_modification_times(tmp_path: Path) -> None:
    folder = make_task(tmp_path, "task-a")
    before = suite_digest(tmp_path)

    for path in folder.rglob("*"):
        if path.is_file():
            os.utime(path, (1_000_000_000, 1_000_000_000))

    assert suite_digest(tmp_path) == before


def test_digest_does_not_depend_on_creation_order(tmp_path: Path) -> None:
    first, second = tmp_path / "first", tmp_path / "second"
    make_task(first, "task-a")
    make_task(first, "task-b")
    make_task(second, "task-b")
    make_task(second, "task-a")

    assert suite_digest(first) == suite_digest(second)
