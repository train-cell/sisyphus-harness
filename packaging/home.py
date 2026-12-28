"""The home of the person: what marks it as ours, whether a kernel holds it, what is listed before
anything is removed, and the removal (plan 16.6, review points 8 and 14).

The kernel holds `run/kernel.lock` with an exclusive flock while it lives. An upgrade, a rollback
and a removal take the same lock, so that no kernel starts while they work.
"""

from __future__ import annotations

import fcntl
import os
import pwd
import re
import shlex
import shutil
import stat
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from types import TracebackType
from typing import BinaryIO

from contents import Refused, manifest
from durable import read_json

LEDGER = Path("state") / "ledger.sqlite"
# The kernel writes it once, when it makes a ledger: a home with it and without a ledger is damaged.
CREATED = Path("state") / "created"
LOCK = Path("run") / "kernel.lock"
KEY_NAMES = Path("secrets") / "names.json"
CREATED_TEXT = re.compile(r"created \d{4}-\d{2}-\d{2}T[0-9:.]+Z\n?")
# Below the home: where the desktop app looks for an installed program (`resolve` in
# apps/desktop/core/src/program.rs). It goes with the program and not with the data.
PROGRAM = "program"


def kernel_runs(app_home: Path) -> str:
    """How a person ends a kernel: nothing here ends one for them (decision D79). `lsof` names the
    one program that holds the lock of this home, and a kernel that is told to end finishes what it
    has begun."""
    lock = shlex.quote(str(app_home / LOCK))
    return (
        f"a kernel of {app_home} runs, and nothing is stopped for you. Leave the program where it "
        "is open, or end what works in the background with the command `daemon stop`. A kernel "
        "that nobody uses any more ends by itself within 30 minutes. To end it at once:\n"
        f"  kill $(/usr/sbin/lsof -t {lock})\n"
        "Then run this again"
    )


def default_home(home_dir: str, environ: Mapping[str, str]) -> Path:
    """The home that the program itself takes (`appHomeOf` in packages/cli/src/kernel.ts)."""
    given = environ.get("APP_HOME", "")
    if given:
        if not Path(given).is_absolute():
            raise Refused("ERR_ARGS", "APP_HOME must be a whole path from the root")
        return Path(given)
    return Path(environ.get("HOME") or pwd.getpwuid(os.getuid()).pw_dir) / home_dir


class HomeLock:
    """The lock of a home, for as long as this program needs it."""

    def __init__(self, handle: BinaryIO) -> None:
        self._handle = handle

    def let_go(self) -> None:
        self._handle.close()

    def __enter__(self) -> HomeLock:
        return self

    def __exit__(
        self,
        _kind: type[BaseException] | None,
        _error: BaseException | None,
        _trace: TracebackType | None,
    ) -> None:
        self.let_go()


def hold(app_home: Path) -> HomeLock:
    """Takes the kernel's lock for the caller. A kernel that starts meanwhile finds it taken and
    does not run. Refused when a kernel holds it already."""
    lock = app_home / LOCK
    lock.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    handle = os.fdopen(descriptor, "r+b", buffering=0)
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as error:
        handle.close()
        raise Refused("ERR_KERNEL_RUNNING", kernel_runs(app_home)) from error
    return HomeLock(handle)


def hold_if_used(app_home: Path | None) -> HomeLock | None:
    """The lock of a home in which a kernel has worked. Of another one nothing is made here."""
    return hold(app_home) if app_home is not None and (app_home / LOCK).is_file() else None


def kernel_running(app_home: Path) -> bool:
    """True while a kernel of this home holds its lock. This only looks and makes nothing."""
    lock = app_home / LOCK
    if not lock.is_file():
        return False
    with lock.open("rb") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
    return False


def _names_of_ours() -> set[str]:
    return set(manifest()["home"]["names"])


@dataclass(frozen=True)
class Listing:
    """What a removal takes, and the names of what lies in the home and is not of this program."""

    files: int
    folders: int
    bytes: int
    names: tuple[str, ...]
    stays: tuple[str, ...]

    def text(self) -> str:
        stays = (
            f"; not made by this program, so it stays: {_some(self.stays)}" if self.stays else ""
        )
        return (
            f"{self.files} files, {self.folders} folders, {self.bytes} bytes; "
            f"at the top: {_some(self.names) or 'nothing'}{stays}"
        )


def _some(names: tuple[str, ...]) -> str:
    more = len(names) - 20
    return ", ".join(names[:20]) + (f" and {more} more" if more > 0 else "")


def is_the_program(path: Path, place: Path) -> bool:
    """Whether this name of the home is the folder that the program is installed in."""
    return path.name == PROGRAM and not path.is_symlink() and is_same(path, place)


