"""The arm's view of a task: repo/ and prompt.md, and nothing else."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders.arm import ARM_ENTRIES, ArmViewError, arm_view
from harness_eval.graders.spec import discover_tasks
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir

REPO = Path(__file__).resolve().parents[4]


def _files(folder: Path) -> dict[str, bytes]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in folder.rglob("*")
        if path.is_file()
    }


def test_an_arm_sees_only_the_start_state_and_the_prompt(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    view = tmp_path / "arm"
    arm_view(folder, view)
    assert sorted(entry.name for entry in view.iterdir()) == sorted(ARM_ENTRIES)
    assert _files(view / "repo") == _files(folder / "repo")
    assert (view / "prompt.md").read_bytes() == (folder / "prompt.md").read_bytes()


def test_answers_facts_and_hidden_tests_never_reach_the_arm(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    view = tmp_path / "arm"
    arm_view(folder, view)
    names = {path.name for path in view.rglob("*")}
    assert not names & {"answers.toml", "facts.toml", "grader", "task.toml"}


def test_an_existing_destination_is_refused_and_left_alone(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    view = tmp_path / "arm"
    view.mkdir()
    (view / "keep.txt").write_text("kept\n", encoding="utf-8")
    with pytest.raises(ArmViewError, match="ERR_ARM_EXISTS"):
        arm_view(folder, view)
    assert (view / "keep.txt").read_text(encoding="utf-8") == "kept\n"


def test_a_link_in_the_start_state_never_reaches_an_arm(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    (folder / "repo" / "near").symlink_to(folder / "answers.toml")
    with pytest.raises(ArmViewError, match="ERR_ARM_LINK"):
        arm_view(folder, tmp_path / "arm")
    assert not (tmp_path / "arm").exists()


def test_a_folder_that_is_no_task_is_refused(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    for name in ("repo", "prompt.md"):
        kept = tmp_path / f"kept-{name}"
        (folder / name).rename(kept)
        with pytest.raises(ArmViewError, match="ERR_ARM_TASK"):
            arm_view(folder, tmp_path / "arm")
        (folder / name).symlink_to(kept)
        with pytest.raises(ArmViewError, match="ERR_ARM_TASK"):
            arm_view(folder, tmp_path / "arm")
        (folder / name).unlink()
        kept.rename(folder / name)
    assert not (tmp_path / "arm").exists()


def test_the_view_can_stand_in_a_new_folder_but_not_behind_a_link(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    arm_view(folder, tmp_path / "new" / "arm")
    (tmp_path / "link").symlink_to(tmp_path / "nowhere")
    with pytest.raises(ArmViewError, match="ERR_ARM_EXISTS"):
        arm_view(folder, tmp_path / "link")
    assert not (tmp_path / "nowhere").exists()


def test_every_task_of_the_suite_gives_a_view_that_names_no_check(tmp_path: Path) -> None:
    folders = discover_tasks(REPO, ("dev", "frozen"))
    for folder in folders:
        view = tmp_path / folder.name
        arm_view(folder, view)
        texts = b"".join(_files(view).values())
        assert b"harness_eval.graders" not in texts
        assert {entry.name for entry in view.iterdir()} == set(ARM_ENTRIES)
