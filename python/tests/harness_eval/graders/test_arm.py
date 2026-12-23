"""The arm's view of a task: repo/, prompt.md and task.toml without the grader command."""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest
from harness_eval.graders.arm import ARM_ENTRIES, ArmViewError, arm_view
from harness_eval.graders.spec import discover_tasks
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir

REPO = Path(__file__).resolve().parents[4]


def test_an_arm_sees_only_repo_prompt_and_the_task_without_its_grader(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    view = tmp_path / "arm"
    arm_view(folder, view)
    assert sorted(entry.name for entry in view.iterdir()) == sorted(ARM_ENTRIES)
    arm_task = (view / "task.toml").read_text(encoding="utf-8")
    assert "harness_eval.graders" not in arm_task
    data = tomllib.loads(arm_task)
    assert "grader" not in data
    assert data["id"] == "py-add-sum"
    assert (view / "prompt.md").read_bytes() == (folder / "prompt.md").read_bytes()
    for source in (folder / "repo").rglob("*"):
        if source.is_file():
            copied = view / "repo" / source.relative_to(folder / "repo")
            assert copied.read_bytes() == source.read_bytes()


def test_answers_facts_and_hidden_tests_never_reach_the_arm(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    view = tmp_path / "arm"
    arm_view(folder, view)
    names = {path.name for path in view.rglob("*")}
    assert not names & {"answers.toml", "facts.toml", "grader"}


def test_an_existing_destination_is_refused_and_left_alone(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    view = tmp_path / "arm"
    view.mkdir()
    (view / "keep.txt").write_text("kept\n", encoding="utf-8")
    with pytest.raises(ArmViewError, match="ERR_ARM_EXISTS"):
        arm_view(folder, view)
    assert (view / "keep.txt").read_text(encoding="utf-8") == "kept\n"


def test_a_task_that_does_not_name_its_grader_on_one_line_is_refused(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    text = (folder / "task.toml").read_text(encoding="utf-8")
    grader_lines = [line for line in text.splitlines() if line.startswith("grader =")]
    assert len(grader_lines) == 1
    (folder / "task.toml").write_text(text.replace(grader_lines[0] + "\n", ""), encoding="utf-8")
    view = tmp_path / "arm"
    with pytest.raises(ArmViewError, match="ERR_ARM_GRADER"):
        arm_view(folder, view)
    assert not view.exists()


def test_every_task_in_the_suite_gives_an_arm_a_view_without_answers(tmp_path: Path) -> None:
    folders = discover_tasks(REPO, ["dev", "frozen"])
    assert len(folders) == 36
    for folder in folders:
        view = tmp_path / folder.name
        arm_view(folder, view)
        assert "grader" not in tomllib.loads((view / "task.toml").read_text(encoding="utf-8"))
        assert not {path.name for path in view.rglob("*")} & {
            "answers.toml",
            "facts.toml",
            "grader",
        }
