"""The open calls of one connection, their IDs, and the close state. A request is sent here and
waits for its answer; the reader thread (receive.py) delivers the answers. A call that gets no
answer in time is abandoned, never repeated."""

from __future__ import annotations

import contextlib
import itertools
import socket
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field

from harness_protocol.client.common import ABANDONED_LIMIT, JsonObject
from harness_protocol.client.errors import KernelError, retry_of
from harness_protocol.client.framing import encode_request
from harness_protocol.client.receive import read_loop
from harness_protocol.reader import JsonValue

# The reader waits in steps of this length. It is long, because a close wakes the reader at once.
READ_WAIT_S = 3600.0
# How long a close waits for that. It takes less than a millisecond.
READER_END_S = 5.0


@dataclass
class Entry:
    method: str
    repeat: str
    done: threading.Event = field(default_factory=threading.Event)
    result: JsonValue = None
    error: KernelError | None = None


class Inbox:
    """The state of one connection, shared by the callers and the reader thread."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        # The reader has a descriptor of its own: a write can then have a time limit, and the reader
        # never waits on a number that a close gave free for another file.
        sock.settimeout(READ_WAIT_S)
        self.receiver = sock.dup()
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

    def request(self, method: str, params: JsonObject, deadline_ms: int, repeat: str) -> JsonValue:
        """Sends one call and waits for its answer. A call that gets no answer in time is abandoned,
        not repeated."""
        until = time.monotonic() + deadline_ms / 1000
        request_id = f"c{next(self.ids)}"
        entry = Entry(method=method, repeat=repeat)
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
            self._send_line(line, until)
        except KernelError:
            with self.lock:
                self.pending.pop(request_id, None)
            raise
        except TimeoutError:
            # A part of the line may be on the wire, so nothing can follow it on this connection.
            with self.lock:
                self.pending.pop(request_id, None)
            self.fail_all(
                lambda failed: KernelError(
                    "ERR_CONNECTION_LOST",
                    "the connection was closed: the kernel does not read",
                    outcome="unknown_outcome",
                    retry=retry_of(failed.repeat),
                ),
                "ERR_CONNECTION_LOST",
                "the connection was lost",
            )
            raise KernelError(
                "ERR_DEADLINE",
                f"{method} was not sent whole within {deadline_ms} ms",
                outcome="unknown_outcome",
                retry=retry_of(repeat),
            ) from None
        except OSError:
            # The kernel has closed the connection, and its last words may still lie here: one with
            # no place for a client says so and closes before it reads a word. They count first.
            self.reader.join(max(0.0, min(READER_END_S, until - time.monotonic())))
            self.fail_all(
                lambda failed: KernelError(
                    "ERR_CONNECTION_LOST",
                    "the connection broke while the call was sent",
                    outcome="unknown_outcome",
                    retry=retry_of(failed.repeat),
                ),
                "ERR_CONNECTION_LOST",
                "the connection was lost",
            )
        if not entry.done.wait(max(0.0, until - time.monotonic())):
            with self.lock:
                if self.pending.pop(request_id, None) is not None:
                    self.abandoned[request_id] = None
                    while len(self.abandoned) > ABANDONED_LIMIT:
                        self.abandoned.popitem(last=False)
                    raise KernelError(
                        "ERR_DEADLINE",
                        f"no answer to {method} within {deadline_ms} ms",
                        outcome="unknown_outcome",
                        retry=retry_of(repeat),
                    )
            # The reader took the answer just now, so the entry is set at once.
            entry.done.wait()
        if entry.error is not None:
            raise entry.error
        return entry.result

    def _send_line(self, line: bytes, until: float) -> None:
        """Writes one line. A kernel that does not read must not hold the caller past its deadline:
        then the write raises TimeoutError."""
        if not self.send_lock.acquire(timeout=max(0.001, until - time.monotonic())):
            raise KernelError(
                "ERR_DEADLINE",
                "another call held the connection until the deadline",
                outcome="not_sent",
                retry="safe",
            )
        try:
            self.sock.settimeout(max(0.001, until - time.monotonic()))
            self.sock.sendall(line)
        finally:
            self.send_lock.release()

    def violation(self, code: str, message: str) -> None:
        """The kernel broke the protocol: the connection ends, and every open call fails with this
        code."""
        self.fail_all(
            lambda failed: KernelError(
                code, message, outcome="unknown_outcome", retry=retry_of(failed.repeat)
            ),
            code,
            message,
        )

    def fail_all(self, make: Callable[[Entry], KernelError], code: str, message: str) -> None:
        """Fails every open call with its own error, refuses later calls with `code`, and stops the
        socket. The reader has ended when this returns: a thread that wakes while the program ends
        can crash Python 3.12."""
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
        if threading.current_thread() is not self.reader:
            self.reader.join(READER_END_S)
