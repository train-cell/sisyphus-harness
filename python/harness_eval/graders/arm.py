"""What an arm may see of a task: repo/, prompt.md and task.toml without the grader command.

M0.4 copies exactly this projection. The grader folder, the answer files and the frozen list never
reach an arm, and the grader command is removed from task.toml.
"""

from __future__ import annotations

import re
import shutil
import tomllib
from pathlib import Path

ARM_ENTRIES = ("repo", "prompt.md", "task.toml")
GRADER_LINE = re.compile(r"^grader\s*=")


class ArmViewError(RuntimeError):
    """The arm's view could not be made. The message starts with ERR_ARM_."""


def arm_view(task_folder: Path, destination: Path) -> None:
    """Copy the arm's view of one task into destination, which must not exist yet."""
    if destination.exists():
        raise ArmViewError(f"ERR_ARM_EXISTS: {destination} already exists; nothing is overwritten")
    text = (task_folder / "task.toml").read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    kept = [line for line in lines if not GRADER_LINE.match(line)]
    if len(lines) - len(kept) != 1:
        raise ArmViewError("ERR_ARM_GRADER: task.toml must name its grader on exactly one line")
    arm_text = "".join(kept)
    try:
        data = tomllib.loads(arm_text)
    except tomllib.TOMLDecodeError as error:
        raise ArmViewError(f"ERR_ARM_TASK_TOML: {error}") from error
    if "grader" in data or "harness_eval.graders" in arm_text:
        raise ArmViewError("ERR_ARM_GRADER: the grader command is still in the arm's task.toml")
    destination.mkdir(parents=True)
    shutil.copytree(task_folder / "repo", destination / "repo", symlinks=True)
    shutil.copyfile(task_folder / "prompt.md", destination / "prompt.md")
    (destination / "task.toml").write_text(arm_text, encoding="utf-8")
