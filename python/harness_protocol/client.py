"""The Python kernel client (plan H1, Appendix B; decision 0002). It is blocking and small. It
opens the socket, makes the handshake and sends typed calls. Parameters are checked before a call
is sent, and the answer is checked before it is returned. One reader thread takes the answers and
matches them to calls by ID, so calls from several threads may run at once. The client never
repeats a call by itself."""

from __future__ import annotations

import contextlib
import errno
import hashlib
import itertools
import json
import os
import re
import socket
import stat
import threading
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final, Literal

from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.reader import JsonValue, parse_strict
from harness_protocol.validate import validate
from harness_protocol.version import PROTOCOL_VERSION

Outcome = Literal["not_sent", "answered", "unknown_outcome"]
Retry = Literal["never", "safe", "after_reconcile"]
Principal = Literal["owner", "system", "anonymous"]
JsonObject = dict[str, JsonValue]

CLIENT_NAME: Final[str] = "harness-protocol-py"
CLIENT_VERSION: Final[str] = "0.1.0"
CAPABILITIES: Final[list[str]] = ["kernel", "run", "store"]
MAX_LINE_BYTES: Final[int] = 4 << 20
SOCKET_PATH_LIMIT: Final[int] = 103
BLOB_RANGE_BYTES: Final[int] = 1 << 20
DEFAULT_CONNECT_MS: Final[int] = 5_000
DEFAULT_CALL_MS: Final[int] = 10_000
# Abandoned IDs are kept this long, so that a late answer can be dropped without being taken for a
# violation.
ABANDONED_LIMIT: Final[int] = 4096
# A token value, or a run token: "v1." then the hex payload, then the 32-byte MAC in hex.
_TOKEN: Final[re.Pattern[str]] = re.compile(
    r"[0-9a-f]{64}|v1\.(?:[0-9a-f]{2}){1,2048}\.[0-9a-f]{64}"
)
# A token file is at most this many bytes; a token is far shorter.
_MAX_FILE_BYTES: Final[int] = 8192
_DIGEST: Final[re.Pattern[str]] = re.compile(r"[0-9a-f]{64}")


class KernelError(Exception):
    """The one error class of the client. `code` is stable; `outcome` says whether the kernel may
    have run the call."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        outcome: Outcome,
        retry: Retry = "never",
        details: Mapping[str, JsonValue] | None = None,
        rpc_code: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.outcome = outcome
        self.retry = retry
        self.details: dict[str, JsonValue] = dict(details or {})
        self.rpc_code = rpc_code

    def __str__(self) -> str:
        return f"KernelError {self.code} ({self.outcome}): {self.message}"

    def to_json(self) -> dict[str, JsonValue]:
        """The error as JSON. It holds no token, by construction."""
        return {
            "code": self.code,
            "retry": self.retry,
            "outcome": self.outcome,
            "message": self.message,
            "details": self.details,
            "rpc_code": self.rpc_code,
        }


class Token:
    """A session token. It can be given to the handshake and is never printed, compared or
    serialized."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        if _TOKEN.fullmatch(value) is None:
            raise KernelError(
                "ERR_TOKEN_FILE",
                "the token is not a token value or a run token",
                outcome="not_sent",
            )
        self._value = value

    def reveal(self) -> str:
        """The token text, for the handshake only."""
        return self._value

    def __repr__(self) -> str:
        return "[token]"

    __str__ = __repr__


