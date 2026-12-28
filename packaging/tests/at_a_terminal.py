"""A person at a terminal, for a program that asks: a real pseudo terminal of the system."""

from __future__ import annotations

import fcntl
import os
import re
import select
import struct
import subprocess
import termios
import time
from pathlib import Path
from types import TracebackType

SIGNS = re.compile(r"\x1b\[[0-9;?<>=]*[A-Za-z]|\x1b[()][A-Z0-9]|\x1b\][^\x07]*\x07|\x1b[=>78]")
WAIT_S = 120


class AtATerminal:
    def __init__(self, command: list[str], environment: dict[str, str], folder: Path) -> None:
        self.shown = ""
        self._person, terminal = os.openpty()
        fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
        self.program = subprocess.Popen(
            command,
            stdin=terminal,
            stdout=terminal,
            stderr=terminal,
            env={**environment, "TERM": "xterm-256color"},
            cwd=folder,
            start_new_session=True,
        )
        os.close(terminal)

    def __enter__(self) -> AtATerminal:
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        if self.program.poll() is None:
            self.program.kill()
        self.program.wait(timeout=WAIT_S)
        os.close(self._person)

    def reads(self, words: str) -> None:
        """Waits until these words are on the screen."""
        until = time.monotonic() + WAIT_S
        while words not in self.shown:
            assert time.monotonic() < until, f"{words!r} did not come: {self.shown[-1500:]}"
            assert self._read(), f"it ended before {words!r}: {self.shown[-1500:]}"

    def types(self, text: str) -> None:
        os.write(self._person, text.encode("utf-8"))

    def ends(self) -> int:
        """Reads to the end, and gives the exit code."""
        until = time.monotonic() + WAIT_S
        while self._read():
            assert time.monotonic() < until, f"it does not end: {self.shown[-1500:]}"
        return self.program.wait(timeout=WAIT_S)

    def _read(self) -> bool:
        ready, _, _ = select.select([self._person], [], [], 0.2)
        if not ready:
            return self.program.poll() is None
        try:
            found = os.read(self._person, 65536)
        except OSError:
            return False
        self.shown += SIGNS.sub("", found.decode("utf-8", errors="replace"))
        return found != b""
