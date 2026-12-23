"""A suite of tasks (plan §11.2, decision D13).

What a task is, is decided in one place: `harness_eval.graders.spec`. This module adds what a run
needs: the prompt text, every task of a suite in a fixed order, and one digest that names the exact
suite. An arm gets a copy of `repo/` and the prompt text, and nothing else of a task.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.workspace import check_start_state
from harness_eval.graders.frozen import LIST_NAME, FrozenError, suite_folder, verify_frozen
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.spec import TaskSpecError
from harness_eval.graders.spec import load_task as load_spec

TASKS_FOLDER = "tasks"
REPO_FOLDER = "repo"


@dataclass(frozen=True)
class Task:
    spec: TaskSpec

    @property
    def folder(self) -> Path:
        return self.spec.root

    @property
    def repo_dir(self) -> Path:
        return self.spec.root / REPO_FOLDER


@dataclass(frozen=True)
class Suite:
    root: Path
    tasks: tuple[Task, ...]
    digest: str


def load_task(folder: Path) -> Task:
    """One task, checked completely by the loader of the graders."""
    _refuse_links(folder)
    try:
        spec = load_spec(folder)
    except TaskSpecError as error:
        code, _, message = str(error).partition(": ")
        raise ArenaError(code, f"{folder.name}: {message}") from error
    except (OSError, UnicodeDecodeError) as error:
        raise ArenaError("ERR_TASK_INVALID", f"{folder.name}: a file is not text") from error
    if "\0" in spec.prompt:
        raise ArenaError("ERR_TASK_INVALID", f"{folder.name}: the prompt holds a zero byte")
    check_start_state(spec.root / REPO_FOLDER)
    return Task(spec)


def load_suite(root: Path) -> Suite:
    """Every task of a suite, sorted by id. A duplicate id is an error, never a silent choice."""
    root = root.resolve()
    tasks_dir = root / TASKS_FOLDER
    if not tasks_dir.is_dir():
        raise ArenaError("ERR_SUITE_EMPTY", f"there is no {TASKS_FOLDER} folder")
    _refuse_links(root)
    _check_frozen(root)
    folders = sorted(item for item in tasks_dir.iterdir() if item.is_dir())
    if not folders:
        raise ArenaError("ERR_SUITE_EMPTY", f"the {TASKS_FOLDER} folder holds no task")
    tasks = sorted((load_task(folder) for folder in folders), key=lambda task: task.spec.id)
    seen: set[str] = set()
    for task in tasks:
        if task.spec.id in seen:
            raise ArenaError("ERR_SUITE_DUPLICATE_ID", f"task id {task.spec.id} is used twice")
        seen.add(task.spec.id)
    return Suite(root, tuple(tasks), suite_digest(root))


def _check_frozen(root: Path) -> None:
    """The frozen suite is compared with its own list before anything runs on it."""
    if not (root / LIST_NAME).exists() and root.name != "frozen":
        return
    repository = root.parent.parent
    if suite_folder(repository) != root:
        raise ArenaError("ERR_SUITE_FROZEN", f"a suite with {LIST_NAME} belongs in evals/frozen")
    try:
        problems = verify_frozen(repository)
    except FrozenError as error:
        raise ArenaError("ERR_SUITE_FROZEN", str(error)) from error
    if problems:
        raise ArenaError(
            "ERR_SUITE_FROZEN", f"the frozen suite is not intact: {'; '.join(problems[:3])}"
        )


def suite_digest(root: Path) -> str:
    """SHA-256 over every file below `tasks/`: its path, its length and its bytes, sorted by path.

    Modification times and creation order do not count. A changed byte, a renamed file or an
    added file all change the digest, so a result can name the exact suite it was run on.
    """
    digest = hashlib.sha256()
    for path in sorted(_suite_files(root), key=lambda item: item.relative_to(root).as_posix()):
        name = path.relative_to(root).as_posix().encode("utf-8")
        content = path.read_bytes()
        digest.update(len(name).to_bytes(8, "big") + name)
        digest.update(len(content).to_bytes(8, "big") + content)
    return digest.hexdigest()


def _suite_files(root: Path) -> list[Path]:
    tasks_dir = root / TASKS_FOLDER
    _refuse_links(tasks_dir)
    return [path for path in tasks_dir.rglob("*") if path.is_file()]


def _refuse_links(folder: Path) -> None:
    """A link could point outside the suite, so nothing below a suite may be one."""
    for path in folder.rglob("*"):
        if path.is_symlink():
            raise ArenaError("ERR_SUITE_SYMLINK", f"{path.name} is a symbolic link")
