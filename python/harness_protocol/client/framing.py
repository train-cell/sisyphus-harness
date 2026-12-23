"""One request line, encoded as the kernel reads it: UTF-8 JSON with a newline, at most 4 MiB."""

from __future__ import annotations

import json

from harness_protocol.client.common import MAX_LINE_BYTES, JsonObject
from harness_protocol.client.errors import KernelError


def encode_request(request_id: str, method: str, params: JsonObject) -> bytes:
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