def listing(folder: Path, place: Path) -> Listing:
    """Counts what a removal of this home takes, without following a link."""
    files = folders = size = 0
    ours, stays = [], []
    for top in sorted(folder.iterdir()):
        if is_the_program(top, place):
            continue
        if top.name not in _names_of_ours():
            stays.append(top.name)
            continue
        ours.append(top.name)
        if top.is_symlink() or not top.is_dir():
            files += 1
            size += top.lstat().st_size
            continue
        folders += 1
        for root, dirs, names in os.walk(top, followlinks=False):
            folders += len(dirs)
            files += len(names)
            size += sum((Path(root) / name).lstat().st_size for name in names)
    return Listing(files, folders, size, tuple(ours), tuple(stays))


def is_same(one: Path, other: Path) -> bool:
    """The same folder on the disk. A name can be written in capitals too, and be the same one."""
    try:
        return one.samefile(other)
    except OSError:
        return False


def _is_in(inner: Path, outer: Path) -> bool:
    return any(is_same(folder, outer) for folder in (inner, *inner.parents))


# A removal that was cut off can have taken the data already, and then the program is left.
ALONE = ". To remove the program alone, run it again without --remove-data"


def check_removable(app_home: Path, place: Path) -> Path:
    """Stops unless `app_home` is a home of ours that may be removed. Returns its real path."""
    if app_home.is_symlink():
        raise Refused("ERR_NOT_HOME", f"{app_home} is a link: nothing is removed through a link")
    if not app_home.is_dir():
        raise Refused("ERR_NOT_HOME", f"{app_home} is not a folder{ALONE}")
    real = app_home.resolve()
    if len(real.parts) < 3:
        raise Refused("ERR_NOT_HOME", f"{real} is too high in the folders to be a home")
    for person in (Path.home(), Path(pwd.getpwuid(os.getuid()).pw_dir)):
        if _is_in(person.resolve(), real):
            raise Refused("ERR_NOT_HOME", f"{real} holds the home of the person: it is kept")
    inside = _is_in(place.resolve(), real) and not is_the_program(real / PROGRAM, place)
    if inside or _is_in(real, place.resolve()):
        raise Refused("ERR_NOT_HOME", f"{real} and the program are not apart")
    if not is_ours(real):
        raise Refused("ERR_NOT_HOME", f"{real} was not made by this program: it is kept{ALONE}")
    return real


def is_ours(real: Path) -> bool:
    """What the kernel writes when it makes a home: the word of its birth, beside the ledger."""
    created, ledger = real / CREATED, real / LEDGER
    try:
        marks = [created.lstat()]
        if ledger.exists() or ledger.is_symlink():
            marks.append(ledger.lstat())
        if not all(stat.S_ISREG(mark.st_mode) and mark.st_uid == os.getuid() for mark in marks):
            return False
        return CREATED_TEXT.fullmatch(created.read_text(encoding="utf-8")) is not None
    except (OSError, ValueError):
        return False


def kept_keys(real: Path) -> list[str]:
    """The names of the keys that the program has given to the keychain of the computer. The program
    alone can take them out again: they are no files of the home."""
    if (real / "secrets" / "vault.enc").exists() or not (real / KEY_NAMES).is_file():
        return []
    names = read_json(real / KEY_NAMES).get("names", [])
    return [str(name) for name in names] if isinstance(names, list) else []


def _by_force(again: Callable[..., object], path: str, error: BaseException) -> None:
    """A folder that may not be written keeps its files: it gets that right and is tried again."""
    if not isinstance(error, PermissionError):
        raise error
    folder = Path(path).parent
    folder.chmod(stat.S_IMODE(folder.stat().st_mode) | stat.S_IRWXU)
    if not Path(path).is_symlink():
        Path(path).chmod(stat.S_IRWXU)
    again(path)


def _remove(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path, onexc=_by_force)
    else:
        path.unlink(missing_ok=True)


def remove_home(real: Path, place: Path) -> tuple[str, ...]:
    """Removes what the program has made in the home, and the home when nothing else lies in it.
    Returns the names that stay for good: the program itself goes a moment later. What marks the
    home as ours goes last, so that a removal that was cut off can be done again. The caller holds
    the lock."""
    last = [real / LEDGER, real / CREATED, real / LOCK]
    stays = []
    holds_the_program = is_the_program(real / PROGRAM, place)
    for child in sorted(real.iterdir()):
        if holds_the_program and child.name == PROGRAM:
            continue
        if child.name not in _names_of_ours():
            stays.append(child.name)
        elif child in (last[0].parent, last[2].parent) and not child.is_symlink():
            for inner in sorted(child.iterdir()):
                if inner not in last:
                    _remove(inner)
        else:
            _remove(child)
    for mark in last:
        mark.unlink(missing_ok=True)
    for folder in (last[0].parent, last[2].parent):
        if folder.is_dir() and not folder.is_symlink():
            folder.rmdir()
    if not stays and not holds_the_program:
        real.rmdir()
    return tuple(stays)


def leave_no_empty_home(home: Path) -> None:
    """The program was the last thing in the home of the data, and the install has made that one."""
    if not any(home.iterdir()):
        home.rmdir()
