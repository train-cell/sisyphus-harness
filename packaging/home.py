"""The home of the person: what marks it as ours, whether a kernel holds it, and what is listed
before anything is removed (plan 16.6, review points 8 and 14).

The kernel holds `run/kernel.lock` with an exclusive flock while it lives. An upgrade or a
rollback takes the same lock, so that no kernel starts between its check and its switch.
"""

from __future__ import annotations

import fcntl
import os
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from contents import Refused

LEDGER = Path("state") / "ledger.sqlite"
LOCK = Path("run") / "kernel.lock"


def kernel_running(app_home: Path) -> bool:
    """True while a kernel of this home holds its lock: the lock is the kernel's own."""
    lock = app_home / LOCK
    if not lock.is_file():
        return False
    with lock.open("rb") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        fcntl.flock(handle, fcntl.LOCK_UN)
    return False


def hold(app_home: Path) -> BinaryIO:
    """Takes the kernel's lock for the caller until the handle is closed. A kernel that starts
    meanwhile finds the lock taken and does not run. Refused when a kernel already holds it."""
    (app_home / LOCK.parent).mkdir(parents=True, exist_ok=True)
    handle = (app_home / LOCK).open("ab")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as error:
        handle.close()
        raise Refused("ERR_KERNEL_RUNNING", "a kernel of this home runs: stop it first") from error
    return handle


@dataclass(frozen=True)
class Listing:
    files: int
    folders: int
    bytes: int
    names: tuple[str, ...]

    def text(self) -> str:
        top = ", ".join(self.names[:12]) + (" ..." if len(self.names) > 12 else "")
        return (
            f"{self.files} files, {self.folders} folders, {self.bytes} bytes; "
            f"at the top: {top or 'nothing'}"
        )


def listing(folder: Path) -> Listing:
    """Counts what is below `folder`, without following a link. It names only the top entries."""
    files = folders = size = 0
    for _root, dirs, names in os.walk(folder, followlinks=False):
        folders += len(dirs)
        for name in names:
            path = Path(_root) / name
            files += 1
            if not path.is_symlink():
                size += path.stat().st_size
    return Listing(files, folders, size, tuple(sorted(path.name for path in folder.iterdir())))


def check_removable(app_home: Path, place: Path) -> Path:
    """Stops unless `app_home` is a home of ours that may be removed. Returns its real path."""
    if app_home.is_symlink():
        raise Refused("ERR_NOT_HOME", f"{app_home} is a link: nothing is removed through a link")
    if not app_home.is_dir():
        raise Refused("ERR_NOT_HOME", f"{app_home} is not a folder")
    real = app_home.resolve()
    if len(real.parts) < 3:
        raise Refused("ERR_NOT_HOME", f"{real} is too high in the folders to be a home")
    person = Path.home().resolve()
    if real == person or real in person.parents:
        raise Refused("ERR_NOT_HOME", f"{real} holds the home of the person: it is kept")
    program = place.resolve()
    if real == program or real.is_relative_to(program) or program.is_relative_to(real):
        raise Refused("ERR_NOT_HOME", f"{real} and the program are not apart")
    if not (real / LEDGER).is_file():
        raise Refused("ERR_NOT_HOME", f"{real} has no ledger: it is not a home of ours")
    if kernel_running(real):
        raise Refused("ERR_KERNEL_RUNNING", "a kernel of this home runs: stop it first")
    return real
