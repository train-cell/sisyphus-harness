"""The place of one attempt (plan §11.3, card M0.4 item 2): its folders and its environment.

A run has one folder below the temporary base. It is made anew for each attempt, which gets a fresh
folder in it with its own HOME, TMPDIR and APP_HOME. An arm that goes up from its work folder finds
its own folders, then the folder of the run, which holds nothing of another attempt, and then the
temporary base. The suite and the results are never above it. The environment is built from an
allowlist.

This is not an operating-system sandbox: a program can still read whatever its user may read. The
guide lists what that means; the sandbox of M1.2 ends it.
"""

from __future__ import annotations

import os
import re
import secrets
import sys
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.cleanup import remove_tree, set_aside
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.rights import stands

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
# So many names for the folder of a run, when the folders of the names before cannot be removed.
MAX_PLACES = 20


@dataclass(frozen=True)
class AttemptFolders:
    root: Path
    work: Path
    home: Path
    tmp: Path
    app_home: Path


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
    )
    root.mkdir(mode=0o700)
    for folder in (folders.work, folders.home, folders.tmp, folders.app_home):
        folder.mkdir(mode=0o700)
    return folders


def write_home(folders: AttemptFolders, files: Mapping[str, str]) -> None:
    """What the settings of an arm put into its app home. Only the user can read them."""
    for place, text in files.items():
        file = folders.app_home / place
        file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        file.touch(mode=0o600, exist_ok=False)
        file.write_text(text, encoding="utf-8")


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
    if stands(tmp_base) and not tmp_base.is_dir():
        raise ArenaError("ERR_TMP_BASE", f"{tmp_base} is no folder")
    repository = _repository_of(suite)
    if repository is not None and repository in tmp_base.parents:
        raise ArenaError(
            "ERR_FOLDER_OVERLAP",
            "the temporary folder lies in the repository of the suite, so an arm would find the "
            "answers by going up; choose one outside of it",
        )


@dataclass(frozen=True)
class RunPlace:
    """Where the attempts of one run happen. The name of its folder is random, so a folder with
    this name belongs to this run and to nobody else. Every program of the run has the name in its
    environment."""

    base: Path
    token: str

    def __post_init__(self) -> None:
        if not RUN_TOKEN.fullmatch(self.token):
            raise ArenaError("ERR_JOURNAL_CORRUPT", "the run has no token of ours")

    @property
    def mark(self) -> str:
        return f"run-{self.token}"

    def folders(self) -> list[Path]:
        """What is there now of this run, also when an arm gave it a longer name."""
        try:
            found = sorted(self.base.iterdir())
        except OSError:
            # intentionally ignored: no base, no folders; the next `open` says what is wrong
            return []
        return [path for path in found if path.name.startswith(self.mark)]

    def open(self) -> Path:
        """An empty folder for the next attempt. What an arm left in the last one may show an
        answer, or may break the next attempt, so nothing of it stays. A folder that cannot be
        removed is shut, and the next name is taken."""
        self._open_base()
        for folder in self.folders():
            try:
                remove_tree(folder)
            except (ArenaError, RecursionError):
                with suppress(OSError):
                    folder.chmod(0)
        for number in range(1, MAX_PLACES + 1):
            folder = self.base / (self.mark if number == 1 else f"{self.mark}-{number}")
            if stands(folder):
                continue
            try:
                folder.mkdir(mode=0o700)
            except OSError as error:
                raise ArenaError("ERR_RUN_FOLDER", f"{folder}: {error.strerror}") from error
            return folder
        raise ArenaError("ERR_RUN_FOLDER", f"{self.base}: too many folders cannot be removed")

    def _open_base(self) -> None:
        if self.base.is_symlink() or not self.base.is_dir():
            remove_tree(self.base)  # an arm put something else in its place
        self.base.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.base.stat().st_uid != os.getuid():
            raise ArenaError("ERR_TMP_BASE", "the temporary folder belongs to another user")

    def close(self) -> list[str]:
        """Remove everything of this run. What cannot be removed is moved aside; its places are
        returned."""
        kept: list[str] = []
        for folder in self.folders():
            try:
                remove_tree(folder)
            except (ArenaError, RecursionError):
                kept.append(put_away(folder, self.base))
        return kept


def put_away(folder: Path, base: Path) -> str:
    """Move a folder that cannot be removed aside, or leave it when that fails too. Returns its
    place, so that the report hides nothing."""
    try:
        return str(set_aside(folder, base))
    except OSError as error:
        return f"{folder} ({error.strerror})"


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
