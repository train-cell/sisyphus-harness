"""Answers are applied exactly: a find text must occur once, and every changed file is listed."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders.model import Answer, Creation, Edit
from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import (
    apply_answer,
    changes_between,
    copy_start,
    tree_entries,
)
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
    from harness_eval.graders.workspace import tree_entries

    (tmp_path / "pkg" / "__pycache__").mkdir(parents=True)
    (tmp_path / "pkg" / "__pycache__" / "mod.cpython-312.pyc").write_bytes(b"x")
    (tmp_path / "pkg" / "mod.pyc").write_bytes(b"x")
    (tmp_path / "node_modules" / "left-pad").mkdir(parents=True)
    (tmp_path / "node_modules" / "left-pad" / "index.js").write_text("x", encoding="utf-8")
    (tmp_path / "pkg" / "mod.py").write_text("x = 1\n", encoding="utf-8")
    assert sorted(tree_entries(tmp_path)) == ["pkg/mod.py"]
