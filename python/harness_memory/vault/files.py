"""The files of the vault, reached only by folder handles that follow no link.

A path is walked one folder at a time from the opened vault, and each step refuses a link. So a
folder that is swapped for a link while we work leads nowhere, and `..` is never resolved by the
system.
"""

from __future__ import annotations

import errno
import fcntl
import hashlib
import os
import re
import secrets
import stat
import unicodedata
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_memory.errors import MemoryFailure

FOLDERS: Final = {
    "working": "00_working",
    "episodic": "10_episodic",
    "semantic": "20_semantic",
    "procedural": "30_procedural",
}
LAYERS: Final = {folder: layer for layer, folder in FOLDERS.items()}
NOTE_LIMIT: Final = 256 * 1024
DEPTH_LIMIT: Final = 8
_TEMPORARY: Final = ".writing-"
# Exactly what `_written` makes. A person may have a file whose name only begins like this.
_OURS: Final = re.compile(rf"{re.escape(_TEMPORARY)}[0-9a-f]{{16}}")
# There is no such file or folder any more, or a link is in its place.
NOT_THERE: Final = frozenset({errno.ENOENT, errno.ENOTDIR, errno.ELOOP})
_FOLDER_FLAGS: Final = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
_FILE_FLAGS: Final = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


@dataclass(frozen=True, slots=True)
class Print:
    """What the system says about a file. A change of the file changes one of these."""

    inode: int
    size: int
    modified_ns: int
    changed_ns: int
    links: int


@dataclass(frozen=True, slots=True)
class Found:
    """A note file that was seen: its path as stored, and its path with composed letters."""

    stored: str
    rel_path: str
    print: Print


def _print_of(info: os.stat_result) -> Print:
    return Print(info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_nlink)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_private(name: str) -> bool:
    """A folder with this name is private: however it is written, with whatever marks on the
    letters."""
    letters = unicodedata.normalize("NFKD", name)
    bare = "".join(letter for letter in letters if not unicodedata.combining(letter))
    return bare.casefold().strip() == "private"


def checked_path(rel_path: str, layer: str) -> str:
    """The path for a new note, with composed letters, or an error: it stays in the folder of its
    layer, is not private and names a Markdown file that the scan will see."""
    path = unicodedata.normalize("NFC", rel_path)
    parts = path.split("/")
    folders, name = parts[:-1], parts[-1]
    if any(part in ("", ".", "..") for part in parts) or "\\" in path or not path.isprintable():
        raise MemoryFailure("ERR_NOTE_PATH", "a note path stays inside the vault")
    if not folders or folders[0] != FOLDERS[layer] or len(folders) > DEPTH_LIMIT:
        raise MemoryFailure("ERR_NOTE_PATH", f"a {layer} note belongs in {FOLDERS[layer]}/")
    if any(is_private(folder) for folder in folders):
        raise MemoryFailure("ERR_NOTE_PATH", "the harness writes nothing into a private folder")
    if any(part.startswith(".") for part in parts) or not name.casefold().endswith(".md"):
        raise MemoryFailure("ERR_NOTE_PATH", "a note is a visible .md file")
    if any(len(part.encode()) > 240 for part in parts):
        raise MemoryFailure("ERR_NOTE_PATH", "a part of the path is too long")
    return path


@dataclass(frozen=True, slots=True)
class Shut:
    """A folder whose notes nobody could read."""

    rel_path: str
    reason: str


@contextmanager
def folder_below(root: Path, parts: list[str], *, make: bool = False) -> Iterator[int]:
    """A handle of a folder below `root`. No step follows a link."""
    handle = os.open(root, _FOLDER_FLAGS)
    try:
        for part in parts:
            if make:
                with suppress(FileExistsError):
                    os.mkdir(part, 0o700, dir_fd=handle)
            inner = os.open(part, _FOLDER_FLAGS, dir_fd=handle)
            os.close(handle)
            handle = inner
        yield handle
    finally:
        os.close(handle)


