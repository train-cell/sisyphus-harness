"""The one place where sound lies, and only as long as it is used.

Each piece of work has a folder of its own below `plugins/voice/tmp`, for the owner only. It goes
when the work ends, however it ends. After a kill the guard of the program removes it (`guard.py`),
and what is left even then goes at the next start: the lock on the folder says whether somebody
still works in it.
"""

from __future__ import annotations

import fcntl
import os
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Final

from harness_voice.errors import VoiceFailure

PLACE: Final = ("plugins", "voice", "tmp")
_LOCK: Final = ".lock"


class SoundFolder:
    def __init__(self, app_home: Path) -> None:
        self._root = app_home.joinpath(*PLACE)
        here = app_home
        for part in PLACE:
            here = here / part
            here.mkdir(mode=0o700, exist_ok=True)
            if here.is_symlink():
                raise OSError(f"{part} is a link")
        self._root.chmod(0o700)

    @contextmanager
    def work(self) -> Iterator[Path]:
        """A new folder. It is gone after the block, also after an error. When it cannot be removed,
        that is an error by itself: nobody may believe that a voice is gone while it is there."""
        with self._alone():
            folder = Path(tempfile.mkdtemp(prefix="work-", dir=self._root))
            handle = os.open(folder / _LOCK, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o600)
            fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield folder
        finally:
            try:
                _remove(folder)
            finally:
                os.close(handle)

    def sweep(self) -> int:
        """Removes what a killed program left."""
        removed = 0
        with self._alone():
            for folder in list(self._root.iterdir()):
                if folder.is_symlink() or not folder.is_dir():
                    folder.unlink(missing_ok=True)
                elif _is_used(folder):
                    continue
                else:
                    _remove(folder)
                removed += 1
        return removed

    @contextmanager
    def _alone(self) -> Iterator[None]:
        """Between the making of a folder and its lock nobody else may look at it."""
        handle = os.open(self._root, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            fcntl.flock(handle, fcntl.LOCK_EX)
            yield
        finally:
            os.close(handle)


def _is_used(folder: Path) -> bool:
    try:
        handle = os.open(folder / _LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    except FileNotFoundError:
        return False
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    finally:
        os.close(handle)
    return False


def _remove(folder: Path) -> None:
    """Removes everything that can be removed. One file that stays does not save the others."""
    kept: list[str] = []

    def failed(_: object, __: str, problem: BaseException) -> None:
        if not isinstance(problem, FileNotFoundError):
            kept.append(type(problem).__name__)

    # A program can shut a folder of its own.
    for place, names, _ in os.walk(folder):
        for name in names:
            below = Path(place, name)
            if not below.is_symlink():
                with suppress(OSError):
                    below.chmod(0o700)
    shutil.rmtree(folder, onexc=failed)
    if kept and folder.exists():
        raise VoiceFailure("ERR_VOICE_KEPT", kept[0])
