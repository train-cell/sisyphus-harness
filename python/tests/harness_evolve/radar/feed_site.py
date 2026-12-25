"""A feed site on 127.0.0.1 that speaks HTTP like a public feed.

stands in: the public feed sites of the plan. No test may reach them, so the test serves the same
bytes from this server, through the real HTTP path of the reader. Every request is recorded, and the
routes make the cases of a real site: a redirect, an ETag, a slow answer, a giant one, a cut one.
"""

from __future__ import annotations

import contextlib
import ssl
import threading
import time
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import TracebackType
from typing import Any, Final, cast

from harness_evolve.radar.address import HostPolicy
from harness_evolve.radar.limits import MAX_BODY_BYTES, MAX_ITEMS
from tests.harness_evolve.radar.saved import sample

# The body is far larger than the socket buffers, so a reader that stops early is visible.
GIANT_EXTRA: Final = 32 * 1024 * 1024
_PIECE: Final = 64 * 1024


class FeedSite:
    def __init__(self, host: str = "127.0.0.1", secure: ssl.SSLContext | None = None) -> None:
        self.host = host
        self.requests: list[tuple[str, dict[str, str]]] = []
        self.events: dict[str, threading.Event] = {}
        self.outcomes: dict[str, bool] = {}
        # Bodies that a test sets for a path: (status, headers, body).
        self.served: dict[str, tuple[int, dict[str, str], bytes]] = {}
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(self))
        self._scheme = "http"
        if secure is not None:
            self._scheme = "https"
            # The handshake is done by the thread of each connection, at its first read.
            self._server.socket = secure.wrap_socket(
                self._server.socket, server_side=True, do_handshake_on_connect=False
            )
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def base(self) -> str:
        """The address of the site as the reader sees it. The name is `localhost` when asked so."""
        return f"{self._scheme}://{self.host}:{self.port}"

    @property
    def policy(self) -> HostPolicy:
        """This one server, and no other one of this computer."""
        return HostPolicy((self._scheme,), frozenset({"127.0.0.1"}), self.port)

    def serve(
        self, path: str, body: bytes, *, status: int = 200, headers: dict[str, str] | None = None
    ) -> None:
        """Sets what the site answers for a path, for one test."""
        self.served[path] = (status, headers or {}, body)

    def event(self, name: str) -> threading.Event:
        return self.events.setdefault(name, threading.Event())

    def paths(self) -> list[str]:
        return [path for path, _ in self.requests]

    def __enter__(self) -> FeedSite:
        self._thread.start()
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        value: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=10)


def _handler(site: FeedSite) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            """Silent: the tests read the requests, not the log."""

        def do_GET(self) -> None:
            site.requests.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
            if self.path in site.served:
                status, headers, body = site.served[self.path]
                # The reader may stop at its size limit and close: that is not a failure here.
                with contextlib.suppress(OSError):
                    _reply(self, status, body, headers)
                return
            route = ROUTES.get(self.path)
            if route is None:
                _reply(self, 404, b"no such feed", {})
                return
            route(self, site)

    return Handler


def _port(handler: BaseHTTPRequestHandler) -> int:
    address = cast(tuple[str, int], handler.server.server_address)
    return address[1]


def _base(handler: BaseHTTPRequestHandler) -> str:
    return f"http://127.0.0.1:{_port(handler)}"


