"""What stands around the reader of a document. The bytes come in at one end and text goes out at
the other: no network, no file is written, no program is started, and nothing below the home of the
person can be read but this program itself. Without such a wall no document is opened."""

from __future__ import annotations

import shutil
import sys
from collections.abc import Iterable
from pathlib import Path
from typing import Final

from harness_documents.errors import DocumentFailure

SANDBOX_EXEC: Final = Path("/usr/bin/sandbox-exec")
BWRAP_IN: Final = "/usr/bin:/bin:/usr/local/bin"
_CLOSED: Final = (
    "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)"
    '(deny file-read-data (subpath (param "HOME")))'
)


def own_places() -> tuple[Path, ...]:
    """Where this program and its Python stand. They may lie in the home of the person."""
    # Python looks into the folder above to find a part by its name.
    code = Path(__file__).resolve().parents[1]
    found = {Path(sys.prefix).resolve(), Path(sys.base_prefix).resolve(), code}
    return tuple(sorted(found))


def wall(home: Path) -> tuple[str, ...]:
    """The words before the command."""
    if sys.platform == "darwin":
        return _of_a_mac(home, own_places())
    return _of_linux(home, own_places())


def _of_a_mac(home: Path, own: Iterable[Path]) -> tuple[str, ...]:
    if not SANDBOX_EXEC.is_file():
        raise _missing()
    names = {f"OWN{number}": str(place) for number, place in enumerate(own)}
    opened = "".join(f'(allow file-read-data (subpath (param "{name}")))' for name in names)
    given = [f"-D{name}={place}" for name, place in {"HOME": str(home), **names}.items()]
    return (str(SANDBOX_EXEC), *given, "-p", _CLOSED + opened)


def _of_linux(home: Path, own: Iterable[Path]) -> tuple[str, ...]:
    bwrap = shutil.which("bwrap", path=BWRAP_IN)
    if bwrap is None:
        raise _missing()
    seen = [word for place in own for word in ("--ro-bind", str(place), str(place))]
    closed = ["--ro-bind", "/", "/", "--dev", "/dev", "--tmpfs", str(home), *seen]
    return (bwrap, *closed, "--unshare-all", "--die-with-parent", "--")


def _missing() -> DocumentFailure:
    return DocumentFailure(
        "ERR_DOCUMENT_NO_WALL",
        "a document is only opened behind a sandbox, and sandbox-exec or bwrap is not here",
    )
