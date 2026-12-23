"""The journal of a run: one line for each event, and nothing in it can change unnoticed.

Each line names the SHA-256 of the line before it, so a changed, removed or inserted line breaks
the chain. `attempts.head` keeps the number of lines and the hash of the last one, so a cut end is
noticed too. A lock on the folder keeps a second runner out. While a run goes on, the runner knows
every byte it wrote: when an arm changes the journal, the runner notices and writes its own bytes
back.

Somebody who rewrites the journal and its head together is not noticed by this file alone. The
report prints the hash of the last line; compare it with a copy that was kept elsewhere.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import IO, Any

from harness_eval.arena.cleanup import make_way, remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.rights import stands
from harness_eval.graders.workspace import OF_THE_MACHINE

JOURNAL = "attempts.jsonl"
HEAD = "attempts.head"
LOCK = "run.lock"
FIRST = "0" * 64

Line = dict[str, Any]


def _hash(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def write_atomically(path: Path, text: str) -> None:
    """Write a file so that a reader sees the old one or the new one, never a part. What an arm
    put in its place or in the place of the part goes away and is not written through."""
    part = path.with_name(path.name + ".part")
    remove_tree(part)
    make_way(path)
    with part.open("xb") as handle:
        handle.write(text.encode("utf-8"))
        handle.flush()
        os.fsync(handle.fileno())
    part.replace(path)


@contextmanager
def locked(out: Path) -> Iterator[None]:
    """Hold the output folder for this runner. The system frees the lock when the runner ends,
    however it ends."""
    out.mkdir(parents=True, exist_ok=True)
    with _lock_file(out / LOCK) as handle:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ArenaError(
                "ERR_RUN_BUSY", "another runner is working in this output folder"
            ) from error
        yield


def _lock_file(path: Path) -> IO[bytes]:
    """The open lock. An arm of an earlier run may have locked it or put something in its place,
    and then no run could ever begin in this folder again."""
    try:
        return open(path, "ab", opener=_plainly)
    except OSError as error:
        if error.errno in OF_THE_MACHINE:
            raise
    make_way(path)
    if stands(path):
        path.chmod(0o600)
    return open(path, "ab", opener=_plainly)


TOUCHED = "ERR_JOURNAL_TOUCHED: the journal was changed while the program ran; it was put back"


class Journal:
    """The lines of one run. Open it only while the folder is locked."""

    def __init__(self, out: Path) -> None:
        self.path = out / JOURNAL
        self.head_path = out / HEAD
        self.lines: list[Line] = []
        self._raw = b""
        self._last = FIRST
        self._was_replaced = False

    @property
    def own_files(self) -> tuple[Path, ...]:
        """What the runner writes while an arm runs; `restore` watches over these."""
        return (self.path, self.head_path, self.head_path.with_name(HEAD + ".part"))

    @property
    def head(self) -> dict[str, Any]:
        return {"lines": len(self.lines), "sha256": self._last}

    def load(self) -> None:
        """Read and check the journal of an earlier run. Nothing is written when it is refused."""
        raw = self.path.read_bytes() if self.path.exists() else b""
        # A runner that was killed while it wrote leaves a part of a line. It was never complete.
        whole = raw[: raw.rfind(b"\n") + 1]
        hashes = [FIRST]
        for number, body in enumerate(whole.split(b"\n")[:-1], start=1):
            line = _parsed(body, number)
            if line.pop("prev", None) != hashes[-1]:
                raise ArenaError(
                    "ERR_JOURNAL_CHANGED",
                    f"line {number} of the journal does not follow from the line before it: a line "
                    "was changed, removed or added; the results of this folder cannot be used",
                )
            self.lines.append(line)
            hashes.append(_hash(body))
        self._check_head(hashes)
        self._raw = whole
        self._last = hashes[-1]
        if len(whole) != len(raw):
            with self.path.open("r+b") as handle:
                handle.truncate(len(whole))

    def _check_head(self, hashes: list[str]) -> None:
        """The head may be behind by the lines written after it, never ahead of the journal."""
        if not self.head_path.exists():
            if len(hashes) <= 2:  # killed between the first line and the first head
                return
            raise ArenaError("ERR_JOURNAL_CHANGED", f"{HEAD} is missing")
        try:
            head = json.loads(self.head_path.read_bytes())
            lines, last = int(head["lines"]), head["sha256"]
        except (ValueError, KeyError, TypeError) as error:
            raise ArenaError("ERR_JOURNAL_CHANGED", f"{HEAD} is not readable") from error
        if not 0 <= lines < len(hashes) or hashes[lines] != last:
            raise ArenaError(
                "ERR_JOURNAL_CHANGED",
                "the journal is shorter than it was, or its last line was changed; the results of "
                "this folder cannot be used",
            )

    def append(self, event: str, **fields: Any) -> None:
        """Add one line and make sure that it is on the disk."""
        line: Line = {"event": event, **fields}
        text = json.dumps({**line, "prev": self._last}, ensure_ascii=False, sort_keys=True)
        body = text.encode("utf-8")
        try:
            with open(self.path, "ab", opener=_plainly) as handle:
                handle.write(body + b"\n")
                handle.flush()
                os.fsync(handle.fileno())
        except OSError as error:
            if error.errno in OF_THE_MACHINE:
                raise
            # An arm locked the file or put something in its place. We know every byte of it.
            write_atomically(self.path, (self._raw + body + b"\n").decode("utf-8"))
            self._was_replaced = True
        self._raw += body + b"\n"
        self._last = _hash(body)
        self.lines.append(json.loads(text))
        self.lines[-1].pop("prev")
        self._write_head()

    def _write_head(self) -> None:
        write_atomically(self.head_path, json.dumps(self.head, sort_keys=True) + "\n")

    def restore(self) -> bool:
        """True when somebody else changed the journal since the last line. The bytes that this
        runner wrote are put back."""
        expected = json.dumps(self.head, sort_keys=True).encode("utf-8") + b"\n"
        replaced, self._was_replaced = self._was_replaced, False
        if _content(self.path) == self._raw and _content(self.head_path) == expected:
            return replaced
        folder = self.path.parent
        if folder.is_symlink() or not folder.is_dir():  # the whole folder was replaced or removed
            folder.unlink(missing_ok=True)
            folder.mkdir(parents=True)
        write_atomically(self.path, self._raw.decode("utf-8"))
        self._write_head()
        return True


def _plainly(path: str, flags: int) -> int:
    """Open a file, but no link and no pipe: a pipe would let the runner wait for ever."""
    return os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o644)


def _content(path: Path) -> bytes | None:
    """The bytes of a file, or None when it is no plain file or nobody may read it."""
    try:
        return None if path.is_symlink() or not path.is_file() else path.read_bytes()
    except OSError:
        return None


def _parsed(body: bytes, number: int) -> Line:
    try:
        value = json.loads(body)
    except (ValueError, RecursionError) as error:
        raise ArenaError(
            "ERR_JOURNAL_CORRUPT", f"line {number} of the journal is not JSON"
        ) from error
    if not isinstance(value, dict):
        raise ArenaError("ERR_JOURNAL_CORRUPT", f"line {number} of the journal is not an object")
    return value
