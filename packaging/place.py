"""The folder of an installation: what lies in it, who works on it, and what a cut off work leaves
(plan section 16.6).

    versions/N.N.N/    a program, whole or not there
    current, previous  links to one of them
    state/             the receipt, the journal of a work that has begun, and the lock

Only these names are ever removed. The folder can hold something of the person too, and nobody but
the person knows what that is.
"""

from __future__ import annotations

import fcntl
import os
import re
import shutil
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from contents import VERSION, Refused
from durable import flush

VERSIONS, STATE = "versions", "state"
CURRENT, PREVIOUS = "current", "previous"
RECEIPT = Path(STATE) / "receipt.json"
JOURNAL = Path(STATE) / "journal.json"
LOCK = Path(STATE) / "place.lock"
STAGING = re.compile(r"\.staging-[0-9a-f]{32}")
NEXT_LINK = re.compile(rf"\.(?:{CURRENT}|{PREVIOUS})-[0-9a-f]{{32}}")
# The Finder leaves this in each folder that somebody looks into.
DUST = ".DS_Store"
OF_STATE = frozenset(
    name.name + ending for name in (RECEIPT, JOURNAL, LOCK) for ending in ("", ".partial")
)


def _names(folder: Path) -> list[str]:
    if not folder.is_dir() or folder.is_symlink():
        return []
    return sorted(path.name for path in folder.iterdir())


def strangers(place: Path) -> list[str]:
    """The names in the folder that no installation has. They belong to somebody else."""
    found = []
    for name in _names(place):
        path = place / name
        is_link = path.is_symlink()
        ours = (
            (name in (CURRENT, PREVIOUS) or NEXT_LINK.fullmatch(name) is not None) and is_link
        ) or (name in (VERSIONS, STATE) and path.is_dir() and not is_link)
        if not ours and name != DUST:
            found.append(name)
    for name in _names(place / VERSIONS):
        # An installation makes folders there and no link.
        is_folder = not (place / VERSIONS / name).is_symlink()
        is_known = (VERSION.fullmatch(name) or STAGING.fullmatch(name)) and is_folder
        if name != DUST and not is_known:
            found.append(f"{VERSIONS}/{name}")
    for name in _names(place / STATE):
        if name not in OF_STATE and name != DUST:
            found.append(f"{STATE}/{name}")
    return found


def is_installation(place: Path) -> bool:
    """Whether this program has written the folder: its receipt, its journal, a version of it, or
    the lock, which is the last file that an uninstall takes away."""
    return any((place / name).is_file() for name in (RECEIPT, JOURNAL, LOCK)) or any(
        VERSION.fullmatch(name) for name in _names(place / VERSIONS)
    )


@contextmanager
def held(place: Path) -> Iterator[None]:
    """Nobody else installs, upgrades, goes back or uninstalls here meanwhile. An uninstall takes
    the file of the lock away, so whoever has opened it before holds the lock of nothing."""
    (place / STATE).mkdir(parents=True, exist_ok=True)
    with (place / LOCK).open("ab") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise _busy(place) from error
        if not _is_the_lock(place, handle.fileno()):
            raise _busy(place)
        yield


def _is_the_lock(place: Path, opened: int) -> bool:
    try:
        return os.path.samestat(os.fstat(opened), (place / LOCK).stat())
    except FileNotFoundError:
        return False


def _busy(place: Path) -> Refused:
    return Refused("ERR_BUSY", f"another install, upgrade, rollback or uninstall works in {place}")


def target_of(place: Path, link: str) -> str | None:
    """The version that a link names, or None when there is none or it leads somewhere else."""
    path = place / link
    if not path.is_symlink():
        return None
    parts = path.readlink().parts
    is_ours = len(parts) == 2 and parts[0] == VERSIONS and VERSION.fullmatch(parts[1]) is not None
    return parts[1] if is_ours else None


def point(place: Path, link: str, version: str | None) -> None:
    """One rename: whoever looks sees the old version or the new one. None takes the link away."""
    path = place / link
    if version is None:
        path.unlink(missing_ok=True)
    else:
        temporary = place / f".{link}-{uuid.uuid4().hex}"
        temporary.symlink_to(Path(VERSIONS) / version)
        temporary.replace(path)
    flush(place)


def as_numbers(version: str) -> tuple[int, ...]:
    return tuple(int(number) for number in version.split("."))


def new_staging(place: Path) -> Path:
    return place / VERSIONS / f".staging-{uuid.uuid4().hex}"


def sweep(place: Path) -> None:
    """Removes what a cut off work has begun and nobody will finish. The caller holds the place."""
    for name in _names(place / VERSIONS):
        if STAGING.fullmatch(name):
            shutil.rmtree(place / VERSIONS / name)
    for name in _names(place):
        if NEXT_LINK.fullmatch(name) and (place / name).is_symlink():
            (place / name).unlink()
    for name in _names(place / STATE):
        if name.endswith(".partial") and name in OF_STATE:
            (place / STATE / name).unlink()


def leave_no_empty_folder(place: Path) -> None:
    """After an install that wrote nothing, or an uninstall: folders of ours without a file go."""
    for folder in (place / VERSIONS, place / STATE, place):
        if folder.is_dir() and not folder.is_symlink():
            if set(_names(folder)) <= {DUST}:
                (folder / DUST).unlink(missing_ok=True)
                folder.rmdir()