def read_below(root: Path, stored: str) -> tuple[bytes, Print]:
    """The bytes of a plain file below `root`, and what the system said about it before and after we
    read it."""
    *folders, name = stored.split("/")
    for _ in range(5):
        try:
            with folder_below(root, folders) as folder:
                handle = os.open(name, _FILE_FLAGS, dir_fd=folder)
        except OSError as problem:
            code = "ERR_NOTE_GONE" if problem.errno in NOT_THERE else "ERR_NOTE_FILE"
            raise MemoryFailure(code, _reason(problem)) from None
        with os.fdopen(handle, "rb") as file:
            before = os.fstat(file.fileno())
            if not stat.S_ISREG(before.st_mode):
                raise MemoryFailure("ERR_NOTE_FILE", "this is not a file")
            if before.st_nlink != 1:
                # The same bytes have another name, and that place may be private or outside.
                raise MemoryFailure("ERR_NOTE_FILE", "the file has a second name (hard link)")
            if before.st_size > NOTE_LIMIT:
                raise MemoryFailure(
                    "ERR_NOTE_FILE", f"the file has more than {NOTE_LIMIT // 1024} KiB"
                )
            data = file.read(NOTE_LIMIT + 1)
            after = _print_of(os.fstat(file.fileno()))
        if after == _print_of(before) and len(data) == after.size:
            return data, after
    raise MemoryFailure(
        "ERR_NOTE_BUSY", "the file changes all the time; try again when it is saved"
    )


