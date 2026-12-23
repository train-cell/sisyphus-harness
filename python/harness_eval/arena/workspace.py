"""The work folder of an arm: how it is made, and how it is kept when the arm has ended.

Every arm starts from the same bytes, the same file times and one commit with a fixed author and
date. The start state may hold no repository of its own: its history could show the answer, and
its hooks would run when the arm commits.

What the arm leaves is its own doing (decision D16). Work that cannot be read as it was left, or
that is too much, is a failed attempt; only an error of the machine is an incident. The rule for
that is the one of the graders, and so is the list of build products.
"""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import AttemptFolders
from harness_eval.graders.workspace import WorkError, is_build_product, reading_the_work

GIT_FOLDER = ".git"
# 2026-01-01T00:00:00Z for every file, so that no time tells which file was edited last.
FIXED_TIME = 1_767_225_600
MAX_COPY_BYTES = 256 << 20
MAX_COPY_ENTRIES = 50_000
GIT_TIMEOUT_S = 120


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


@contextmanager
def _noted(problems: list[str], name: str) -> Iterator[None]:
    """What stops the copy of one entry becomes a problem of the work. The next one is copied."""
    try:
        with reading_the_work():
            yield
    except WorkError as error:
        problems.append(f"ERR_WORKSPACE_UNREADABLE: {name}: {error}")


def keep_work(source: Path, target: Path) -> list[str]:
    """Keep what the arm left as evidence, without the top `.git` and without build products. This
    is what the grader gets, and it takes from there only what it judges. So links and tests of the
    arm are still here, and there is a limit. Returns why the work cannot be judged, or an empty
    list; what could be read is kept then too. Raises only when the machine gives up."""
    problems: list[str] = []
    target.mkdir(parents=True)
    with _noted(problems, "the work folder"):
        if source.is_symlink() or not source.is_dir():
            raise NotADirectoryError("the arm removed or replaced it")
        _copy_below(source, target, problems)
    return problems


def _copy_below(source: Path, target: Path, problems: list[str]) -> None:
    def unreadable(error: OSError) -> None:
        with _noted(problems, "a folder"):
            raise error

    size = count = 0
    for place, folders, files in os.walk(source, onerror=unreadable):
        inside = Path(place).relative_to(source)
        left_out = {name for name in (*folders, *files) if is_build_product(name)}
        if inside == Path():
            left_out.add(GIT_FOLDER)
        folders[:] = sorted(set(folders) - left_out)
        for name in (*folders, *sorted(set(files) - left_out)):
            path = Path(place, name)
            with _noted(problems, (inside / name).as_posix()):
                info = path.lstat()
                count += 1
                # A size that a file only claims to have counts too: a copy would write it out.
                size += info.st_size if stat.S_ISREG(info.st_mode) else 0
                if count > MAX_COPY_ENTRIES or size > MAX_COPY_BYTES:
                    problems.append("ERR_WORKSPACE_LIMIT: the arm left more than can be kept")
                    return
                _copy_entry(path, info.st_mode, target / inside / name)


def _copy_entry(path: Path, mode: int, goal: Path) -> None:
    if stat.S_ISLNK(mode):
        goal.symlink_to(path.readlink())
    elif stat.S_ISDIR(mode):
        goal.mkdir()
    elif stat.S_ISREG(mode):
        shutil.copyfile(path, goal)
        goal.chmod(0o755 if mode & 0o111 else 0o644)
    else:
        # To open a pipe would wait for ever, and the grader refuses such a thing anyway.
        raise ValueError("it is a pipe, a socket or a device")
