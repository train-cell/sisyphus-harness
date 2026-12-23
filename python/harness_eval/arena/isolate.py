"""Isolation of one attempt (plan §11.3, card M0.4 item 2).

Each attempt gets a fresh folder: a git copy of the start state, its own HOME, TMPDIR and
APP_HOME, and an environment built from an allowlist. The arm runs in its own process group, so
a deadline stops it and every child it started. Output is bounded. The grader files are copied in
only after the arm has ended. Writes outside the attempt folder are detected by a snapshot.

This is not an operating-system sandbox: a process that leaves its group, or that reads the user's
files, is not stopped here. What this module can do is say so when it happens.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import IO

from harness_eval.arena.task import ArenaError

POLL_S = 0.02
GONE_WAIT_S = 5.0
HOST_ALLOWLIST = ("PATH", "LANG", "LC_ALL", "LC_CTYPE")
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
# An arm may get an extra variable only when its name says nothing secret.
SECRET_WORDS = re.compile(
    r"KEY|TOKEN|SECRET|PASS|PROXY|AUTH|COOKIE|CREDENTIAL|SESSION|SOCK|PROFILE"
)
PLAIN_NAME = re.compile(r"[A-Z][A-Z0-9_]*")

Entry = tuple[str, int, int, int]


class IsolationError(ArenaError):
    """A refused step of isolation. The code is stable; no secret is in the message."""


@dataclass(frozen=True)
class AttemptFolders:
    root: Path
    work: Path
    home: Path
    tmp: Path
    app_home: Path
    log: Path
    grader: Path


@dataclass(frozen=True)
class RunResult:
    exit_code: int | None
    timed_out: bool
    output_exceeded: bool
    leftovers: bool
    stdin_refused: bool
    seconds: float


@contextmanager
def isolated_attempt(base: Path) -> Iterator[AttemptFolders]:
    """A fresh attempt folder below `base`. It is removed at the end, also after a failure."""
    base.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="attempt-", dir=base))
    folders = AttemptFolders(
        root=root,
        work=root / "work",
        home=root / "home",
        tmp=root / "tmp",
        app_home=root / "app_home",
        log=root / "log",
        grader=root / "grader",
    )
    for folder in (folders.work, folders.home, folders.tmp, folders.app_home, folders.log):
        folder.mkdir()
    try:
        yield folders
    finally:
        remove_tree(root)


def build_env(host: Mapping[str, str], *, root: Path, extra: Mapping[str, str]) -> dict[str, str]:
    """The environment of one arm: fixed values, an allowlist from the host, and its own folders.

    Nothing else of the host reaches the arm, so no key, token or proxy of the user does.
    """
    env = dict(FIXED_ENV)
    env["LANG"] = host.get("LANG", "C.UTF-8")
    for name in HOST_ALLOWLIST:
        if name in host:
            env[name] = host[name]
    env["HOME"] = str(root / "home")
    env["TMPDIR"] = str(root / "tmp")
    env["APP_HOME"] = str(root / "app_home")
    for name, value in extra.items():
        if SECRET_WORDS.search(name) or not PLAIN_NAME.fullmatch(name):
            raise IsolationError("ERR_ENV_FORBIDDEN", f"{name} may not be passed to an arm")
        env[name] = value
    return env


def _git(folders: AttemptFolders, *args: str) -> str:
    env = build_env({"PATH": os.environ.get("PATH", "")}, root=folders.root, extra={})
    done = subprocess.run(
        ["git", "-C", str(folders.work), *args],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode != 0:
        raise IsolationError("ERR_WORKSPACE_GIT", f"git {args[0]} failed in the attempt folder")
    return done.stdout


def prepare_workspace(repo: Path, folders: AttemptFolders) -> str:
    """Copy the start state into the attempt and make it one git commit. Returns its id."""
    if not repo.is_dir():
        raise IsolationError("ERR_TASK_MISSING_FILE", "the start state folder is missing")
    # Links stay links: they are never followed into a place outside the attempt.
    shutil.copytree(repo, folders.work, symlinks=True, dirs_exist_ok=True)
    _git(folders, "init", "-q")
    _git(folders, "add", "-A")
    _git(folders, "commit", "-q", "--allow-empty", "-m", "start state")
    return _git(folders, "rev-parse", "HEAD").strip()


def place_grader(grader_dir: Path, folders: AttemptFolders) -> None:
    """Copy the grader files in. Call this only after the arm has ended."""
    shutil.copytree(grader_dir, folders.grader, symlinks=True)


def remove_tree(root: Path) -> None:
    """Remove a folder that the arm may have made read-only. Links are removed, never followed."""
    if not os.path.lexists(root):
        return
    _unlock(root)
    shutil.rmtree(root)
    if os.path.lexists(root):
        raise IsolationError("ERR_CLEANUP_FAILED", "the attempt folder could not be removed")


def _unlock(folder: Path) -> None:
    if folder.is_symlink() or not folder.is_dir():
        return
    folder.chmod(0o700)
    for child in os.scandir(folder):
        _unlock(Path(child.path))


def _size(handle: IO[bytes]) -> int:
    return os.fstat(handle.fileno()).st_size


def _group_exists(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _send(pgid: int, sig: int) -> bool:
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        return False
    return True


def _wait_until_gone(pgid: int, seconds: float) -> None:
    end = time.monotonic() + seconds
    while _group_exists(pgid) and time.monotonic() < end:
        time.sleep(POLL_S)


def _stop_group(proc: subprocess.Popen[bytes], pgid: int, grace_s: float) -> None:
    """SIGTERM the group, wait the grace time, then SIGKILL whatever is left of it."""
    _send(pgid, signal.SIGTERM)
    end = time.monotonic() + grace_s
    while time.monotonic() < end and (proc.poll() is None or _group_exists(pgid)):
        time.sleep(POLL_S)
    if proc.poll() is None or _group_exists(pgid):
        _send(pgid, signal.SIGKILL)
    proc.wait()
    _wait_until_gone(pgid, GONE_WAIT_S)


def _feed(proc: subprocess.Popen[bytes], text: str, refused: list[bool]) -> None:
    """Write the prompt to stdin. An arm that stops reading closes the pipe; that is recorded."""
    try:
        assert proc.stdin is not None
        proc.stdin.write(text.encode("utf-8"))
        proc.stdin.close()
    except BrokenPipeError:
        refused.append(True)


def _truncate(path: Path, limit: int) -> None:
    if path.stat().st_size > limit:
        os.truncate(path, limit)


def run_bounded(
    argv: list[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    deadline_s: float,
    grace_s: float,
    output_limit: int,
    log_dir: Path,
    stdin_text: str | None,
    on_start: Callable[[int], None] | None = None,
) -> RunResult:
    """Run one command in its own process group with a deadline and bounded output.

    Output above the limit or past the deadline stops the group. The logs are cut to the limit.
    `on_start` gets the group id at once, so a caller can record it before the command ends.
    """
    if not argv or not argv[0]:
        raise IsolationError("ERR_ARM_COMMAND", "the command is empty")
    log_dir.mkdir(parents=True, exist_ok=True)
    refused: list[bool] = []
    started = time.monotonic()
    with (log_dir / "stdout").open("wb") as out, (log_dir / "stderr").open("wb") as err:
        try:
            proc = subprocess.Popen(
                argv,
                cwd=cwd,
                env=dict(env),
                stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
                stdout=out,
                stderr=err,
                start_new_session=True,
                close_fds=True,
            )
        except OSError as error:
            raise IsolationError("ERR_ARM_START", f"could not start the command: {error}") from None
        pgid = proc.pid
        if on_start is not None:
            on_start(pgid)
        feeder = None
        if stdin_text is not None:
            feeder = threading.Thread(target=_feed, args=(proc, stdin_text, refused), daemon=True)
            feeder.start()
        timed_out = output_exceeded = leftovers = False
        while proc.poll() is None:
            if time.monotonic() - started >= deadline_s:
                timed_out = True
                break
            if max(_size(out), _size(err)) > output_limit:
                output_exceeded = True
                break
            time.sleep(POLL_S)
        if timed_out or output_exceeded:
            _stop_group(proc, pgid, grace_s)
        else:
            leftovers = _group_exists(pgid)
            if leftovers:
                _stop_group(proc, pgid, grace_s)
        # The arm may have written too much before the loop looked, or after it exited.
        if max(_size(out), _size(err)) > output_limit:
            output_exceeded = True
    if feeder is not None:
        feeder.join(timeout=GONE_WAIT_S)
    _truncate(log_dir / "stdout", output_limit)
    _truncate(log_dir / "stderr", output_limit)
    return RunResult(
        exit_code=proc.returncode,
        timed_out=timed_out,
        output_exceeded=output_exceeded,
        leftovers=leftovers,
        stdin_refused=bool(refused),
        seconds=time.monotonic() - started,
    )


def stop_orphan(pgid: int, grace_s: float) -> None:
    """Stop a process group left by a runner that died. Only the group id is known here, so a
    group id reused by another process after the first one ended would be stopped by mistake; the
    caller records the id from its own journal to keep that window small."""
    if not _group_exists(pgid):
        return
    _send(pgid, signal.SIGTERM)
    _wait_until_gone(pgid, grace_s)
    if _group_exists(pgid):
        _send(pgid, signal.SIGKILL)
    _wait_until_gone(pgid, GONE_WAIT_S)


def snapshot(paths: Iterable[Path]) -> dict[str, Entry]:
    """Kind, size, modification time and inode of every entry below the given folders.

    Links are not followed. A folder that cannot be read is an error, never a quiet gap.
    """
    found: dict[str, Entry] = {}
    for base in paths:
        if not os.path.lexists(base):
            continue
        found[str(base)] = _entry(base)
        for dirpath, dirnames, filenames in os.walk(base, followlinks=False, onerror=_unreadable):
            for name in (*dirnames, *filenames):
                path = Path(dirpath) / name
                found[str(path)] = _entry(path)
    return found


def _unreadable(error: OSError) -> None:
    raise IsolationError("ERR_WATCH_UNREADABLE", f"a watched folder cannot be read: {error}")


def _entry(path: Path) -> Entry:
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode):
        return ("l", info.st_size, info.st_mtime_ns, info.st_ino)
    if stat.S_ISDIR(info.st_mode):
        # A folder's time changes whenever an entry is added, so only its existence counts.
        return ("d", 0, 0, info.st_ino)
    return ("f", info.st_size, info.st_mtime_ns, info.st_ino)


def changed_outside(
    before: Mapping[str, Entry], after: Mapping[str, Entry], root: Path
) -> list[str]:
    """Paths that were added, removed or changed outside the attempt folder, sorted."""
    inside = str(root) + os.sep
    changed = {key for key in before.keys() | after.keys() if before.get(key) != after.get(key)}
    return sorted(key for key in changed if key != str(root) and not key.startswith(inside))
