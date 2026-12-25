"""One address, taken apart once (plan §16.3).

The check and the connection both use the parts from here. Two programs that take an address apart
in two ways can disagree about its host, and then the check looks at one host and the connection
goes to another. So the form is narrow: printable ASCII, no name of a user, no backslash, and only
the usual port of the scheme.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from harness_evolve.radar.item import refuse

MOST_LETTERS: Final = 2_000
_FORM: Final = re.compile(
    r"(?P<scheme>[A-Za-z]+)://(?P<host>[A-Za-z0-9.-]+)(?::(?P<port>[0-9]{1,5}))?"
    r"(?P<path>/[^?#]*)?(?:\?(?P<query>[^#]*))?(?:#(?P<fragment>.*))?"
)
# The signs that an address may have (RFC 3986), and `%`. No space, quote, bracket or backslash.
_SIGNS: Final = re.compile(r"[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]*")
_USUAL: Final = {"http": 80, "https": 443}


@dataclass(frozen=True, slots=True)
class HostPolicy:
    """Where a reader may connect: these schemes and these host names, and no others."""

    schemes: tuple[str, ...]
    hosts: frozenset[str]
    # None is the usual port of the scheme. A test has a server at another one.
    port: int | None = None


@dataclass(frozen=True, slots=True)
class Address:
    scheme: str
    host: str
    port: int
    # Path and query, as they are asked for.
    target: str
    fragment: str

    @property
    def path(self) -> str:
        return self.target.partition("?")[0]

    @property
    def text(self) -> str:
        port = "" if self.port == _USUAL[self.scheme] else f":{self.port}"
        fragment = f"#{self.fragment}" if self.fragment else ""
        return f"{self.scheme}://{self.host}{port}{self.target}{fragment}"


def address_of(text: str, policy: HostPolicy) -> Address:
    """The address, if the policy lets the reader go there. Nothing is connected to before this."""
    found = _FORM.fullmatch(text)
    if found is None or len(text) > MOST_LETTERS or _SIGNS.fullmatch(text) is None:
        raise refuse("ERR_FEED_ADDRESS", "this is no address that the reader can read")
    scheme, host = found["scheme"].lower(), found["host"].lower()
    if scheme not in policy.schemes or scheme not in _USUAL:
        raise refuse("ERR_FEED_SCHEME", "the address does not use an allowed scheme")
    port = int(found["port"]) if found["port"] else _USUAL[scheme]
    if host not in policy.hosts or port != (policy.port or _USUAL[scheme]):
        raise refuse("ERR_FEED_HOST", "the address leaves the listed hosts, so it is not read")
    query = found["query"]
    target = (found["path"] or "/") + ("" if query is None else f"?{query}")
    return Address(scheme, host, port, target, found["fragment"] or "")
