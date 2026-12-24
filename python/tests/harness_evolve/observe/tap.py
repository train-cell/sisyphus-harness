"""A wire between a program and the kernel. The program and the kernel are the real ones, and every
line goes through as it is: the test reads along. It can also hold one line back, so that it knows
the moment at which it stops the program or lets another one go first."""

from __future__ import annotations

import json
import shutil
import socket
import threading
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any, Literal

from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import make_home

Json = dict[str, Any]
# Whether the question is held back, or the answer to it.
Side = Literal["question", "answer"]


class Tap:
    """`home` is what a program is given as its app home. Only the way to the kernel is in it."""

    def __init__(self, real: Path) -> None:
        self.home = make_home()
        self._kernel = real / "run" / "kernel.sock"
        run = self.home / "run"
        run.mkdir(mode=0o700)
        shutil.copy2(real / "run" / "system.token", run / "system.token")
        self._listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._listener.bind(str(run / "kernel.sock"))
        self._listener.listen()
        self.methods: list[str] = []
        # Everything that went through, in both directions.
        self.lines: list[bytes] = []
        self._hold: tuple[str, Side] | None = None
        self._held_id: object = None
        self._instead: dict[str, Json] = {}
        self._reached = threading.Event()
        self._goes_on = threading.Event()
        threading.Thread(target=self._accept, daemon=True).start()

    def hold(self, method: str, side: Side) -> None:
        """The first line of this kind waits until `let_go`."""
        self._hold = (method, side)

    def wait_until_held(self) -> None:
        assert self._reached.wait(PATIENCE_S), "the program never asked"

    def let_go(self) -> None:
        self._goes_on.set()

    def answer_instead(self, method: str, result: Json) -> None:
        """The kernel is not asked. Whoever uses this says why it stands in for the kernel."""
        self._instead[method] = result

    def close(self) -> None:
        self._goes_on.set()
        self._listener.close()

    @property
    def text(self) -> str:
        """What went through, with every letter written as such."""
        lines = [json.loads(line) for line in self.lines]
        return json.dumps(lines, ensure_ascii=False)

    def _accept(self) -> None:
        # The listener is closed at the end of the test.
        with suppress(OSError):
            while True:
                program, _ = self._listener.accept()
                kernel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                kernel.connect(str(self._kernel))
                for side, source, target in (
                    ("question", program, kernel),
                    ("answer", kernel, program),
                ):
                    given = (side, source, target)
                    threading.Thread(target=self._carry, args=given, daemon=True).start()

    def _carry(self, side: Side, source: socket.socket, target: socket.socket) -> None:
        # Either end can be gone: a killed program, or a kernel that stops.
        with suppress(OSError), source.makefile("rb") as lines:
            for line in lines:
                self.lines.append(line)
                message = json.loads(line)
                method = message.get("method")
                if side == "question":
                    self.methods.append(method)
                    if (result := self._instead.get(method)) is not None:
                        reply = {"jsonrpc": "2.0", "id": message["id"], "result": result}
                        source.sendall(json.dumps(reply).encode() + b"\n")
                        continue
                    if self._hold is not None and method == self._hold[0]:
                        self._held_id, wanted = message["id"], self._hold[1]
                        self._hold = None
                        if wanted == "question":
                            self._held_id = None
                            self._wait()
                elif self._held_id is not None and message.get("id") == self._held_id:
                    self._held_id = None
                    self._wait()
                target.sendall(line)
        with suppress(OSError):
            target.shutdown(socket.SHUT_WR)

    def _wait(self) -> None:
        self._reached.set()
        self._goes_on.wait(PATIENCE_S)


@contextmanager
def a_tap(real: Path) -> Iterator[Tap]:
    tap = Tap(real)
    try:
        yield tap
    finally:
        tap.close()
