"""The socket path: the kernel refuses a path of 104 bytes or more, and this client refuses one
of more than 103."""

from __future__ import annotations

import os

from harness_protocol.client.common import SOCKET_PATH_LIMIT
from harness_protocol.client.errors import KernelError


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
