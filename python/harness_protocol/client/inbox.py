"""The open calls of one connection, their IDs, and the close state. A request is sent here and
waits for its answer; the reader thread (receive.py) delivers the answers. A call that gets no
answer in time is abandoned, never repeated."""

from __future__ import annotations

import contextlib
import itertools
import socket
import threading
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field

from harness_protocol.client.common import ABANDONED_LIMIT, JsonObject
from harness_protocol.client.errors import KernelError, retry_of
from harness_protocol.client.framing import encode_request
from harness_protocol.client.receive import read_loop
from harness_protocol.reader import JsonValue


@dataclass
class Entry:
    method: str
    writes: bool
    done: threading.Event = field(default_factory=threading.Event)
    result: JsonValue = None
    error: KernelError | None = None


class Inbox:
    """The state of one connection, shared by the callers and the reader thread."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self.lock = threading.Lock()
        self.send_lock = threading.Lock()
        self.ids = itertools.count(1)
        self.pending: dict[str, Entry] = {}
        self.abandoned: OrderedDict[str, None] = OrderedDict()
        self.closed_code: str | None = None
        self.closed_message = ""
        self.reader = threading.Thread(
            target=read_loop, args=(self,), name="kernel-reader", daemon=True
        )
        self.reader.start()

    def request(self, method: str, params: JsonObject, deadline_ms: int, writes: bool) -> JsonValue:
        """Sends one call and waits for its answer. A call that gets no answer in time is abandoned,
        not repeated."""
        request_id = f"c{next(self.ids)}"
        entry = Entry(method=method, writes=writes)
        with self.lock:
            if self.closed_code is not None:
                raise KernelError(
                    self.closed_code, self.closed_message, outcome="not_sent", retry="safe"
                )
            self.pending[request_id] = entry
        try:
            line = encode_request(request_id, method, params)
        except KernelError:
            with self.lock:
                self.pending.pop(request_id, None)
            raise
        try:
            with self.send_lock:
                self.sock.sendall(line)
        except OSError:
            self.fail_all(
                lambda failed: KernelError(
                    "ERR_CONNECTION_LOST",
                    "the connection broke while the call was sent",
                    outcome="unknown_outcome",
                    retry=retry_of(failed.writes),
                ),
                "ERR_CONNECTION_LOST",
                "the connection was lost",
            )
        if not entry.done.wait(deadline_ms / 1000):
            with self.lock:
                if self.pending.pop(request_id, None) is not None:
                    self.abandoned[request_id] = None
                    while len(self.abandoned) > ABANDONED_LIMIT:
                        self.abandoned.popitem(last=False)
                    raise KernelError(
                        "ERR_DEADLINE",
                        f"no answer to {method} within {deadline_ms} ms",
                        outcome="unknown_outcome",
                        retry=retry_of(writes),
                    )
            # The reader took the answer just now, so the entry is set at once.
            entry.done.wait()
        if entry.error is not None:
            raise entry.error
        return entry.result

    def violation(self, code: str, message: str) -> None:
        """The kernel broke the protocol: the connection ends, and every open call fails with this
        code."""
        self.fail_all(
            lambda failed: KernelError(
                code, message, outcome="unknown_outcome", retry=retry_of(failed.writes)
            ),
            code,
            message,
        )

    def fail_all(self, make: Callable[[Entry], KernelError], code: str, message: str) -> None:
        """Fails every open call with its own error, refuses later calls with `code`, and stops the
        socket."""
        with self.lock:
            if self.closed_code is None:
                self.closed_code = code
                self.closed_message = message
            failed = list(self.pending.values())
            self.pending.clear()
        for entry in failed:
            entry.error = make(entry)
            entry.done.set()
        with contextlib.suppress(OSError):
            self.sock.shutdown(socket.SHUT_RDWR)
        self.sock.close()
