"""The Python client of the kernel (plan H1, Appendix B and C; decision 0002). It opens the
socket, makes the handshake and sends typed calls. Every call is checked before it is sent and
its answer before it is returned. A call is sent again only when it repeats (a write with a
command_id or a key) and its connection was lost before the kernel answered, until its deadline;
nothing else is repeated (packages/protocol/README.md)."""

from __future__ import annotations

import errno
import hashlib
import os
import random
import re
import socket
import threading
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, Final

from harness_protocol.client.common import (
    BLOB_RANGE_BYTES,
    CAPABILITIES,
    CLIENT_NAME,
    CLIENT_VERSION,
    DEFAULT_CONNECT_MS,
    JsonObject,
    Principal,
)
from harness_protocol.client.errors import KernelError, corrupt, retry_of
from harness_protocol.client.inbox import Inbox
from harness_protocol.client.methods import METHODS, Method, named
from harness_protocol.client.socket_path import assert_socket_path
from harness_protocol.client.token import Token, read_token
from harness_protocol.errors import ContractError
from harness_protocol.reader import JsonValue, parse_strict
from harness_protocol.validate import validate
from harness_protocol.version import PROTOCOL_VERSION

_DIGEST: Final[re.Pattern[str]] = re.compile(r"[0-9a-f]{64}")
# Connection failures before an answer: the call may have reached the kernel, or it never did. The
# same list as packages/protocol/src/client/client.ts.
_LOST_CODES: Final[frozenset[str]] = frozenset(
    {"ERR_CONNECTION_LOST", "ERR_PROTOCOL", "ERR_CONNECT", "ERR_KERNEL_NOT_RUNNING"}
)
# The waits between the attempts of a repeated call, in milliseconds. The last one repeats.
_BACKOFF_MS: Final[tuple[int, ...]] = (25, 50, 100, 200, 400, 800)
# So many tokens of a file are tried for one connection. A kernel that starts more often than that
# has another problem.
_TOKEN_ATTEMPTS: Final = 5
# The pauses of a client that finds no place at the kernel: the first one, and the longest one.
_FIRST_PAUSE_S: Final = 0.02
_LONGEST_PAUSE_S: Final = 0.25
# So often in a row the system may refuse one client before the kernel counts as gone.
_MOST_REFUSED: Final = 5
# What the system says when its queue is full: the same as for a socket that nobody has, and on
# Linux a word of its own.
_REFUSALS: Final = ("ECONNREFUSED", "EAGAIN")


