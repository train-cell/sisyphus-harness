"""What an arm may see of a task: the start state in repo/ and the text of prompt.md.

Nothing else: not the kind of the task, not the files that may change (the prompt says that in a
sentence), and never the grader, the answers or the frozen list.
"""

from __future__ import annotations

import shutil
from pathlib import Path

ARM_ENTRIES = ("prompt.md", "repo")


class ArmViewError(RuntimeError):
    """The arm's view could not be made. The message starts with ERR_ARM_."""


def arm_view(task_folder: Path, destination: Path) -> None:
    """Copy the arm's view of one task into destination, which must not exist yet."""
    if destination.exists() or destination.is_symlink():
        raise ArmViewError(f"ERR_ARM_EXISTS: {destination} already exists; nothing is overwritten")
    repo, prompt = task_folder / "repo", task_folder / "prompt.md"
    if repo.is_symlink() or prompt.is_symlink() or not (repo.is_dir() and prompt.is_file()):
        raise ArmViewError(f"ERR_ARM_TASK: {task_folder} has no plain repo/ and prompt.md")
    links = sorted(path.name for path in repo.rglob("*") if path.is_symlink())
    if links:
        raise ArmViewError(f"ERR_ARM_LINK: {', '.join(links)} could lead out of the task")
    destination.mkdir(parents=True)
    shutil.copytree(repo, destination / "repo")
    shutil.copyfile(prompt, destination / "prompt.md")
