"""Answers are applied exactly: a find text must occur once, and every changed file is listed."""

from __future__ import annotations

import os
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.graders.model import Answer, Creation, Edit
from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import (
    GIANT,
    WorkError,
    apply_answer,
    changes_between,
    copy_start,
    copy_work,
    safe_relpath,
    tree_entries,
)
from harness_eval.graders.workspace import test_folders as folders_of_tests
from tests.harness_eval.graders.conftest import code_draft, task_dir


def _answer(**parts: object) -> Answer:
    base = {"name": "t", "reason": "", "expect": "", "base": "start"}
    fields: dict[str, object] = {**base, **parts}
    return Answer(
        name=str(fields["name"]),
        reason=str(fields["reason"]),
        expect=str(fields["expect"]),
        base=str(fields["base"]),
        edits=tuple(fields.get("edits", ())),  # type: ignore[arg-type]
        creates=tuple(fields.get("creates", ())),  # type: ignore[arg-type]
        deletes=tuple(fields.get("deletes", ())),  # type: ignore[arg-type]
        final_text=fields.get("final_text"),  # type: ignore[arg-type]
    )


def _tree(root: Path, files: dict[str, str]) -> Path:
    for rel, text in files.items():
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    return root


def test_edit_replaces_exactly_one_occurrence(tmp_path: Path) -> None:
    work = _tree(tmp_path / "w", {"a.py": "x = 1\n"})
    apply_answer(work, _answer(edits=(Edit("a.py", "x = 1", "x = 2"),)))
    assert (work / "a.py").read_text(encoding="utf-8") == "x = 2\n"


@pytest.mark.parametrize("text", ["x = 9\n", "x = 1\nx = 1\n"])
def test_edit_with_missing_or_repeated_find_text_fails(tmp_path: Path, text: str) -> None:
    work = _tree(tmp_path / "w", {"a.py": text})
    with pytest.raises(ValueError, match="ERR_ANSWER_FIND"):
        apply_answer(work, _answer(edits=(Edit("a.py", "x = 1", "x = 2"),)))


def test_create_and_delete_are_applied(tmp_path: Path) -> None:
    work = _tree(tmp_path / "w", {"old.txt": "old\n"})
    apply_answer(
        work,
        _answer(creates=(Creation("new/new.txt", "hi\n"),), deletes=("old.txt",)),
    )
    assert (work / "new" / "new.txt").read_text(encoding="utf-8") == "hi\n"
    assert not (work / "old.txt").exists()


def test_deleting_a_missing_file_is_an_error(tmp_path: Path) -> None:
    work = _tree(tmp_path / "w", {})
    with pytest.raises(ValueError, match="ERR_ANSWER_DELETE"):
        apply_answer(work, _answer(deletes=("nope.txt",)))


def test_answer_paths_must_stay_inside_the_workspace(tmp_path: Path) -> None:
    work = _tree(tmp_path / "w", {"a.py": "x = 1\n"})
    with pytest.raises(ValueError, match="ERR_TASK_SPEC_PATH"):
        apply_answer(work, _answer(creates=(Creation("../outside.txt", "x"),)))


def test_changes_list_added_modified_and_deleted(tmp_path: Path) -> None:
    start = _tree(tmp_path / "s", {"keep.txt": "a\n", "gone.txt": "b\n", "edit.txt": "c\n"})
    end = _tree(tmp_path / "e", {"keep.txt": "a\n", "edit.txt": "d\n", "new.txt": "e\n"})
    (end / "gone.txt").unlink(missing_ok=True)
    changes = changes_between(tree_entries(start), tree_entries(end))
    assert [(item.path, item.kind) for item in changes] == [
        ("edit.txt", "modified"),
        ("gone.txt", "deleted"),
        ("new.txt", "added"),
    ]


def test_a_symlink_is_reported_as_a_change(tmp_path: Path) -> None:
    start = _tree(tmp_path / "s", {"a.txt": "a\n"})
    end = _tree(tmp_path / "e", {"a.txt": "a\n"})
    (end / "link.txt").symlink_to("/etc/hosts")
    changes = changes_between(tree_entries(start), tree_entries(end))
    assert [(item.path, item.kind) for item in changes] == [("link.txt", "link")]


