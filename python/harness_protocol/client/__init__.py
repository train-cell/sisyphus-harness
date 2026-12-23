"""The Python client of the kernel (plan H1, Appendix B and C; decision 0002). `KernelClient`
connects and makes calls; `KernelError` is its one error class; `Token` and `read_token` hold
the tokens; `METHODS` is the method table. The modules of this package are small, one part
each: see common, errors, token, socket_path, methods, checks, framing, inbox, receive and
client.

There is no `follow()` here: live events are read by the TypeScript client only
(packages/protocol/README.md)."""

from __future__ import annotations

from harness_protocol.client.client import KernelClient
from harness_protocol.client.common import (
    ABANDONED_LIMIT,
    BLOB_RANGE_BYTES,
    CAPABILITIES,
    CLIENT_NAME,
    CLIENT_VERSION,
    DEFAULT_CALL_MS,
    DEFAULT_CONNECT_MS,
    MAX_LINE_BYTES,
    SOCKET_PATH_LIMIT,
    JsonObject,
    Outcome,
    Principal,
    Retry,
)
from harness_protocol.client.errors import (
    CommandConflictError,
    KernelError,
    NeedsReviewError,
    StaleBaseError,
)
from harness_protocol.client.methods import METHODS
from harness_protocol.client.socket_path import assert_socket_path
from harness_protocol.client.token import Token, read_token

__all__ = [
    "ABANDONED_LIMIT",
    "BLOB_RANGE_BYTES",
    "CAPABILITIES",
    "CLIENT_NAME",
    "CLIENT_VERSION",
    "DEFAULT_CALL_MS",
    "DEFAULT_CONNECT_MS",
    "MAX_LINE_BYTES",
    "METHODS",
    "SOCKET_PATH_LIMIT",
    "CommandConflictError",
    "JsonObject",
    "KernelClient",
    "KernelError",
    "NeedsReviewError",
    "Outcome",
    "Principal",
    "Retry",
    "StaleBaseError",
    "Token",
    "assert_socket_path",
    "read_token",
]
