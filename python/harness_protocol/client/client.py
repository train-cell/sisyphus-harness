"""The Python client of the kernel (plan H1, Appendix B and C; decision 0002). It opens the
socket, makes the handshake and sends typed calls. Every call is checked before it is sent and
its answer before it is returned. The client never repeats a call by itself: a call that gets
no answer in time is abandoned."""

from __future__ import annotations

import hashlib
import os
import re
import socket
from pathlib import Path
from typing import Final

from harness_protocol.client.common import (
    BLOB_RANGE_BYTES,
    CAPABILITIES,
    CLIENT_NAME,
    CLIENT_VERSION,
    DEFAULT_CALL_MS,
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


class KernelClient:
    """A connection to the kernel. Use it as a context manager, or call close()."""

    def __init__(self, sock: socket.socket) -> None:
        self._handshake_reply: JsonObject = {}
        self._inbox = Inbox(sock)

    @classmethod
    def connect(
        cls,
        app_home: str | os.PathLike[str],
        principal: Principal,
        *,
        deadline_ms: int = DEFAULT_CONNECT_MS,
    ) -> KernelClient:
        """Connects as the owner, the system or anonymously. The token file is read here, never
        printed."""
        socket_path = str(Path(app_home) / "run" / "kernel.sock")
        assert_socket_path(socket_path)
        token = None if principal == "anonymous" else read_token(app_home, f"{principal}.token")
        return cls._open(socket_path, token, deadline_ms)

    @classmethod
    def connect_with(
        cls,
        socket_path: str | os.PathLike[str],
        token: Token | None,
        *,
        deadline_ms: int = DEFAULT_CONNECT_MS,
    ) -> KernelClient:
        """Connects with a token that the caller holds."""
        return cls._open(str(socket_path), token, deadline_ms)

    @classmethod
    def _open(cls, socket_path: str, token: Token | None, deadline_ms: int) -> KernelClient:
        assert_socket_path(socket_path)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(deadline_ms / 1000)
        try:
            sock.connect(socket_path)
        except (FileNotFoundError, ConnectionRefusedError):
            sock.close()
            raise KernelError(
                "ERR_KERNEL_NOT_RUNNING",
                "no kernel listens on this socket",
                outcome="not_sent",
                retry="safe",
            ) from None
        except TimeoutError:
            sock.close()
            raise KernelError(
                "ERR_DEADLINE",
                f"the connection was not made within {deadline_ms} ms",
                outcome="not_sent",
            ) from None
        except OSError:
            sock.close()
            raise KernelError(
                "ERR_CONNECT", "the socket could not be opened", outcome="not_sent"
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
        raw = self._request("kernel.handshake", params, deadline_ms, writes=False)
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
        self._inbox.fail_all(
            lambda entry: KernelError(
                "ERR_CLOSED",
                "the client was closed",
                outcome="unknown_outcome",
                retry=retry_of(entry.writes),
            ),
            "ERR_CLOSED",
            "the client was closed",
        )

    def call(
        self,
        method: str,
        params: JsonObject | None = None,
        *,
        deadline_ms: int = DEFAULT_CALL_MS,
        resolve_large_answer_project: str | None = None,
    ) -> JsonObject:
        """Calls a method of the table. Parameters are checked first; the answer is checked before
        it is returned."""
        spec = METHODS.get(method)
        if spec is None:
            raise KernelError(
                "ERR_UNKNOWN_METHOD", f"{method} is not in the method table", outcome="not_sent"
            )
        body: JsonObject = {} if params is None else params
        try:
            spec.params(body)
        except ContractError as problem:
            raise KernelError(
                problem.code.value,
                f"the parameters of {method} are refused: {problem.message}",
                outcome="not_sent",
                details={"path": problem.path},
            ) from None
        try:
            raw = self._request(method, body, deadline_ms, spec.writes)
        except KernelError as failure:
            if failure.code == "ERR_REPLY_TOO_LARGE" and resolve_large_answer_project is not None:
                return self._read_large(method, failure, resolve_large_answer_project)
            raise
        return self._checked(method, spec, raw)

    def _checked(self, method: str, spec: Method, raw: JsonValue) -> JsonObject:
        try:
            spec.result(raw)
        except ContractError as problem:
            raise KernelError(
                "ERR_ANSWER_INVALID",
                f"the answer of {method} does not have its contract type ({problem.code.value})",
                outcome="answered",
            ) from None
        if not isinstance(raw, dict):
            raise KernelError(
                "ERR_ANSWER_INVALID", f"the answer of {method} is not an object", outcome="answered"
            )
        return raw

    def _read_large(self, method: str, failure: KernelError, project_id: str) -> JsonObject:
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

    def _request(
        self, method: str, params: JsonObject, deadline_ms: int, writes: bool
    ) -> JsonValue:
        """Sends one call and waits for its answer. A call that gets no answer in time is abandoned,
        not repeated."""
        return self._inbox.request(method, params, deadline_ms, writes)
