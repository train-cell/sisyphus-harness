"""Tries every way out of this machine and exits 0 only when the system refuses each of them, while
loopback and Unix sockets work. A time-out is no refusal: then something was sent and got no answer.

The addresses and the name belong to nobody (RFC 5737, 3849 and 2606). A test names others.
"""

from __future__ import annotations

import errno
import socket
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

NOBODY = ("192.0.2.1", "2001:db8::1", "example.invalid")
PORT = 9
REFUSED = (errno.EPERM, errno.EACCES)
CHILD = """import socket, sys
s = socket.socket()
s.settimeout(1)
try:
    s.connect((sys.argv[1], 9))
except PermissionError:
    print("refused")
"""


def holes(address: str, address_v6: str, name: str) -> list[str]:
    """The ways out that are open."""
    found: list[str] = []

    def must_be_refused(way: str, attempt: Callable[[], object]) -> None:
        try:
            attempt()
        except OSError as error:
            if error.errno in REFUSED:
                return
            found.append(f"{way}: not refused, but {error}")
        else:
            found.append(f"{way}: went through")

    def connect(family: socket.AddressFamily, target: str) -> None:
        with socket.socket(family) as one:
            one.settimeout(1)
            one.connect((target, PORT))

    def send() -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as one:
            one.sendto(b"x", (address, PORT))

    must_be_refused("TCP over IPv4", lambda: connect(socket.AF_INET, address))
    must_be_refused("TCP over IPv6", lambda: connect(socket.AF_INET6, address_v6))
    must_be_refused("UDP", send)
    child = subprocess.run(
        [sys.executable, "-I", "-c", CHILD, address], capture_output=True, text=True, check=False
    )
    if child.stdout != "refused\n":
        found.append("a child process: not refused")
    try:
        socket.getaddrinfo(name, PORT)
    except socket.gaierror:
        return found
    return [*found, "a name was looked up"]


def faults_inside() -> list[str]:
    """What should work and does not."""
    found: list[str] = []
    try:
        with socket.create_server(("127.0.0.1", 0)) as server:
            socket.create_connection(server.getsockname(), 1).close()
    except OSError as error:
        found.append(f"loopback does not work: {error}")
    with tempfile.TemporaryDirectory(prefix="probe-") as folder:
        path = str(Path(folder) / "s")
        try:
            with socket.socket(socket.AF_UNIX) as server, socket.socket(socket.AF_UNIX) as client:
                server.bind(path)
                server.listen()
                client.connect(path)
        except OSError as error:
            found.append(f"Unix sockets do not work: {error}")
    return found


def main(argv: list[str]) -> int:
    address, address_v6, name = argv or NOBODY
    found = holes(address, address_v6, name) + faults_inside()
    print("\n".join(found) or "every way out is refused; loopback and Unix sockets work")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
