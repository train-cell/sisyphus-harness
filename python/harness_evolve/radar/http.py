"""The live transport of the reader: one GET over HTTP or HTTPS, with no redirect followed, no
proxy read from the environment and no body read past its size limit. The reader does the
redirect rules. The proxy that the person has written down (`company.py`) gets the name of a feed:
all of them stand in a list of ours, and in such a network nobody else knows the names outside.

The transport is passed to the reader, so a test can give it a real server on 127.0.0.1.
Nothing in the repository reads the network by itself: the radar runs only when its switch
is on (plan §16.3)."""

from __future__ import annotations

import contextlib
import http.client
import re
import socket
import ssl
import threading
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol

from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.address import Address
from harness_evolve.radar.company import Company, read_company
from harness_evolve.radar.item import refuse

_CHUNK: Final = 65536
_TIMEOUT: Final = "the feed did not finish within the deadline"
# What the library says when a proxy opens no way. Of its words only the number is repeated.
_NO_WAY: Final = re.compile(r"Tunnel connection failed: (\d{3})\b")
_NO_PASSWORD: Final = (
    "the proxy of config/network.json wants a password, and only the kernel has it"
)
_NEAR: Final = re.compile(r"(?:.*\.)?localhost|127(?:\.\d{1,3}){3}")


@dataclass(frozen=True, slots=True)
class Reply:
    """The status, the headers with lower-case names, and the body up to the limit (and a little
    more, so that the reader sees that it is too large)."""

    status: int
    headers: Mapping[str, str]
    body: bytes


class Transport(Protocol):
    def get(
        self,
        address: Address,
        headers: Mapping[str, str],
        *,
        deadline_s: float,
        max_bytes: int,
    ) -> Reply:
        """One GET. Refuses with an EvolveFailure when the feed does not answer as it should."""
        ...


class NetworkTransport:
    """The real transport. It follows no redirect and reads no proxy from the environment.
    `app_home`: the folder with the settings of the person. A test of the reader alone has none."""

    def __init__(self, app_home: Path | None = None) -> None:
        self._app_home = app_home

    def get(
        self,
        address: Address,
        headers: Mapping[str, str],
        *,
        deadline_s: float,
        max_bytes: int,
    ) -> Reply:
        ends = time.monotonic() + deadline_s
        near = self._app_home is None or _NEAR.fullmatch(address.host) is not None
        company = Company() if near or self._app_home is None else read_company(self._app_home)
        if company.wants_password:
            raise refuse("ERR_FEED_PROXY", _NO_PASSWORD)
        connection = _connection(address, deadline_s, company)
        try:
            _connect(connection, ends, company.proxy is not None)
            with _ended_at(connection.sock, ends) as late:
                try:
                    return _answer(connection, address, headers, max_bytes)
                except (OSError, http.client.HTTPException):
                    if late.is_set():
                        raise TimeoutError from None
                    raise
        except TimeoutError:
            raise refuse("ERR_FEED_TIMEOUT", _TIMEOUT) from None
        except http.client.IncompleteRead:
            raise refuse("ERR_FEED_CUT_OFF", "the feed stopped before its declared end") from None
        except (http.client.HTTPException, OSError) as problem:
            # Also a name that nobody knows, and a certificate that is not good.
            what = type(problem).__name__
            raise refuse("ERR_FEED_UNREACHABLE", f"the feed could not be read ({what})") from None
        finally:
            connection.close()


def _connection(
    address: Address, deadline_s: float, company: Company
) -> http.client.HTTPConnection:
    host, port = company.proxy or (address.host, address.port)
    connection: http.client.HTTPConnection
    if address.scheme == "https":
        safe = ssl.create_default_context()
        if company.certificates is not None:
            safe.load_verify_locations(cadata=company.certificates)
        connection = http.client.HTTPSConnection(host, port, timeout=deadline_s, context=safe)
    else:
        connection = http.client.HTTPConnection(host, port, timeout=deadline_s)
    if company.proxy is not None:
        connection.set_tunnel(address.host, address.port)
    return connection


def _of_the_proxy(problem: Exception) -> EvolveFailure:
    said = _NO_WAY.search(str(problem))
    status = "" if said is None else f" ({said[1]})"
    return refuse("ERR_FEED_PROXY", f"the proxy of config/network.json opens no way there{status}")


def _connect(connection: http.client.HTTPConnection, ends: float, has_proxy: bool) -> None:
    """The lookup of a name has no timeout, and each address of a name would get all of it. So a
    thread connects, and nobody waits for it after the end: it closes what it still gets."""
    problems: list[Exception] = []
    is_late = threading.Event()

    def connect() -> None:
        try:
            connection.connect()
        except (OSError, http.client.HTTPException, ValueError) as problem:
            # Whoever waits raises it again. Here nobody would hear of it.
            problems.append(problem)
        if is_late.is_set():
            connection.close()

    beside = threading.Thread(target=connect, daemon=True)
    beside.start()
    beside.join(max(0.0, ends - time.monotonic()))
    if beside.is_alive():
        is_late.set()
        raise TimeoutError
    if problems:
        [problem] = problems
        # What goes wrong after the way stands is about the certificate of the feed.
        if has_proxy and not isinstance(problem, ssl.SSLError | TimeoutError):
            raise _of_the_proxy(problem) from None
        raise problem


@contextmanager
def _ended_at(connected: socket.socket, ends: float) -> Iterator[threading.Event]:
    """Ends the connection at this moment. The timeout of a socket is only about one read of it, so
    a server that sends one byte now and then would be waited for without an end."""
    late = threading.Event()

    def end() -> None:
        late.set()
        # The shutdown of the plain socket: the one of TLS changes the object that is being read.
        with contextlib.suppress(OSError):
            socket.socket.shutdown(connected, socket.SHUT_RDWR)

    timer = threading.Timer(max(0.0, ends - time.monotonic()), end)
    timer.daemon = True
    timer.start()
    try:
        yield late
    finally:
        timer.cancel()
    if late.is_set():
        raise TimeoutError


def _answer(
    connection: http.client.HTTPConnection,
    address: Address,
    headers: Mapping[str, str],
    max_bytes: int,
) -> Reply:
    connection.request("GET", address.target, headers=dict(headers))
    # The response holds its own file of the socket. Closing only the connection would leave the
    # socket open, and the feed would go on sending into it.
    with contextlib.closing(connection.getresponse()) as response:
        chunks: list[bytes] = []
        size = 0
        while size <= max_bytes:
            chunk = response.read1(_CHUNK)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        if size <= max_bytes and response.length:
            raise http.client.IncompleteRead(b"", response.length)
        names = {name.lower(): value for name, value in response.getheaders()}
        return Reply(status=response.status, headers=names, body=b"".join(chunks))