def _reply(
    handler: BaseHTTPRequestHandler, status: int, body: bytes, headers: dict[str, str]
) -> None:
    """Sends a whole answer with its length."""
    handler.send_response(status)
    for name, value in headers.items():
        handler.send_header(name, value)
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def _sample_route(
    name: str, content_type: str
) -> Callable[[BaseHTTPRequestHandler, FeedSite], None]:
    def route(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
        # The items name https addresses on this host, as a card requires. The reader never opens
        # them: it reads the feed only.
        body = sample(name, f"https://127.0.0.1:{_port(handler)}")
        _reply(handler, 200, body, {"Content-Type": content_type})

    return route


def _etag(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    if handler.headers.get("If-None-Match") == '"rev-1"':
        _reply(handler, 304, b"", {"ETag": '"rev-1"'})
        return
    body = sample("changelog.synthetic.md", _base(handler))
    _reply(handler, 200, body, {"ETag": '"rev-1"', "Content-Type": "text/markdown"})


def _redirect(target: Callable[[BaseHTTPRequestHandler], str]) -> Callable[..., None]:
    def route(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
        _reply(handler, 302, b"", {"Location": target(handler)})

    return route


def _slow(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    """Sends one byte at a time, for as long as the reader stays. The reader must stop it."""
    handler.send_response(200)
    handler.send_header("Content-Length", "100000")
    handler.send_header("Content-Type", "application/json")
    handler.end_headers()
    started = site.event("slow-started")
    try:
        for _ in range(1000):
            handler.wfile.write(b" ")
            handler.wfile.flush()
            started.set()
            time.sleep(0.1)
    except OSError:
        # intentionally ignored: the reader closed the connection, which is what the test wants.
        pass
    site.outcomes["slow-closed"] = True
    site.event("slow-closed").set()


def _held(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    """Answers when the test says so, and tells it that somebody has asked."""
    site.event("held-asked").set()
    site.event("held-go").wait(60)
    with contextlib.suppress(OSError):
        ROUTES["/atom.xml"](handler, site)


def _slow_head(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    """Each byte of the headers comes soon after the one before, and there is no end of them."""
    handler.wfile.write(b"HTTP/1.1 200 OK\r\nX-Long: ")
    try:
        for _ in range(1000):
            handler.wfile.write(b"a")
            handler.wfile.flush()
            time.sleep(0.05)
    except OSError:
        # intentionally ignored: the reader closed the connection, which is what the test wants.
        pass
    site.event("slow-head-closed").set()
    handler.close_connection = True


def _raw(answer: bytes) -> Callable[[BaseHTTPRequestHandler, FeedSite], None]:
    """Exactly these bytes, and then the end of the connection."""

    def route(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
        handler.wfile.write(answer)
        handler.wfile.flush()
        handler.close_connection = True

    return route


def _giant(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    """A body larger than the size limit. It is written in full unless the reader stops reading."""
    size = MAX_BODY_BYTES + GIANT_EXTRA
    handler.send_response(200)
    handler.send_header("Content-Length", str(size))
    handler.send_header("Content-Type", "application/json")
    handler.end_headers()
    written = 0
    try:
        while written < size:
            piece = b"a" * min(_PIECE, size - written)
            handler.wfile.write(piece)
            written += len(piece)
    except OSError:
        # intentionally ignored: the reader stopped at its size limit and closed the connection.
        pass
    site.outcomes["giant-written-in-full"] = written == size
    site.event("giant-done").set()


def _cut(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    """Declares 5000 bytes and sends 300, then closes the connection."""
    handler.send_response(200)
    handler.send_header("Content-Length", "5000")
    handler.send_header("Content-Type", "application/json")
    handler.end_headers()
    handler.wfile.write(b"x" * 300)
    handler.wfile.flush()
    handler.close_connection = True


def _flood(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    entries = "".join(
        f"<item><title>v1.{number}.0 notes</title><link>{_base(handler)}/n/{number}</link></item>"
        for number in range(MAX_ITEMS + 50)
    )
    body = f'<rss version="2.0"><channel>{entries}</channel></rss>'.encode()
    _reply(handler, 200, body, {"Content-Type": "application/rss+xml"})


def _error(handler: BaseHTTPRequestHandler, site: FeedSite) -> None:
    _reply(handler, 500, b"the feed is down", {})


ROUTES: Final[dict[str, Callable[[BaseHTTPRequestHandler, FeedSite], None]]] = {
    "/atom.xml": _sample_route("atom.synthetic.xml", "application/atom+xml"),
    "/github.xml": _sample_route("github.synthetic.xml", "application/atom+xml"),
    "/products.json": _sample_route("products.synthetic.json", "application/json"),
    "/updates.md": _sample_route("updates.synthetic.md", "text/markdown"),
    "/bold.md": _sample_route("bold.synthetic.md", "text/markdown"),
    "/rss.xml": _sample_route("rss.synthetic.xml", "application/rss+xml"),
    "/releases.json": _sample_route("releases.synthetic.json", "application/json"),
    "/changelog.md": _sample_route("changelog.synthetic.md", "text/markdown"),
    "/etag.md": _etag,
    "/same-host": _redirect(lambda handler: "/atom.xml"),
    # The name of the same server, as `localhost`: a reader that follows it asks this server again.
    "/other-host": _redirect(lambda handler: f"http://localhost:{_port(handler)}/atom.xml"),
    "/held.xml": _held,
    "/slow": _slow,
    "/slow-head": _slow_head,
    "/no-http": _raw(b"\x16\x03\x01 this is no answer\r\n\r\n"),
    "/no-answer": _raw(b""),
    "/wrong-length": _raw(b"HTTP/1.1 200 OK\r\nContent-Length: x\r\n\r\n[]"),
    "/wrong-chunk": _raw(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n[]"),
    "/cut-chunk": _raw(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nff\r\n[]"),
    "/many-headers": _raw(b"HTTP/1.1 200 OK\r\n" + b"X: a\r\n" * 5_000 + b"\r\n[]"),
    "/giant": _giant,
    "/cut": _cut,
    "/flood": _flood,
    "/status500": _error,
}