class VaultFiles:
    """The folder `memory/` of an app home."""

    def __init__(self, app_home: Path) -> None:
        self.app_home = app_home
        self.root = app_home / "memory"
        self.root.mkdir(mode=0o700, parents=False, exist_ok=True)
        for folder in FOLDERS.values():
            (self.root / folder).mkdir(mode=0o700, exist_ok=True)

    @contextmanager
    def alone(self) -> Iterator[None]:
        """Holds the vault for one writer or reader of all. Another process waits, and a dead one
        holds nothing."""
        run = self.app_home / "run"
        run.mkdir(mode=0o700, exist_ok=True)
        handle = os.open(
            run / "memory.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600
        )
        try:
            fcntl.flock(handle, fcntl.LOCK_EX)
            yield
        finally:
            os.close(handle)

    def _folder(self, parts: list[str], *, make: bool = False) -> AbstractContextManager[int]:
        return folder_below(self.root, parts, make=make)

    def walk(self) -> tuple[list[Found], list[Shut]]:
        """Every Markdown file that may be a note, by path, and the folders that could not be read.
        The caller holds the vault. Private folders are not opened, and links and hidden names are
        passed over; nobody is told about them."""
        found: list[Found] = []
        shut: list[Shut] = []
        for folder in FOLDERS.values():
            try:
                with self._folder([folder]) as handle:
                    self._walk(handle, folder, 1, (found, shut))
            except OSError as problem:
                # A layer without a real folder has no notes.
                if problem.errno not in NOT_THERE:
                    shut.append(Shut(folder, _reason(problem)))
        return sorted(found, key=lambda file: file.rel_path), shut

    def _walk(
        self, handle: int, above: str, depth: int, seen: tuple[list[Found], list[Shut]]
    ) -> None:
        found, shut = seen
        with os.scandir(handle) as entries:
            names = [(entry.name, entry.is_dir(follow_symlinks=False)) for entry in entries]
        for name, is_folder in names:
            if _OURS.fullmatch(name) and not is_folder:
                # Whoever wrote it is dead: writers hold the vault alone, and so do we.
                _unlink(name, handle)
            if name.startswith("."):
                continue
            stored = f"{above}/{name}"
            if is_folder:
                if is_private(name):
                    continue
                if depth >= DEPTH_LIMIT:
                    shut.append(Shut(stored, f"only {DEPTH_LIMIT} folders in a row are read"))
                    continue
                try:
                    inner = os.open(name, _FOLDER_FLAGS, dir_fd=handle)
                except OSError as problem:
                    if problem.errno not in NOT_THERE:
                        shut.append(Shut(stored, _reason(problem)))
                    continue
                try:
                    self._walk(inner, stored, depth + 1, seen)
                finally:
                    os.close(inner)
            elif name.casefold().endswith(".md"):
                try:
                    info = os.stat(name, dir_fd=handle, follow_symlinks=False)
                except FileNotFoundError:
                    continue  # intentionally ignored: the file went away
                if stat.S_ISREG(info.st_mode):
                    found.append(
                        Found(stored, unicodedata.normalize("NFC", stored), _print_of(info))
                    )

    def look(self, stored: str) -> Print | None:
        """What the system says about the file now, or None when there is no such file."""
        *folders, name = stored.split("/")
        try:
            with self._folder(folders) as handle:
                info = os.stat(name, dir_fd=handle, follow_symlinks=False)
        except OSError:
            return None
        return _print_of(info) if stat.S_ISREG(info.st_mode) else None

    def read(self, stored: str) -> tuple[bytes, Print]:
        """The bytes of a note file, and what the system said about it before and after we read
        it."""
        return read_below(self.root, stored)

    def create(self, rel_path: str, data: bytes) -> None:
        """Writes a new file, whole or not at all. An existing file is never touched."""
        with self._written(rel_path, data) as (folder, temporary, name):
            try:
                os.link(
                    temporary, name, src_dir_fd=folder, dst_dir_fd=folder, follow_symlinks=False
                )
            except FileExistsError:
                raise MemoryFailure(
                    "ERR_NOTE_EXISTS", "there is a file with this name already"
                ) from None

    def replace(self, stored: str, data: bytes, expected: str) -> None:
        """Replaces a file, when it still has the bytes that the caller read (by their digest)."""
        with self._written(stored, data) as (folder, temporary, name):
            if digest(self.read(stored)[0]) != expected:
                raise MemoryFailure("ERR_NOTE_CHANGED", "somebody changed the file in the meantime")
            os.rename(temporary, name, src_dir_fd=folder, dst_dir_fd=folder)

    @contextmanager
    def _written(self, path: str, data: bytes) -> Iterator[tuple[int, str, str]]:
        *folders, name = path.split("/")
        if len(data) > NOTE_LIMIT:
            raise MemoryFailure("ERR_NOTE_FILE", f"a note has at most {NOTE_LIMIT // 1024} KiB")
        temporary = f"{_TEMPORARY}{secrets.token_hex(8)}"
        try:
            with self._folder(folders, make=True) as folder:
                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
                handle = os.open(temporary, flags, 0o600, dir_fd=folder)
                try:
                    with os.fdopen(handle, "wb") as file:
                        file.write(data)
                        file.flush()
                        _to_the_drive(file.fileno())
                    yield folder, temporary, name
                finally:
                    _unlink(temporary, folder)
                    _to_the_drive(folder)
        except OSError as problem:
            raise MemoryFailure("ERR_NOTE_PATH", _reason(problem)) from None

    def remove(self, stored: str) -> bool:
        """Deletes a file. False when it was not there."""
        *folders, name = stored.split("/")
        try:
            with self._folder(folders) as folder:
                os.unlink(name, dir_fd=folder)
                _to_the_drive(folder)
        except FileNotFoundError:
            return False
        except OSError as problem:
            raise MemoryFailure("ERR_NOTE_PATH", _reason(problem)) from None
        return True


def _to_the_drive(handle: int) -> None:
    """Waits until the drive has the data. On macOS a plain fsync leaves it in the cache of the
    drive."""
    full = getattr(fcntl, "F_FULLFSYNC", None)
    try:
        if full is not None:
            fcntl.fcntl(handle, full)
            return
    except OSError:
        pass  # intentionally ignored: this disk has no such order, and fsync is the next best
    os.fsync(handle)


def _unlink(name: str, folder: int) -> None:
    # It is not there when it was renamed, or when somebody else removed it.
    with suppress(FileNotFoundError):
        os.unlink(name, dir_fd=folder)


def _reason(problem: OSError) -> str:
    if problem.errno in (errno.ELOOP, errno.ENOTDIR):
        return "the path goes through a link or a file"
    return os.strerror(problem.errno) if problem.errno else "the file cannot be reached"
