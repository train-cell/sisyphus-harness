"""Token files of the Python client (decision 0002, "Principals and tokens"). A token file is
opened once, without following a link and without waiting for a writer; the checks and the
read use that open file. A token is a token value (64 hexadecimal digits) or a run token
(v1.<payload>.<mac>). It is never printed: its text is a placeholder, and only `reveal` gives
the value, for the handshake."""

from __future__ import annotations

import errno
import os
import re
import stat
from collections.abc import Callable
from pathlib import Path
from typing import Final

from harness_protocol.client.errors import KernelError
from harness_protocol.reader import JsonValue

_TOKEN: Final[re.Pattern[str]] = re.compile(
    r"[0-9a-f]{64}|v1\.(?:[0-9a-f]{2}){1,2048}\.[0-9a-f]{64}"
)
# A token file is at most this many bytes; a token is far shorter.
_MAX_FILE_BYTES: Final[int] = 8192


class Token:
    """A session token. It can be given to the handshake and is never printed, compared or
    serialized."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        if _TOKEN.fullmatch(value) is None:
            raise KernelError(
                "ERR_TOKEN_FILE",
                "the token is not a token value or a run token",
                outcome="not_sent",
            )
        self._value = value

    def reveal(self) -> str:
        """The token text, for the handshake only."""
        return self._value

    def __repr__(self) -> str:
        return "[token]"

    __str__ = __repr__


def read_token(
    app_home: str | os.PathLike[str],
    name: str,
    *,
    owner_uid: int | None = None,
    after_open: Callable[[], None] | None = None,
) -> Token:
    """Reads run/<name>. The file is opened once, without following a link and without waiting for a
    writer; the checks and the read use that open file. It must be a regular file of this user with
    mode 0600. `after_open` is for tests only: it runs after the open and before the checks."""
    path = Path(app_home) / "run" / name

    def refuse(reason: str, extra: dict[str, JsonValue] | None = None) -> KernelError:
        details: dict[str, JsonValue] = {"file": name, **(extra or {})}
        return KernelError(
            "ERR_TOKEN_FILE",
            f"the token file {name} is not usable: {reason}",
            outcome="not_sent",
            details=details,
        )

    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        raise refuse("the file is missing") from None
    except OSError as error:
        if error.errno == errno.ELOOP:
            raise refuse("it is a symbolic link") from None
        raise refuse("the file cannot be opened") from None
    try:
        if after_open is not None:
            after_open()
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise refuse("it is not a regular file")
        me = os.getuid() if owner_uid is None else owner_uid
        if info.st_uid != me:
            raise refuse("it belongs to another user")
        mode = stat.S_IMODE(info.st_mode)
        if mode != 0o600:
            raise refuse(f"its mode is {mode:04o}, not 0600", {"mode": f"{mode:04o}"})
        if info.st_size > _MAX_FILE_BYTES:
            raise refuse("it is too large to be a token")
        data = _read_at_most(fd, _MAX_FILE_BYTES + 1)
    except OSError:
        raise refuse("it cannot be read") from None
    finally:
        os.close(fd)
    try:
        text = data.decode("utf-8").strip()
    except UnicodeDecodeError:
        raise refuse("it cannot be read") from None
    return Token(text)


def _read_at_most(fd: int, limit: int) -> bytes:
    """Reads from an open descriptor until its end or `limit` bytes."""
    chunks: list[bytes] = []
    remaining = limit
    while remaining > 0:
        chunk = os.read(fd, remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)
