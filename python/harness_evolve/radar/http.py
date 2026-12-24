"""The live transport of the reader: one GET over HTTP or HTTPS, with no redirect followed, no
proxy read from the environment and no body read past its size limit. The reader does the
redirect rules.

The transport is passed to the reader, so a test can give it a real server on 127.0.0.1.
Nothing in the repository reads the network by itself: the radar runs only when its switch
is on (plan §16.3)."""

from __future__ import annotations

import http.client
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Protocol
from urllib.parse import urlsplit

from harness_evolve.radar.item import refuse

_CHUNK: Final = 65536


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
        url: str,
        headers: Mapping[str, str],
        *,
        deadline_s: float,
        max_bytes: int,
    ) -> Reply:
        """One GET. Refuses with an EvolveFailure on a timeout or a cut-off answer."""
        ...


class NetworkTransport:
    """The real transport. It follows no redirect and reads no proxy from the environment."""

    def get(
        self,
        url: str,
        headers: Mapping[str, str],
        *,
        deadline_s: float,
        max_bytes: int,
    ) -> Reply:
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise refuse("ERR_FEED_SCHEME", "only http and https addresses can be read")
        connect = (
            http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        )
        connection = connect(parts.hostname, parts.port, timeout=deadline_s)
        target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        started = time.monotonic()
        response: http.client.HTTPResponse | None = None
        try:
            connection.request("GET", target, headers=dict(headers))
            response = connection.getresponse()
            body = _read_body(response, started, deadline_s, max_bytes)
            declared = response.getheader("Content-Length")
            if declared is not None and len(body) <= max_bytes and len(body) < int(declared):
                raise refuse("ERR_FEED_CUT_OFF", "the feed stopped before its declared end")
            names = {name.lower(): value for name, value in response.getheaders()}
            return Reply(status=response.status, headers=names, body=body)
        except TimeoutError:
            raise refuse(
                "ERR_FEED_TIMEOUT", "the feed did not answer within the deadline"
            ) from None
        except http.client.IncompleteRead:
            raise refuse("ERR_FEED_CUT_OFF", "the feed stopped before its declared end") from None
        except (http.client.HTTPException, ConnectionError) as problem:
            raise refuse("ERR_FEED_UNREACHABLE", f"the feed could not be read: {problem}") from None
        finally:
            # The response holds its own file of the socket. Closing only the connection would
            # leave the socket open, and the feed would go on sending into it.
            if response is not None:
                response.close()
            connection.close()


def _read_body(
    response: http.client.HTTPResponse, started: float, deadline_s: float, max_bytes: int
) -> bytes:
    """Reads until the end, the size limit or the deadline. A read returns what has come so far."""
    chunks: list[bytes] = []
    size = 0
    while size <= max_bytes:
        if time.monotonic() - started >= deadline_s:
            raise refuse("ERR_FEED_TIMEOUT", "the feed did not finish within the deadline")
        chunk = response.read1(_CHUNK)
        if not chunk:
            break
        chunks.append(chunk)
        size += len(chunk)
    return b"".join(chunks)
