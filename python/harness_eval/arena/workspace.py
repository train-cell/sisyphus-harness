"""The work folder of an arm: how it is made, and how it is copied when the arm has ended.

Every arm starts from the same bytes, the same file times and one commit with a fixed author and
date. The start state may hold no repository of its own: its history could show the answer, and
its hooks would run when the arm commits.
"""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
from collections.abc import Iterator, Mapping
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import AttemptFolders

GIT_FOLDER = ".git"
# Products of a build. They are no changes of the arm and never reach a test (decision D13).
BUILD_PRODUCTS = frozenset({"__pycache__", ".pytest_cache", "node_modules", "target"})
COMPILED = ".pyc"
# 2026-01-01T00:00:00Z for every file, so that no time tells which file was edited last.
FIXED_TIME = 1_767_225_600
MAX_COPY_BYTES = 256 << 20
MAX_COPY_FILES = 50_000
GIT_TIMEOUT_S = 120


def is_build_product(name: str) -> bool:
    return name in BUILD_PRODUCTS or name.endswith(COMPILED)


def check_start_state(repo: Path) -> None:
    """Refuse a start state that brings a repository, at any depth and in any case, as a folder or
    as a file that points to one, or that holds something the grader would not see."""
    if not repo.is_dir():
        raise ArenaError("ERR_TASK_MISSING_FILE", "the start state folder is missing")
    for path in sorted(repo.rglob("*")):
        if path.name.casefold() == GIT_FOLDER:
            raise ArenaError(
                "ERR_START_STATE_GIT",
                f"the start state holds {path.relative_to(repo).as_posix()}; its history and its "
                "hooks must not reach an arm",
            )
        if is_build_product(path.name):
            raise ArenaError(
                "ERR_START_STATE_BUILD",
                f"the start state holds the build product {path.relative_to(repo).as_posix()}",
            )


def _git(folders: AttemptFolders, env: Mapping[str, str], *args: str) -> str:
    try:
        done = subprocess.run(
            ["git", "-C", str(folders.work), "-c", f"core.hooksPath={os.devnull}", *args],
            env=dict(env),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=GIT_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ArenaError("ERR_WORKSPACE_GIT", "git could not run in the attempt folder") from error
    if done.returncode != 0:
        raise ArenaError("ERR_WORKSPACE_GIT", f"git {args[0]} failed in the attempt folder")
    return done.stdout


def _set_times(root: Path) -> None:
    for folder, names, files in os.walk(root):
        for name in (*names, *files):
            path = Path(folder) / name
            os.utime(path, (FIXED_TIME, FIXED_TIME), follow_symlinks=False)
    os.utime(root, (FIXED_TIME, FIXED_TIME))


def prepare_workspace(repo: Path, folders: AttemptFolders, env: Mapping[str, str]) -> str:
    """Copy the start state into the attempt and make it one git commit. Returns its id, which is
    the same for every arm that got the same start."""
    check_start_state(repo)
    # Links stay links: they are never followed into a place outside the attempt.
    shutil.copytree(repo, folders.work, symlinks=True, dirs_exist_ok=True)
    _set_times(folders.work)
    # No template, so no hook of this computer. Ignored files are part of the start state too.
    _git(folders, env, "init", "-q", "--template=", "-b", "main")
    _git(folders, env, "add", "-A", "-f")
    _git(folders, env, "commit", "-q", "--allow-empty", "-m", "start state")
    os.utime(folders.work, (FIXED_TIME, FIXED_TIME))
    return _git(folders, env, "rev-parse", "HEAD").strip()


def _entries(source: Path) -> Iterator[tuple[os.DirEntry[str], Path]]:
    """Every entry that counts, with its path below the source; folders before their contents."""
    waiting = [(source, Path())]
    while waiting:
        folder, inside = waiting.pop()
        folder.chmod(0o700)
        with os.scandir(folder) as found:
            children = sorted(found, key=lambda child: child.name)
        for child in children:
            top_git = inside == Path() and child.name == GIT_FOLDER
            if top_git or is_build_product(child.name):
                continue
            relative = inside / child.name
            yield child, relative
            if child.is_dir(follow_symlinks=False):
                waiting.append((Path(child.path), relative))


def copy_work(source: Path, target: Path) -> list[str]:
    """Copy what the arm left, for the evidence and the grader: without the top `.git` and without
    build products. Files that are no files (pipes, sockets) are not copied but named. Returns the
    notes. A folder that is too large or too deep is an error of the arm."""
    notes: list[str] = []
    if source.is_symlink() or not source.is_dir():
        raise ArenaError("ERR_WORKSPACE_UNREADABLE", "the arm replaced or removed its work folder")
    target.mkdir(parents=True)
    size = files = 0
    try:
        for child, relative in _entries(source):
            goal = target / relative
            info = child.stat(follow_symlinks=False)
            if stat.S_ISLNK(info.st_mode):
                goal.symlink_to(Path(child.path).readlink())
            elif stat.S_ISDIR(info.st_mode):
                goal.mkdir()
            elif stat.S_ISREG(info.st_mode):
                size += info.st_size
                files += 1
                if size > MAX_COPY_BYTES or files > MAX_COPY_FILES:
                    raise ArenaError(
                        "ERR_WORKSPACE_LIMIT", "the arm left more files than an attempt may keep"
                    )
                if not info.st_mode & stat.S_IRUSR:
                    Path(child.path).chmod(0o600)
                shutil.copyfile(child.path, goal)
                goal.chmod(0o755 if info.st_mode & 0o111 else 0o644)
            else:
                notes.append(f"ERR_SPECIAL_FILE: {relative.as_posix()} is no file; not copied")
    except OSError as error:
        raise ArenaError(
            "ERR_WORKSPACE_UNREADABLE", f"the work folder cannot be copied: {error.strerror}"
        ) from error
    return notes
