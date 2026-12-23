"""What the Python client shares: the outcome and retry classes, the principal, the JSON object
type and the limits (plan H1; the kernel's line and socket limits)."""

from __future__ import annotations

from typing import Final, Literal

from harness_protocol.reader import JsonValue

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