class KernelClient:
    """A connection to the kernel. Use it as a context manager, or call close()."""

    def __init__(self, sock: socket.socket) -> None:
        self._handshake_reply: JsonObject = {}
        self._inbox = Inbox(sock)
        # Opens a new connection with the same handshake, after a lost one (set by connect).
        self._opener: Callable[[int], KernelClient] | None = None
        self._user_closed = False
        # Set by ERR_STALE_LEASE: the client stops, and never connects again by itself.
        self._stale: KernelError | None = None
        self._reconnect_lock = threading.Lock()

    @classmethod
    def connect(
        cls,
        app_home: str | os.PathLike[str],
        principal: Principal,
        *,
        deadline_ms: int = DEFAULT_CONNECT_MS,
    ) -> KernelClient:
        """Connects as the owner, the system or anonymously. The token file is read again for each
        connection, so a connection made again after a loss uses the token in the file now."""
        socket_path = str(Path(app_home) / "run" / "kernel.sock")
        assert_socket_path(socket_path)

        def opener(deadline: int, most_refused: int = 0) -> KernelClient:
            if principal == "anonymous":
                return cls._open(socket_path, None, deadline, most_refused)
            return cls._open_with_file(app_home, principal, socket_path, deadline, most_refused)

        client = opener(deadline_ms, _MOST_REFUSED)
        client._opener = opener
        return client

    @classmethod
    def _open_with_file(
        cls,
        app_home: str | os.PathLike[str],
        principal: str,
        socket_path: str,
        deadline_ms: int,
        most_refused: int,
    ) -> KernelClient:
        """A kernel makes new tokens at every start, so one that started after the file was read
        refuses the old token. Then the file has another one, and the client connects with that.
        The refused token is not tried again."""
        until = time.monotonic() + deadline_ms / 1000
        name = f"{principal}.token"
        token = read_token(app_home, name)
        for _ in range(_TOKEN_ATTEMPTS - 1):
            try:
                return cls._open(socket_path, token, max(1, _ms_until(until)), most_refused)
            except KernelError as refusal:
                if refusal.code != "ERR_UNAUTHENTICATED":
                    raise
                now = read_token(app_home, name)
                if now.reveal() == token.reveal():
                    raise
                token = now
        return cls._open(socket_path, token, max(1, _ms_until(until)), most_refused)

    @classmethod
    def connect_with(
        cls,
        socket_path: str | os.PathLike[str],
        token: Token | None,
        *,
        deadline_ms: int = DEFAULT_CONNECT_MS,
    ) -> KernelClient:
        """Connects with a token that the caller holds."""

        def opener(deadline: int, most_refused: int = 0) -> KernelClient:
            return cls._open(str(socket_path), token, deadline, most_refused)

        client = opener(deadline_ms, _MOST_REFUSED)
        client._opener = opener
        return client

    @classmethod
    def _open(
        cls, socket_path: str, token: Token | None, deadline_ms: int, most_refused: int
    ) -> KernelClient:
        """A kernel with as many clients as it takes refuses one more before it reads a word of it.
        A run holds nine as long as it works, so a few dozen runs are enough for that. So the
        client asks again until its time for connecting is over. The pauses grow and are never the
        same for two clients, so not all come back at once.

        When many come in one moment the system refuses the ones for whom its queue has no place,
        with the same word as for a socket that a killed kernel has left behind. So the first
        connection of a client tries `most_refused` times more after such a refusal. A socket that
        is not there is told at once, and so is a refusal after a lost connection: then the kernel
        has most likely died, and a call has only its own time."""
        until = time.monotonic() + deadline_ms / 1000
        longest = _FIRST_PAUSE_S
        refusal: KernelError | None = None
        refused = 0
        while True:
            try:
                return cls._open_once(socket_path, token, max(1, _ms_until(until)))
            except KernelError as failure:
                # The time can end in the middle of a try. The reason is then what the kernel has
                # said before.
                if failure.code == "ERR_DEADLINE" and refusal is not None:
                    raise refusal from None
                pause = longest * random.uniform(0.5, 1)
                is_full = failure.code == "ERR_TOO_MANY_CLIENTS"
                is_refused = failure.details.get("errno") in _REFUSALS
                # Any other answer comes from a kernel that lives.
                refused = refused + 1 if is_refused else 0
                may_go_on = is_full or (is_refused and refused <= most_refused)
                if not may_go_on or time.monotonic() + pause >= until:
                    raise
                refusal = failure if is_full else refusal
            time.sleep(pause)
            longest = min(2 * longest, _LONGEST_PAUSE_S)

    @classmethod
    def _open_once(cls, socket_path: str, token: Token | None, deadline_ms: int) -> KernelClient:
        assert_socket_path(socket_path)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(deadline_ms / 1000)
        try:
            sock.connect(socket_path)
        except (FileNotFoundError, ConnectionRefusedError) as failure:
            sock.close()
            is_refused = isinstance(failure, ConnectionRefusedError)
            raise KernelError(
                "ERR_KERNEL_NOT_RUNNING",
                "no kernel listens on this socket",
                outcome="not_sent",
                retry="safe",
                details={"errno": "ECONNREFUSED" if is_refused else "ENOENT"},
            ) from None
        except TimeoutError:
            sock.close()
            raise KernelError(
                "ERR_DEADLINE",
                f"the connection was not made within {deadline_ms} ms",
                outcome="not_sent",
            ) from None
        except OSError as failure:
            sock.close()
            raise KernelError(
                "ERR_CONNECT",
                "the socket could not be opened",
                outcome="not_sent",
                details={"errno": errno.errorcode.get(failure.errno or 0, "unknown")},
            ) from None
        sock.settimeout(None)
        client = cls(sock)
        try:
            client._make_handshake(token, deadline_ms)
        except BaseException:
            client.close()
            raise
        return client

    def _make_handshake(self, token: Token | None, deadline_ms: int) -> None:
        params: JsonObject = {
            "protocol": {"major": PROTOCOL_VERSION.major, "minor": PROTOCOL_VERSION.minor},
            "client_name": CLIENT_NAME,
            "client_version": CLIENT_VERSION,
            "capabilities": list(CAPABILITIES),
        }
        if token is not None:
            params["session_token"] = token.reveal()
        raw = self._request("kernel.handshake", params, deadline_ms, repeat="same_key")
        try:
            named("HandshakeReply")(raw)
        except ContractError as problem:
            raise KernelError(
                "ERR_ANSWER_INVALID",
                f"the handshake answer does not have its contract type ({problem.code.value})",
                outcome="answered",
            ) from None
        if not isinstance(raw, dict):
            raise KernelError(
                "ERR_ANSWER_INVALID", "the handshake answer is not an object", outcome="answered"
            )
        major = raw["protocol"]
        server_major = major.get("major") if isinstance(major, dict) else None
        if server_major != PROTOCOL_VERSION.major:
            raise KernelError(
                "ERR_PROTOCOL_VERSION",
                f"this client speaks protocol {PROTOCOL_VERSION.major}, "
                f"the kernel speaks {server_major}",
                outcome="answered",
                details={"client_major": PROTOCOL_VERSION.major, "server_major": server_major},
            )
        self._handshake_reply = raw

    @property
    def server_version(self) -> str:
        return str(self._handshake_reply.get("server_version"))

    @property
    def instance_id(self) -> str:
        return str(self._handshake_reply.get("instance_id"))

    @property
    def capabilities(self) -> list[str]:
        caps = self._handshake_reply.get("capabilities")
        return [str(item) for item in caps] if isinstance(caps, list) else []

    def __enter__(self) -> KernelClient:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        """Ends the connection. Open calls fail with unknown_outcome; later calls are refused."""
        self._user_closed = True
        self._inbox.fail_all(
            lambda entry: KernelError(
                "ERR_CLOSED",
                "the client was closed",
                outcome="unknown_outcome",
                retry=retry_of(entry.repeat),
            ),
            "ERR_CLOSED",
            "the client was closed",
        )

    def call(
        self,
        method: str,
        params: JsonObject | None = None,
        *,
        deadline_ms: int | None = None,
        resolve_large_answer_project: str | None = None,
    ) -> Any:
        """Calls a method of the table and returns the JSON value of its answer type: an object for
        most methods, a list, text or None for the others. Parameters are checked first; the answer
        is checked before it is returned. A write that takes a command_id gets one when the caller
        gives none; a lost connection sends the same command with the same ID again, until the
        deadline. Without a deadline it is the one of the method."""
        self._refuse_if_stopped()
        spec = METHODS.get(method)
        if spec is None:
            raise KernelError(
                "ERR_UNKNOWN_METHOD", f"{method} is not in the method table", outcome="not_sent"
            )
        body: JsonObject = {} if params is None else params
        if spec.repeat == "command_id" and "command_id" not in body:
            body = {**body, "command_id": str(uuid.uuid4())}
        try:
            spec.params(body)
        except ContractError as problem:
            raise KernelError(
                problem.code.value,
                f"the parameters of {method} are refused: {problem.message}",
                outcome="not_sent",
                details={"path": problem.path},
            ) from None
        budget_ms = spec.deadline_ms if deadline_ms is None else deadline_ms
        return self._send(method, spec, body, budget_ms, resolve_large_answer_project)

    def _send(
        self,
        method: str,
        spec: Method,
        body: JsonObject,
        deadline_ms: int,
        resolve_project: str | None,
    ) -> JsonValue:
        """Sends a call until it is answered, or until it may not be sent again. Only a write that
        repeats (command_id or same_key) is sent again, after a lost connection and while the
        deadline has time left. A failure after an attempt that may have reached the kernel keeps
        its outcome unknown."""
        until = time.monotonic() + deadline_ms / 1000
        may_have_reached = False
        attempt = 0
        while True:
            remaining = _ms_until(until)
            try:
                if self._inbox.closed_code is not None:
                    self._reconnect(until)
                raw = self._request(method, body, max(1, _ms_until(until)), spec.repeat)
            except KernelError as failure:
                if failure.code == "ERR_STALE_LEASE":
                    self._stop(failure)
                    raise
                if failure.code == "ERR_REPLY_TOO_LARGE" and resolve_project is not None:
                    return self._read_large(method, failure, resolve_project)
                if not _repeats_after(spec.repeat, failure, remaining):
                    if may_have_reached:
                        raise _outcome_unknown(failure) from None
                    raise
                may_have_reached = may_have_reached or failure.outcome == "unknown_outcome"
                wait_ms = min(remaining, _BACKOFF_MS[min(attempt, len(_BACKOFF_MS) - 1)])
                time.sleep(wait_ms / 1000)
                attempt += 1
                continue
            return self._checked(method, spec, raw)

    def _refuse_if_stopped(self) -> None:
        """Refuses a call after ERR_STALE_LEASE, before anything is sent."""
        if self._stale is not None:
            raise KernelError(
                "ERR_STALE_LEASE",
                "this client stopped after ERR_STALE_LEASE; connect again",
                outcome="not_sent",
            )

    def _stop(self, failure: KernelError) -> None:
        """Stops the client after ERR_STALE_LEASE: the connection is closed and never made again."""
        self._stale = failure
        self._inbox.fail_all(
            lambda entry: KernelError(
                "ERR_CLOSED",
                "the client stopped after ERR_STALE_LEASE",
                outcome="unknown_outcome",
                retry=retry_of(entry.repeat),
            ),
            "ERR_CLOSED",
            "the client stopped after ERR_STALE_LEASE",
        )

    def _refuse_if_ended(self) -> None:
        """Refuses to connect again after close() or ERR_STALE_LEASE."""
        self._refuse_if_stopped()
        if self._user_closed:
            raise KernelError("ERR_CLOSED", "the client was closed", outcome="not_sent")

    def _reconnect(self, until: float) -> None:
        """Opens a new connection after a lost one, with the same handshake. Calls that wait for it
        share the one attempt, and none waits past its own deadline."""
        if not self._reconnect_lock.acquire(timeout=max(0.001, _ms_until(until) / 1000)):
            raise KernelError(
                "ERR_DEADLINE",
                "the connection was not made again in time",
                outcome="not_sent",
                retry="safe",
            )
        try:
            self._refuse_if_ended()
            if self._inbox.closed_code is None:
                return
            if self._opener is None:
                raise KernelError(
                    "ERR_CLOSED", "this client has no way to connect again", outcome="not_sent"
                )
            fresh = self._opener(max(1, _ms_until(until)))
            self._inbox = fresh._inbox
            self._handshake_reply = fresh._handshake_reply
            try:
                # The client may have ended while the connection was made: then it must not stay.
                self._refuse_if_ended()
            except KernelError:
                fresh.close()
                raise
        finally:
            self._reconnect_lock.release()

    def _checked(self, method: str, spec: Method, raw: JsonValue) -> JsonValue:
        try:
            spec.result(raw)
        except ContractError as problem:
            raise KernelError(
                "ERR_ANSWER_INVALID",
                f"the answer of {method} does not have its contract type ({problem.code.value})",
                outcome="answered",
            ) from None
        return raw

    def _read_large(self, method: str, failure: KernelError, project_id: str) -> JsonValue:
        """Reads an answer too large for one line from its blob, in ranges, and checks the whole
        against its digest."""
        digest = failure.details.get("sha256")
        size = failure.details.get("size")
        if not isinstance(digest, str) or _DIGEST.fullmatch(digest) is None:
            raise KernelError(
                "ERR_ANSWER_INVALID", "the failure names no usable blob", outcome="answered"
            )
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            raise KernelError(
                "ERR_ANSWER_INVALID", "the failure names no usable blob size", outcome="answered"
            )
        parts: list[bytes] = []
        for offset in range(0, size, BLOB_RANGE_BYTES):
            length = min(BLOB_RANGE_BYTES, size - offset)
            page = self.call(
                "store.get_blob",
                {"project_id": project_id, "sha256": digest, "offset": offset, "length": length},
            )
            try:
                data = bytes.fromhex(str(page["data_hex"]))
            except ValueError:
                raise corrupt("a range is not hexadecimal") from None
            if (
                page["sha256"] != digest
                or page["total"] != size
                or page["offset"] != offset
                or len(data) != length
            ):
                raise corrupt("a range does not match the range that was asked for")
            parts.append(data)
        whole = b"".join(parts)
        if hashlib.sha256(whole).hexdigest() != digest:
            raise corrupt("the blob does not match its digest")
        try:
            envelope = parse_strict(whole.decode("utf-8"), max_bytes=len(whole))
        except (ContractError, UnicodeDecodeError):
            raise KernelError(
                "ERR_ANSWER_INVALID", "the stored answer is not strict JSON", outcome="answered"
            ) from None
        if validate("RpcSuccess", envelope) is not None or not isinstance(envelope, dict):
            raise KernelError(
                "ERR_ANSWER_INVALID", "the stored answer is not an answer", outcome="answered"
            )
        return self._checked(method, METHODS[method], envelope["result"])

    def _request(self, method: str, params: JsonObject, deadline_ms: int, repeat: str) -> JsonValue:
        """Sends one call and waits for its answer. A call that gets no answer in time is abandoned,
        not repeated."""
        return self._inbox.request(method, params, deadline_ms, repeat)


def _ms_until(until: float) -> int:
    """The milliseconds that are left until a time of the monotonic clock."""
    return int((until - time.monotonic()) * 1000)


def _repeats_after(repeat: str, failure: KernelError, remaining_ms: int) -> bool:
    """Whether a failed call is sent again: only a write that repeats, after a lost connection,
    while the deadline has time left. A kernel answer is never repeated, and neither is a
    not_safe write."""
    if repeat not in ("command_id", "same_key"):
        return False
    return failure.code in _LOST_CODES and remaining_ms > 0


def _outcome_unknown(failure: KernelError) -> KernelError:
    """The error of a call that was sent before, and then could not be sent again: the kernel may
    have acted on the first attempt, so the outcome is unknown."""
    if failure.outcome != "not_sent":
        return failure
    return KernelError(
        failure.code,
        failure.message,
        outcome="unknown_outcome",
        retry="safe",
        details=failure.details,
    )