def read_token(
    app_home: str | os.PathLike[str],
    name: str,
    *,
    owner_uid: int | None = None,
    after_open: Callable[[], None] | None = None,
) -> Token:
    """Reads run/<name>. The file is opened once, without following a link and without waiting for a
    writer; the checks and the read use that open file. It must be a regular file of this user with
    mode 0600. `after_open` is for tests only: it runs after the open and before the checks."""
    path = Path(app_home) / "run" / name

    def refuse(reason: str, extra: dict[str, JsonValue] | None = None) -> KernelError:
        details: dict[str, JsonValue] = {"file": name, **(extra or {})}
        return KernelError(
            "ERR_TOKEN_FILE",
            f"the token file {name} is not usable: {reason}",
            outcome="not_sent",
            details=details,
        )

    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        raise refuse("the file is missing") from None
    except OSError as error:
        if error.errno == errno.ELOOP:
            raise refuse("it is a symbolic link") from None
        raise refuse("the file cannot be opened") from None
    try:
        if after_open is not None:
            after_open()
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise refuse("it is not a regular file")
        me = os.getuid() if owner_uid is None else owner_uid
        if info.st_uid != me:
            raise refuse("it belongs to another user")
        mode = stat.S_IMODE(info.st_mode)
        if mode != 0o600:
            raise refuse(f"its mode is {mode:04o}, not 0600", {"mode": f"{mode:04o}"})
        if info.st_size > _MAX_FILE_BYTES:
            raise refuse("it is too large to be a token")
        data = _read_at_most(fd, _MAX_FILE_BYTES + 1)
    except OSError:
        raise refuse("it cannot be read") from None
    finally:
        os.close(fd)
    try:
        text = data.decode("utf-8").strip()
    except UnicodeDecodeError:
        raise refuse("it cannot be read") from None
    return Token(text)


