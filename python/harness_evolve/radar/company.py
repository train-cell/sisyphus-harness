"""`config/network.json` of the app folder: the proxy that the network of a company wants, and the
certificates with which it signs (decision D143). The kernel reads the same file for a provider, and
the command line for pages and tool servers. Nothing of it comes from the environment, and nobody
goes around a proxy that is written there: a file that does not count stops whoever would need it.
"""

from __future__ import annotations

import json
import os
import re
import ssl
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_evolve.errors import EvolveFailure

NETWORK_FILE: Final = "config/network.json"
_MOST_BYTES: Final = 4_096
_MOST_CERTIFICATES: Final = 1 << 20
_PROXY: Final = re.compile(
    r"http://(?:(?P<name>[A-Za-z0-9.-]+)|\[(?P<number>[0-9A-Fa-f:.]+)\]):(?P<port>[0-9]{1,5})/?"
)
_PEM: Final = re.compile(r"-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----")
_NO_WAY: Final = '"proxy" is http://HOST:PORT, without a user, a password or a path'


@dataclass(frozen=True, slots=True)
class Company:
    """What a connection to another computer needs here. Empty without the file."""

    proxy: tuple[str, int] | None = None
    # They count beside those of the system.
    certificates: str | None = None


def read_company(app_home: Path) -> Company:
    place = app_home / NETWORK_FILE
    text = _own_text(place, _MOST_BYTES, "the file")
    if text is None:
        return Company()
    try:
        found = json.loads(text, object_pairs_hook=_once)
    except (ValueError, RecursionError):
        raise _wrong("it is no JSON, or it has a name twice") from None
    if not isinstance(found, dict):
        raise _wrong("it is one object")
    if set(found) - {"proxy", "certificates"}:
        raise _wrong("it has a name that nobody knows")
    proxy, name = found.get("proxy"), found.get("certificates")
    return Company(
        None if proxy is None else _proxy_in(proxy),
        None if name is None else _certificates_in(app_home, name),
    )


def _wrong(why: str) -> EvolveFailure:
    return EvolveFailure("ERR_SETTINGS_INVALID", f"{NETWORK_FILE} cannot be read: {why}")


def _once(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    if len({name for name, _ in pairs}) != len(pairs):
        raise ValueError
    return dict(pairs)


def _proxy_in(told: object) -> tuple[str, int]:
    found = _PROXY.fullmatch(told) if isinstance(told, str) else None
    if found is None or not 1 <= int(found["port"]) <= 65_535:
        raise _wrong(_NO_WAY)
    return found["name"] or found["number"], int(found["port"])


def _certificates_in(app_home: Path, name: object) -> str:
    if not isinstance(name, str) or not name:
        raise _wrong('"certificates" is the name of a file with certificates (PEM)')
    text = _own_text(app_home / "config" / name, _MOST_CERTIFICATES, "the file of certificates")
    if text is None:
        raise _wrong("the file of certificates is not there")
    good = [one for one in _PEM.findall(text) if _is_certificate(one)]
    if not good:
        raise _wrong("the file of certificates has none (PEM)")
    return "\n".join(good)


def _is_certificate(pem: str) -> bool:
    try:
        ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_verify_locations(cadata=pem)
    except (ssl.SSLError, ValueError):
        # intentionally ignored: what cannot be read trusts nobody
        return False
    return True


def _own_text(place: Path, most: int, what: str) -> str | None:
    """None when it is not there. The kernel says the same: whoever can write here would decide in
    the place of the person."""
    try:
        with place.open("rb") as file:
            seen = os.fstat(file.fileno())
            if not stat.S_ISREG(seen.st_mode):
                raise _wrong(f"{what} is no file")
            if seen.st_uid not in (0, os.getuid()) or seen.st_mode & 0o022:
                raise _wrong(f"others can change {what}")
            told = file.read(most + 1)
    except FileNotFoundError:
        return None
    except OSError:
        raise _wrong(f"{what} cannot be opened") from None
    if len(told) > most:
        raise _wrong(f"{what} is too large")
    try:
        return told.decode("utf-8")
    except UnicodeDecodeError:
        raise _wrong(f"{what} is no text") from None
