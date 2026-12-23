"""The output of a program, read from a pipe while the program runs.

A file that the program has open could also be changed by it, or by a tool that it starts: the
tokens of a model call could become fewer after they were printed. Of a pipe the program has only
the end into which it writes. What we have read is ours, and it is kept in memory.

A copy goes to a file as it comes, for the case that the runner is killed. Nothing counts that copy
as a result.
"""

from __future__ import annotations

import errno
import os
import selectors
import threading
from pathlib import Path
from typing import IO

CHUNK = 1 << 16
LOOK_S = 0.1


def start(thread: threading.Thread) -> None:
    """Python calls it a RuntimeError when the system has no thread left. It is a shortage."""
    try:
        thread.start()
    except RuntimeError as error:
        raise OSError(errno.EAGAIN, str(error)) from error


class Stream:
    """Reads one pipe to its end in a thread of its own and keeps the first `limit` bytes."""

    def __init__(self, source: IO[bytes], limit: int, copy: Path | None) -> None:
        self._source = source
        self._limit = limit
        self._copy = None if copy is None else copy.open("wb", buffering=0)
        self._kept = bytearray()
        self._total = 0
        self._leave = threading.Event()
        # The system gives both ends of a pipe a number. A list of open files shows it.
        self.number = os.fstat(source.fileno()).st_ino
        self._thread = threading.Thread(target=self._read, daemon=True)
        start(self._thread)

    @property
    def exceeded(self) -> bool:
        return self._total > self._limit

    @property
    def content(self) -> bytes:
        return bytes(self._kept)

    def _read(self) -> None:
        with selectors.DefaultSelector() as selector:
            selector.register(self._source, selectors.EVENT_READ)
            while not self._leave.is_set():
                if not selector.select(LOOK_S):
                    continue
                block = os.read(self._source.fileno(), CHUNK)
                if not block:
                    return
                self._total += len(block)
                self._keep(block[: max(0, self._limit - len(self._kept))])

    def _keep(self, block: bytes) -> None:
        self._kept += block
        if self._copy is None:
            return
        try:
            self._copy.write(block)
        except OSError:
            # intentionally ignored: the copy is only for a runner that dies; the output is here
            self._copy.close()
            self._copy = None

    def ended(self, wait_s: float) -> bool:
        """Whether the end was reached: nobody has the other end of the pipe any more."""
        self._thread.join(wait_s)
        return not self._thread.is_alive()

    def close(self) -> None:
        self._leave.set()
        self._thread.join()
        self._source.close()
        if self._copy is not None:
            self._copy.close()
