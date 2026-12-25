"""Files on the disk: two moves that the system does in one step, so that nobody finds a gap and
nothing of somebody else is written over, and files that are really there when it is said.

An editor can save a file in any moment. Looking first and moving then would lose what it has saved
in between. Exchanging two names loses nothing: whatever stood there has the other name afterwards.
"""

from __future__ import annotations

import ctypes
import errno
import os
import sys
from pathlib import Path
from typing import Final

from harness_eval.core.objects import LINK, PROGRAM, Entry

_HERE: Final = -2 if sys.platform == "darwin" else -100
# macOS: RENAME_SWAP and RENAME_EXCL of renameatx_np. Linux: RENAME_EXCHANGE and RENAME_NOREPLACE.
_CALL, _SWAP, _ONLY_NEW = (
    ("renameatx_np", 2, 4) if sys.platform == "darwin" else ("renameat2", 2, 1)
)
_CANNOT: Final = (errno.ENOTSUP, errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP)


def exchange(one: Path, other: Path) -> None:
    """Both are there, and afterwards each has the name of the other."""
    if not _renamed(one, other, _SWAP):
        # This disk cannot do it. For a moment there is no file under the first name.
        aside = other.with_name(f"{other.name}-aside")
        one.rename(aside)
        move(other, one)
        aside.rename(other)


def move(one: Path, to: Path) -> None:
    """`to` must not be there: FileExistsError, and then nothing has moved."""
    if _renamed(one, to, _ONLY_NEW):
        return
    if os.path.lexists(to):
        raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), str(to))
    one.rename(to)


def _renamed(one: Path, to: Path, how: int) -> bool:
    call = getattr(ctypes.CDLL(None, use_errno=True), _CALL, None)
    if call is None:
        return False
    names = os.fsencode(one), os.fsencode(to)
    if call(_HERE, names[0], _HERE, names[1], ctypes.c_uint(how)) == 0:
        return True
    number = ctypes.get_errno()
    if number in _CANNOT:
        return False
    raise OSError(number, os.strerror(number), str(one), None, str(to))


def write(place: Path, entry: Entry, data: bytes) -> None:
    """A new file, as git would write it."""
    if entry.mode == LINK:
        place.symlink_to(os.fsdecode(data))
        return
    # The system takes away what the person does not give to others, as it does for git.
    write_synced(place, data, 0o777 if entry.mode == PROGRAM else 0o666)


def write_synced(place: Path, data: bytes, mode: int) -> None:
    with os.fdopen(os.open(place, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "wb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())


def sync(folder: Path) -> None:
    """The names in it are on the disk too. A folder that is gone has none."""
    try:
        opened = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    except (FileNotFoundError, NotADirectoryError):
        return
    try:
        os.fsync(opened)
    finally:
        os.close(opened)
