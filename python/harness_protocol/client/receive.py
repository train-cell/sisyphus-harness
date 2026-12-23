"""The reader of a connection. It takes each line off the socket and hands each answer to the
open call it belongs to. A line that breaks the protocol ends the connection, and every open
call fails with the code of the break."""

from __future__ import annotations

from typing import TYPE_CHECKING

from harness_protocol.client.common import MAX_LINE_BYTES
from harness_protocol.client.errors import KernelError, failure_of, retry_of
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict
from harness_protocol.validate import validate

if TYPE_CHECKING:
    from harness_protocol.client.inbox import Inbox


def read_loop(inbox: Inbox) -> None:
    """Reads answers until the connection ends. Each line is one answer or one notification."""
    with inbox.receiver:
        _read_lines(inbox)


def _read_lines(inbox: Inbox) -> None:
    pending = bytearray()
    broke: str | None = None
    try:
        while True:
            try:
                chunk = inbox.receiver.recv(65536)
            except TimeoutError:
                # intentionally ignored: nothing came for a long time, and the connection is open
                continue
            if not chunk:
                break
            pending += chunk
            while (cut := pending.find(b"\n")) >= 0:
                line = bytes(pending[:cut])
                del pending[: cut + 1]
                if not on_line(inbox, line):
                    return
            if len(pending) > MAX_LINE_BYTES:
                inbox.violation(
                    "ERR_ANSWER_TOO_LARGE", f"an answer is longer than {MAX_LINE_BYTES} bytes"
                )
                return
    except OSError as problem:
        # The socket broke, or close() shut it under this thread. Open calls fail below.
        broke = problem.strerror or type(problem).__name__
    if inbox.closed_code is not None:
        return
    if pending:
        inbox.fail_all(
            lambda failed: KernelError(
                "ERR_CONNECTION_LOST",
                "the kernel closed the connection in the middle of an answer",
                outcome="unknown_outcome",
                retry=retry_of(failed.repeat),
                details={"half_line": True},
            ),
            "ERR_CONNECTION_LOST",
            "the kernel closed the connection in the middle of an answer",
        )
        return
    message = "the kernel closed the connection" if broke is None else f"the socket failed: {broke}"
    inbox.fail_all(
        lambda failed: KernelError(
            "ERR_CONNECTION_LOST",
            message,
            outcome="unknown_outcome",
            retry=retry_of(failed.repeat),
        ),
        "ERR_CONNECTION_LOST",
        message,
    )


def on_line(inbox: Inbox, line: bytes) -> bool:
    """Handles one line. Returns False when the connection must end."""
    if len(line) > MAX_LINE_BYTES:
        inbox.violation("ERR_ANSWER_TOO_LARGE", f"an answer is longer than {MAX_LINE_BYTES} bytes")
        return False
    try:
        envelope = parse_strict(line.decode("utf-8"))
    except (ContractError, UnicodeDecodeError):
        inbox.violation("ERR_PROTOCOL", "an answer is not strict UTF-8 JSON")
        return False
    if not isinstance(envelope, dict) or envelope.get("jsonrpc") != "2.0":
        inbox.violation("ERR_PROTOCOL", "a line is not a JSON-RPC 2.0 message")
        return False
    if "id" not in envelope:
        # A notification. This client has no subscribers; it checks the shape and drops it.
        if validate("RpcNotification", envelope) is not None:
            inbox.violation("ERR_PROTOCOL", "a notification does not have its contract type")
            return False
        return True
    has_error, has_result = "error" in envelope, "result" in envelope
    request_id = envelope["id"]
    if has_error == has_result or not isinstance(request_id, str):
        fatal = failure_of(envelope["error"]) if request_id is None and has_error else None
        if fatal is not None:
            inbox.fail_all(
                lambda failed: KernelError(
                    fatal.code,
                    fatal.message,
                    outcome="unknown_outcome",
                    retry=retry_of(failed.repeat),
                    details=fatal.details,
                    rpc_code=fatal.rpc_code,
                ),
                fatal.code,
                fatal.message,
            )
            return False
        inbox.violation(
            "ERR_PROTOCOL", "an answer has no usable ID, or both or neither of result and error"
        )
        return False
    failure = failure_of(envelope["error"]) if has_error else None
    if has_error and failure is None:
        inbox.violation("ERR_PROTOCOL", "an error answer does not have the kernel's shape")
        return False
    with inbox.lock:
        entry = inbox.pending.pop(request_id, None)
        late = entry is None and request_id in inbox.abandoned
        if late:
            del inbox.abandoned[request_id]
    if late:
        return True  # the call was abandoned at its deadline; its late answer is dropped
    if entry is None:
        inbox.violation("ERR_PROTOCOL", "an answer names an ID that no open call holds")
        return False
    if failure is not None:
        entry.error = failure
    else:
        entry.result = envelope["result"]
    entry.done.set()
    return True
