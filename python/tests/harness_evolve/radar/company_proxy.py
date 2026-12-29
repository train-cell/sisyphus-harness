"""The proxy of a company, on this computer: it leads every way that it is asked for to one port.

stands in: the proxy of a company, which no test has. It speaks as much HTTP as a `CONNECT` needs.
"""

from __future__ import annotations

import contextlib
import socket
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field

OPEN = b"HTTP/1.1 200 OK\r\n\r\n"


@dataclass(frozen=True, slots=True)
class Heard:
    port: int
    # The first lines of each way that somebody has asked for.
    heads: list[str] = field(default_factory=list)

    @property
    def address(self) -> str:
        return f"http://127.0.0.1:{self.port}"


@contextlib.contextmanager
def a_proxy_to(port: int, says: bytes | None = OPEN) -> Iterator[Heard]:
    """`says`: its answer to each way. Without words it never answers."""
    with socket.create_server(("127.0.0.1", 0)) as door:
        heard = Heard(door.getsockname()[1])
        threading.Thread(target=_serve, args=(door, port, says, heard), daemon=True).start()
        yield heard


def _serve(door: socket.socket, port: int, says: bytes | None, heard: Heard) -> None:
    with contextlib.suppress(OSError):
        while True:
            client, _ = door.accept()
            words = (client, port, says, heard)
            threading.Thread(target=_lead, args=words, daemon=True).start()


def _lead(client: socket.socket, port: int, says: bytes | None, heard: Heard) -> None:
    with client, contextlib.suppress(OSError):
        head = b""
        while b"\r\n\r\n" not in head:
            head += client.recv(4096)
        heard.heads.append(head.decode("latin-1"))
        if says is None:
            client.recv(1)
            return
        client.sendall(says)
        if says != OPEN:
            return
        with socket.create_connection(("127.0.0.1", port)) as onward:
            back = threading.Thread(target=_pour, args=(onward, client), daemon=True)
            back.start()
            _pour(client, onward)
            back.join()


def _pour(one: socket.socket, other: socket.socket) -> None:
    with contextlib.suppress(OSError):
        while piece := one.recv(65536):
            other.sendall(piece)
    with contextlib.suppress(OSError):
        other.shutdown(socket.SHUT_WR)