def _read_at_most(fd: int, limit: int) -> bytes:
    """Reads from an open descriptor until its end or `limit` bytes."""
    chunks: list[bytes] = []
    remaining = limit
    while remaining > 0:
        chunk = os.read(fd, remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def assert_socket_path(socket_path: str) -> None:
    """Refuses a socket path that the system cannot bind, before any socket is made."""
    length = len(os.fsencode(socket_path))
    if length > SOCKET_PATH_LIMIT:
        raise KernelError(
            "ERR_SOCKET_PATH",
            f"the socket path is {length} bytes; the system allows {SOCKET_PATH_LIMIT}",
            outcome="not_sent",
            details={"length": length, "limit": SOCKET_PATH_LIMIT},
        )


def _retry(writes: bool) -> Retry:
    # A read may be asked again. A write may have run: the caller must check it before it asks
    # again.
    return "after_reconcile" if writes else "safe"


@dataclass
class _Entry:
    method: str
    writes: bool
    done: threading.Event = field(default_factory=threading.Event)
    result: JsonValue = None
    error: KernelError | None = None


Shape = Mapping[str, Callable[[object], bool]]


def _is_str(value: object) -> bool:
    return isinstance(value, str)


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_bool(value: object) -> bool:
    return isinstance(value, bool)


def _is_list(value: object) -> bool:
    return isinstance(value, list)


def _is_object(value: object) -> bool:
    return isinstance(value, dict)


def _shape(value: object, shape: Shape) -> None:
    """Checks that the required fields of an object are present with the right type. Extra fields
    are allowed."""
    if not isinstance(value, dict):
        raise ContractError(ErrorCode.SCHEMA_TYPE, "", "must be an object")
    for key, check in shape.items():
        if key not in value:
            raise ContractError(ErrorCode.SCHEMA_REQUIRED, f"/{key}", "is missing")
        if not check(value[key]):
            raise ContractError(ErrorCode.SCHEMA_TYPE, f"/{key}", "has the wrong type")


def _named(name: str) -> Callable[[object], None]:
    """A check that uses the contract of the given name."""

    def check(value: object) -> None:
        problem = validate(name, value)
        if problem is not None:
            raise problem

    return check


def _known_keys(value: dict[str, object], allowed: set[str]) -> None:
    # The kernel refuses an unknown field, so the client refuses it too, before the call is sent.
    for key in value:
        if key not in allowed:
            raise ContractError(
                ErrorCode.SCHEMA_UNKNOWN_FIELD, f"/{key}", "is not a field of this call"
            )


def _params(value: object, shape: Shape, optional: Shape | None = None) -> None:
    _shape(value, shape)
    assert isinstance(value, dict)
    allowed = set(shape) | set(optional or {})
    _known_keys(value, allowed)
    for key, check in (optional or {}).items():
        if key in value and not check(value[key]):
            raise ContractError(ErrorCode.SCHEMA_TYPE, f"/{key}", "has the wrong type")


def _check_submit(value: object) -> None:
    _shape(value, {"run": _is_object, "run_token": _is_str})
    assert isinstance(value, dict)
    _named("Run")(value["run"])


def _check_events(value: object) -> None:
    _shape(value, {"run_id": _is_str, "events": _is_list, "last_seq": _is_int})
    if isinstance(value, dict) and isinstance(value["events"], list):
        for event in value["events"]:
            _named("RunEvent")(event)


def _check_run_id(value: object) -> None:
    _named("Id")(value)


@dataclass(frozen=True)
class _Method:
    writes: bool
    params: Callable[[object], None]
    result: Callable[[object], None]


def _submit_params(value: object) -> None:
    _params(value, {"command_id": _is_str, "contract": _is_object})
    assert isinstance(value, dict)
    _named("Id")(value["command_id"])
    _named("TaskContract")(value["contract"])


def _events_params(value: object) -> None:
    _params(value, {"run_id": _is_str}, {"after_seq": _is_int, "limit": _is_int})
    assert isinstance(value, dict)
    _check_run_id(value["run_id"])


def _get_params(value: object) -> None:
    _params(value, {"run_id": _is_str})
    assert isinstance(value, dict)
    _check_run_id(value["run_id"])


def _put_blob_params(value: object) -> None:
    _params(value, {"project_id": _is_str, "retention_class": _is_str, "data_hex": _is_str})
    assert isinstance(value, dict)
    if value["retention_class"] not in ("temporary", "session", "evidence", "permanent"):
        raise ContractError(ErrorCode.SCHEMA_ENUM, "/retention_class", "is not a retention class")


def _get_blob_params(value: object) -> None:
    _params(value, {"project_id": _is_str, "sha256": _is_str, "offset": _is_int, "length": _is_int})


def _empty_params(value: object) -> None:
    _params(value, {})


def _shape_of(shape: Shape) -> Callable[[object], None]:
    def check(value: object) -> None:
        _shape(value, shape)

    return check


METHODS: Final[dict[str, _Method]] = {
    "kernel.ping": _Method(False, _empty_params, _shape_of({"pong": _is_bool})),
    "kernel.version": _Method(
        False, _empty_params, _shape_of({"server_version": _is_str, "protocol": _is_object})
    ),
    "kernel.health": _Method(False, _empty_params, _shape_of({"instance_id": _is_str})),
    "run.submit": _Method(True, _submit_params, _check_submit),
    "run.get": _Method(False, _get_params, _named("Run")),
    "run.events": _Method(False, _events_params, _check_events),
    "store.put_blob": _Method(
        True, _put_blob_params, _shape_of({"sha256": _is_str, "bytes": _is_int})
    ),
    "store.get_blob": _Method(
        False,
        _get_blob_params,
        _shape_of({"sha256": _is_str, "size": _is_int, "offset": _is_int, "data_hex": _is_str}),
    ),
}


def _failure_of(value: JsonValue) -> KernelError | None:
    """The error of an answer, or None when the error object does not have the kernel's shape."""
    if not isinstance(value, dict):
        return None
    code, message, data = value.get("code"), value.get("message"), value.get("data")
    if not isinstance(code, int) or isinstance(code, bool) or not isinstance(message, str):
        return None
    if not isinstance(data, dict):
        return None
    kind, retry, details = data.get("code"), data.get("retry"), data.get("details", {})
    retry_class = _RETRY_CLASSES.get(str(retry))
    if not isinstance(kind, str) or retry_class is None or not isinstance(details, dict):
        return None
    return KernelError(
        kind, message, outcome="answered", retry=retry_class, details=details, rpc_code=code
    )


_RETRY_CLASSES: Final[dict[str, Retry]] = {
    "never": "never",
    "safe": "safe",
    "after_reconcile": "after_reconcile",
}


def _corrupt(reason: str) -> KernelError:
    return KernelError(
        "ERR_BLOB_CORRUPT", f"the blob could not be read back: {reason}", outcome="answered"
    )


class KernelClient:
    """A connection to the kernel. Use it as a context manager, or call close()."""

    def __init__(self, sock: socket.socket) -> None:
        self._sock = sock
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._ids = itertools.count(1)
        self._pending: dict[str, _Entry] = {}
        self._abandoned: OrderedDict[str, None] = OrderedDict()
        self._closed_code: str | None = None
        self._closed_message = ""
        self._handshake_reply: JsonObject = {}
        self._reader = threading.Thread(target=self._read_loop, name="kernel-reader", daemon=True)
        self._reader.start()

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
            _named("HandshakeReply")(raw)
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
        self._fail_all(
            lambda entry: KernelError(
                "ERR_CLOSED",
                "the client was closed",
                outcome="unknown_outcome",
                retry=_retry(entry.writes),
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

    def _checked(self, method: str, spec: _Method, raw: JsonValue) -> JsonObject:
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
                raise _corrupt("a range is not hexadecimal") from None
            if (
                page["sha256"] != digest
                or page["size"] != size
                or page["offset"] != offset
                or len(data) != length
            ):
                raise _corrupt("a range does not match the range that was asked for")
            parts.append(data)
        whole = b"".join(parts)
        if hashlib.sha256(whole).hexdigest() != digest:
            raise _corrupt("the blob does not match its digest")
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
        request_id = f"c{next(self._ids)}"
        entry = _Entry(method=method, writes=writes)
        with self._lock:
            if self._closed_code is not None:
                raise KernelError(
                    self._closed_code, self._closed_message, outcome="not_sent", retry="safe"
                )
            self._pending[request_id] = entry
        try:
            line = _encode(request_id, method, params)
        except KernelError:
            with self._lock:
                self._pending.pop(request_id, None)
            raise
        try:
            with self._send_lock:
                self._sock.sendall(line)
        except OSError:
            self._fail_all(
                lambda failed: KernelError(
                    "ERR_CONNECTION_LOST",
                    "the connection broke while the call was sent",
                    outcome="unknown_outcome",
                    retry=_retry(failed.writes),
                ),
                "ERR_CONNECTION_LOST",
                "the connection was lost",
            )
        if not entry.done.wait(deadline_ms / 1000):
            with self._lock:
                if self._pending.pop(request_id, None) is not None:
                    self._abandoned[request_id] = None
                    while len(self._abandoned) > ABANDONED_LIMIT:
                        self._abandoned.popitem(last=False)
                    raise KernelError(
                        "ERR_DEADLINE",
                        f"no answer to {method} within {deadline_ms} ms",
                        outcome="unknown_outcome",
                        retry=_retry(writes),
                    )
            # The reader took the answer just now, so the entry is set at once.
            entry.done.wait()
        if entry.error is not None:
            raise entry.error
        return entry.result

    def _read_loop(self) -> None:
        """Reads answers until the connection ends. Each line is one answer or one notification."""
        pending = bytearray()
        broke: str | None = None
        try:
            while True:
                chunk = self._sock.recv(65536)
                if not chunk:
                    break
                pending += chunk
                while (cut := pending.find(b"\n")) >= 0:
                    line = bytes(pending[:cut])
                    del pending[: cut + 1]
                    if not self._on_line(line):
                        return
                if len(pending) > MAX_LINE_BYTES:
                    self._violation(
                        "ERR_ANSWER_TOO_LARGE", f"an answer is longer than {MAX_LINE_BYTES} bytes"
                    )
                    return
        except OSError as problem:
            # The socket broke, or close() shut it under this thread. Open calls fail below.
            broke = problem.strerror or type(problem).__name__
        if self._closed_code is not None:
            return
        if pending:
            self._fail_all(
                lambda failed: KernelError(
                    "ERR_CONNECTION_LOST",
                    "the kernel closed the connection in the middle of an answer",
                    outcome="unknown_outcome",
                    retry=_retry(failed.writes),
                    details={"half_line": True},
                ),
                "ERR_CONNECTION_LOST",
                "the kernel closed the connection in the middle of an answer",
            )
            return
        message = (
            "the kernel closed the connection" if broke is None else f"the socket failed: {broke}"
        )
        self._fail_all(
            lambda failed: KernelError(
                "ERR_CONNECTION_LOST",
                message,
                outcome="unknown_outcome",
                retry=_retry(failed.writes),
            ),
            "ERR_CONNECTION_LOST",
            message,
        )

    def _on_line(self, line: bytes) -> bool:
        """Handles one line. Returns False when the connection must end."""
        if len(line) > MAX_LINE_BYTES:
            self._violation(
                "ERR_ANSWER_TOO_LARGE", f"an answer is longer than {MAX_LINE_BYTES} bytes"
            )
            return False
        try:
            envelope = parse_strict(line.decode("utf-8"))
        except (ContractError, UnicodeDecodeError):
            self._violation("ERR_PROTOCOL", "an answer is not strict UTF-8 JSON")
            return False
        if not isinstance(envelope, dict) or envelope.get("jsonrpc") != "2.0":
            self._violation("ERR_PROTOCOL", "a line is not a JSON-RPC 2.0 message")
            return False
        if "id" not in envelope:
            # A notification. This client has no subscribers; it checks the shape and drops it.
            if validate("RpcNotification", envelope) is not None:
                self._violation("ERR_PROTOCOL", "a notification does not have its contract type")
                return False
            return True
        has_error, has_result = "error" in envelope, "result" in envelope
        request_id = envelope["id"]
        if has_error == has_result or not isinstance(request_id, str):
            fatal = _failure_of(envelope["error"]) if request_id is None and has_error else None
            if fatal is not None:
                self._fail_all(
                    lambda failed: KernelError(
                        fatal.code,
                        fatal.message,
                        outcome="unknown_outcome",
                        retry=_retry(failed.writes),
                        details=fatal.details,
                        rpc_code=fatal.rpc_code,
                    ),
                    fatal.code,
                    fatal.message,
                )
                return False
            self._violation(
                "ERR_PROTOCOL", "an answer has no usable ID, or both or neither of result and error"
            )
            return False
        failure = _failure_of(envelope["error"]) if has_error else None
        if has_error and failure is None:
            self._violation("ERR_PROTOCOL", "an error answer does not have the kernel's shape")
            return False
        with self._lock:
            entry = self._pending.pop(request_id, None)
            late = entry is None and request_id in self._abandoned
            if late:
                del self._abandoned[request_id]
        if late:
            return True  # the call was abandoned at its deadline; its late answer is dropped
        if entry is None:
            self._violation("ERR_PROTOCOL", "an answer names an ID that no open call holds")
            return False
        if failure is not None:
            entry.error = failure
        else:
            entry.result = envelope["result"]
        entry.done.set()
        return True

    def _violation(self, code: str, message: str) -> None:
        """The kernel broke the protocol: the connection ends, and every open call fails with this
        code."""
        self._fail_all(
            lambda failed: KernelError(
                code, message, outcome="unknown_outcome", retry=_retry(failed.writes)
            ),
            code,
            message,
        )

    def _fail_all(self, make: Callable[[_Entry], KernelError], code: str, message: str) -> None:
        """Fails every open call with its own error, refuses later calls with `code`, and stops the
        socket."""
        with self._lock:
            if self._closed_code is None:
                self._closed_code = code
                self._closed_message = message
            failed = list(self._pending.values())
            self._pending.clear()
        for entry in failed:
            entry.error = make(entry)
            entry.done.set()
        with contextlib.suppress(OSError):
            self._sock.shutdown(socket.SHUT_RDWR)
        self._sock.close()


def _encode(request_id: str, method: str, params: JsonObject) -> bytes:
    """One request line with its newline. A line above the limit is refused before it is sent."""
    try:
        line = json.dumps(
            {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params},
            ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8")
    except (UnicodeEncodeError, ValueError) as problem:
        raise KernelError(
            "ERR_JSON_UNICODE",
            "the call holds text that is not valid UTF-8 or a number that JSON cannot hold",
            outcome="not_sent",
        ) from problem
    if len(line) + 1 > MAX_LINE_BYTES:
        raise KernelError(
            "ERR_LINE_TOO_LARGE",
            f"the call is {len(line) + 1} bytes; the limit is {MAX_LINE_BYTES}",
            outcome="not_sent",
            details={"limit_bytes": MAX_LINE_BYTES},
        )
    return line + b"\n"
