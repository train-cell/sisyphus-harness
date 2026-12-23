"""The place of one attempt (plan §11.3, card M0.4 item 2): its folders and its environment.

A run has one folder below the temporary base, and each attempt a fresh folder in it with its own
HOME, TMPDIR and APP_HOME. An arm that goes up from its work folder finds its own folders, then the
folder of the run, which holds nothing of another attempt, and then the temporary base. The suite
and the results are never above it. The environment is built from an allowlist.

This is not an operating-system sandbox: a program can still read whatever its user may read. The
guide lists what that means; the sandbox of M1.2 ends it.
"""

from __future__ import annotations

import os
import re
import secrets
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.cleanup import remove_tree, set_aside
from harness_eval.arena.errors import ArenaError

HOST_ALLOWLIST = ("LANG", "LC_ALL", "LC_CTYPE")
# Fixed for every attempt, so a result never depends on the machine's own settings.
FIXED_ENV = {
    "TZ": "UTC",
    "NO_COLOR": "1",
    "PYTHONDONTWRITEBYTECODE": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_TERMINAL_PROMPT": "0",
    "GIT_AUTHOR_NAME": "arena",
    "GIT_AUTHOR_EMAIL": "arena@example.com",
    "GIT_COMMITTER_NAME": "arena",
    "GIT_COMMITTER_EMAIL": "arena@example.com",
    "GIT_AUTHOR_DATE": "2026-01-01T00:00:00Z",
    "GIT_COMMITTER_DATE": "2026-01-01T00:00:00Z",
}
MARK = re.compile(r"attempt-[0-9a-f]{32}")
RUN_TOKEN = re.compile(r"[0-9a-f]{32}")


@dataclass(frozen=True)
class AttemptFolders:
    root: Path
    work: Path
    home: Path
    tmp: Path
    app_home: Path
    log: Path


def new_mark() -> str:
    """The random name of an attempt folder. It is also how its processes are recognized."""
    return f"attempt-{secrets.token_hex(16)}"


def make_folders(run_folder: Path, mark: str) -> AttemptFolders:
    """A fresh attempt folder. Nobody else can read it, and an existing one is an error."""
    root = run_folder / mark
    folders = AttemptFolders(
        root=root,
        work=root / "work",
        home=root / "home",
        tmp=root / "tmp",
        app_home=root / "app_home",
        log=root / "log",
    )
    root.mkdir(mode=0o700)
    for folder in (folders.work, folders.home, folders.tmp, folders.app_home, folders.log):
        folder.mkdir(mode=0o700)
    return folders


def _overlap(left: Path, right: Path) -> bool:
    return left == right or left in right.parents or right in left.parents


def _repository_of(folder: Path) -> Path | None:
    """The nearest folder at or above this one that is a git checkout."""
    for candidate in (folder, *folder.parents):
        if (candidate / ".git").exists():
            return candidate
    return None


def check_layout(suite: Path, out: Path, tmp_base: Path) -> None:
    """Refuse a layout in which an arm reaches the suite or the results by going up, or in which
    the results of the run change the suite."""
    pairs = (("suite", suite, "output", out), ("suite", suite, "temporary", tmp_base))
    for left_name, left, right_name, right in (*pairs, ("output", out, "temporary", tmp_base)):
        if _overlap(left, right):
            raise ArenaError(
                "ERR_FOLDER_OVERLAP", f"the {left_name} and the {right_name} folder overlap"
            )
    repository = _repository_of(suite)
    if repository is not None and repository in tmp_base.parents:
        raise ArenaError(
            "ERR_FOLDER_OVERLAP",
            "the temporary folder lies in the repository of the suite, so an arm would find the "
            "answers by going up; choose one outside of it",
        )


def run_folder_of(tmp_base: Path, token: str) -> Path:
    """The folder of a run. Its name is random, so a folder with this name is the one of this run
    and nobody else's."""
    if not RUN_TOKEN.fullmatch(token):
        raise ArenaError("ERR_JOURNAL_CORRUPT", "the run has no token of ours")
    return tmp_base / f"run-{token}"


def open_run_folder(folder: Path) -> None:
    """Make the folder of a run below its base."""
    base = folder.parent
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    if base.stat().st_uid != os.getuid():
        raise ArenaError("ERR_TMP_BASE", "the temporary folder belongs to another user")
    folder.mkdir(mode=0o700)


def close_run_folder(folder: Path) -> str | None:
    """Remove the folder of a run with everything a killed runner left in it, because it may show
    an answer to the next arm. What cannot be removed is moved aside; its place is returned."""
    try:
        remove_tree(folder)
    except (ArenaError, RecursionError):
        return str(set_aside(folder, folder.parent))
    return None


def clean_path(path: str) -> str:
    """The search path of the host without the entries that would change what an arm finds: empty
    and relative ones mean the work folder, and the runner's own environment holds the graders."""
    own = {Path(sys.prefix) / "bin"} if sys.prefix != sys.base_prefix else set()
    kept = [
        entry
        for entry in path.split(os.pathsep)
        if entry and Path(entry).is_absolute() and Path(entry) not in own
    ]
    return os.pathsep.join(kept) or os.defpath


def build_env(host: Mapping[str, str], *, root: Path) -> dict[str, str]:
    """The environment of one program: fixed values, an allowlist from the host, its own folders.

    Nothing else of the host reaches it, so no key, token or proxy of the user does."""
    env = dict(FIXED_ENV)
    env["LANG"] = "C.UTF-8"
    for name in HOST_ALLOWLIST:
        if name in host:
            env[name] = host[name]
    env["PATH"] = clean_path(host.get("PATH", ""))
    env["HOME"] = str(root / "home")
    env["TMPDIR"] = str(root / "tmp")
    env["APP_HOME"] = str(root / "app_home")
    return env
