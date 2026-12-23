"""The task interface of the Arena (plan §11.2): what a task is and how a suite is loaded.

A suite is a folder with `tasks/<id>/`. Each task holds `task.toml`, its prompt file, `repo/` (the
start state that an arm gets) and `grader/` (files that the arm never sees). M0.5 writes tasks in
this same layout.
"""

from __future__ import annotations

import hashlib
import tomllib
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Annotated, Literal

import pydantic as pd
from harness_protocol.rpc_generated import Id

CodeLanguage = Literal["python", "typescript", "rust", "other"]
RequestLanguage = Literal["el", "en", "mixed"]
TaskKind = Literal["bug_fix", "feature", "refactor", "question", "test", "docs"]
TASKS_FOLDER = "tasks"
TASK_FILE = "task.toml"
REPO_FOLDER = "repo"
GRADER_FOLDER = "grader"


class ArenaError(Exception):
    """A refused input or step. The code is stable; the message names the problem, not a secret."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class TaskSpec(pd.BaseModel):
    """The contents of `task.toml`. Unknown keys are refused, so a typo cannot pass unnoticed."""

    model_config = pd.ConfigDict(extra="forbid", strict=True, frozen=True)

    id: Id
    family: Annotated[str, pd.StringConstraints(min_length=1, max_length=64)]
    code_language: CodeLanguage
    request_language: RequestLanguage
    kind: TaskKind
    prompt_file: Annotated[str, pd.StringConstraints(min_length=1, max_length=256)]
    time_limit_s: Annotated[int, pd.Field(ge=1, le=86400)]
    token_limit: Annotated[int, pd.Field(ge=1, le=100_000_000)]
    grader_command: Annotated[
        list[Annotated[str, pd.StringConstraints(min_length=1, max_length=4096)]],
        pd.Field(min_length=1, max_length=64),
    ]
    protected: bool

    @pd.field_validator("prompt_file")
    @classmethod
    def stays_inside_the_task(cls, value: str) -> str:
        path = PurePosixPath(value)
        if path.is_absolute() or "\\" in value or ".." in path.parts:
            raise ValueError("the prompt file must be a path inside the task folder")
        return value


@dataclass(frozen=True)
class Task:
    spec: TaskSpec
    folder: Path
    prompt_text: str

    @property
    def repo_dir(self) -> Path:
        return self.folder / REPO_FOLDER

    @property
    def grader_dir(self) -> Path:
        return self.folder / GRADER_FOLDER


@dataclass(frozen=True)
class Suite:
    root: Path
    tasks: tuple[Task, ...]
    digest: str


def load_task(folder: Path) -> Task:
    """One task, checked completely: the TOML, the prompt, the start state and the grader."""
    _refuse_symlinks(folder)
    toml_path = folder / TASK_FILE
    if not toml_path.is_file():
        raise ArenaError("ERR_TASK_MISSING_FILE", f"{folder.name}: {TASK_FILE} is missing")
    try:
        data = tomllib.loads(toml_path.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as error:
        raise ArenaError(
            "ERR_TASK_INVALID", f"{folder.name}: {TASK_FILE} does not parse"
        ) from error
    try:
        spec = TaskSpec.model_validate(data)
    except pd.ValidationError as error:
        first = error.errors()[0]
        where = ".".join(str(part) for part in first["loc"]) or "task"
        raise ArenaError("ERR_TASK_INVALID", f"{folder.name}: {where}: {first['msg']}") from None
    prompt_path = folder / spec.prompt_file
    for needed in (prompt_path, folder / REPO_FOLDER, folder / GRADER_FOLDER):
        if not needed.exists():
            raise ArenaError("ERR_TASK_MISSING_FILE", f"{folder.name}: {needed.name} is missing")
    if not prompt_path.is_file() or not (folder / REPO_FOLDER).is_dir():
        raise ArenaError("ERR_TASK_INVALID", f"{folder.name}: prompt or repo has the wrong kind")
    if not (folder / GRADER_FOLDER).is_dir():
        raise ArenaError("ERR_TASK_INVALID", f"{folder.name}: grader must be a folder")
    try:
        prompt_text = prompt_path.read_text(encoding="utf-8")
    except UnicodeDecodeError as error:
        raise ArenaError("ERR_TASK_INVALID", f"{folder.name}: prompt is not UTF-8") from error
    return Task(spec, folder, prompt_text)


def load_suite(root: Path) -> Suite:
    """Every task of a suite, sorted by id. A duplicate id is an error, never a silent choice."""
    tasks_dir = root / TASKS_FOLDER
    if not tasks_dir.is_dir():
        raise ArenaError("ERR_SUITE_EMPTY", f"there is no {TASKS_FOLDER} folder")
    _refuse_symlinks(root)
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
    _refuse_symlinks(tasks_dir)
    return [path for path in tasks_dir.rglob("*") if path.is_file()]


def _refuse_symlinks(folder: Path) -> None:
    """A link could point outside the suite, so nothing below a suite may be one."""
    for path in folder.rglob("*"):
        if path.is_symlink():
            raise ArenaError("ERR_SUITE_SYMLINK", f"{path.name} is a symbolic link")