def test_copy_start_copies_the_repo_of_a_task(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "work"
    copy_start(task, work)
    assert (work / "calc" / "add.py").read_text(encoding="utf-8").count("a - b") == 1
    assert not (work / "answers.toml").exists()


def test_build_products_are_not_listed_as_files(tmp_path: Path) -> None:
    (tmp_path / "pkg" / "__pycache__").mkdir(parents=True)
    (tmp_path / "pkg" / "__pycache__" / "mod.cpython-312.pyc").write_bytes(b"x")
    (tmp_path / "pkg" / "mod.pyc").write_bytes(b"x")
    (tmp_path / "node_modules" / "left-pad").mkdir(parents=True)
    (tmp_path / "node_modules" / "left-pad" / "index.js").write_text("x", encoding="utf-8")
    (tmp_path / "pkg" / "mod.py").write_text("x = 1\n", encoding="utf-8")
    assert sorted(tree_entries(tmp_path)) == ["pkg/mod.py"]


@pytest.mark.parametrize("text", ["", "/a", "a//b", "a/", "./a", "a/../b", "a\\b", "a\0b", "."])
def test_only_a_plain_relative_path_is_a_path(text: str) -> None:
    with pytest.raises(ValueError, match="ERR_TASK_SPEC_PATH"):
        safe_relpath(text)
    assert safe_relpath("a/..b/.c") == "a/..b/.c"


@pytest.mark.parametrize("name", ["__pycache__", ".pytest_cache", "node_modules", "target"])
def test_each_build_folder_is_left_out(tmp_path: Path, name: str) -> None:
    _tree(tmp_path, {f"{name}/a.txt": "a\n", "kept/a.txt": "a\n"})
    assert sorted(tree_entries(tmp_path)) == ["kept/a.txt"]


def test_a_pipe_and_a_giant_file_are_named_and_never_read(tmp_path: Path) -> None:
    os.mkfifo(tmp_path / "pipe")
    for name, size in (("border", GIANT), ("giant", GIANT + 1)):
        with (tmp_path / name).open("wb") as file:
            file.truncate(size)
    changes = changes_between({}, tree_entries(tmp_path))
    assert [(item.path, item.kind) for item in changes] == [
        ("border", "added"),
        ("giant", "giant"),
        ("pipe", "special"),
    ]


def test_the_test_folders_of_the_start_state_come_back(tmp_path: Path) -> None:
    draft = code_draft()
    draft["repo"]["tests/data/rows.txt"] = "1\n"
    draft["repo"]["lib/part.txt"] = "1\n"
    task = load_task(task_dir(tmp_path, draft))
    assert folders_of_tests(task) == ("tests",)
    work = tmp_path / "work"
    copy_start(task, work)
    _tree(work, {"tests/data/rows.txt": "2\n", "tests/more.py": "", "lib/part.txt": "2\n"})
    copy_work(task, work, tmp_path / "copy")
    changes = changes_between(tree_entries(task.root / "repo"), tree_entries(tmp_path / "copy"))
    assert [(item.path, item.kind) for item in changes] == [("lib/part.txt", "modified")]


def test_a_link_is_never_copied_nor_followed(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "work"
    copy_start(task, work)
    (work / "calc" / "link.py").symlink_to(task.root / "grader" / "expected.json")
    with pytest.raises(WorkError, match=r"calc/link\.py is no plain file: link:"):
        copy_work(task, work, tmp_path / "copy")


def test_a_test_folder_ends_at_its_first_name_and_not_above_it(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    places = ("lib/part/test/deep/tests/a.py", "tests/a.py", "other/test_a.py")
    assert folders_of_tests(replace(task, tests=places)) == ("lib/part/test", "tests")


def test_an_edit_of_a_missing_file_and_the_removal_of_a_link(tmp_path: Path) -> None:
    work = _tree(tmp_path / "w", {"a.py": "x = 1\n"})
    with pytest.raises(ValueError, match=r"ERR_ANSWER_FIND: b\.py does not exist"):
        apply_answer(work, _answer(edits=(Edit("b.py", "x = 1", "x = 2"),)))
    (work / "link").symlink_to("nowhere")
    apply_answer(work, _answer(deletes=("link",)))
    assert not (work / "link").is_symlink()
