"""What is kept beside git, in the home of the harness: the name of the release, and the lock.

The commits and the names below `refs/harness/` are the truth. The memo only says how the person
calls the release, and it is made again when it is gone or says something else than git.
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import write_atomically

from harness_evolve.overlay.names import BRANCH, MOST_KEPT
from harness_evolve.overlay.refusals import Refused

FORM: Final = 1
MEMO, LOCK = "overlay.json", "overlay.lock"
_COMMIT: Final = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")


def state_of(app_home: Path) -> Path:
    place = app_home / "state"
    place.mkdir(mode=0o700, parents=True, exist_ok=True)
    return place


def release_in(app_home: Path, base: str) -> str | None:
    """How the person has called the release that has this commit."""
    names = _told(app_home).get("names")
    name = names.get(base) if isinstance(names, dict) else None
    return name if isinstance(name, str) else None


def base_in(app_home: Path) -> str | None:
    found = _told(app_home).get("base")
    return found if isinstance(found, str) and _COMMIT.fullmatch(found) else None


def _told(app_home: Path) -> dict[str, Any]:
    try:
        told = json.loads((app_home / "state" / MEMO).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}  # intentionally ignored: git knows everything but the name of the person for it
    return told if isinstance(told, dict) and told.get("format") == FORM else {}


def remember(app_home: Path, base: str, release: str | None) -> None:
    """The names of the last releases stay, because the overlay can go back to them. When the disk
    is full only such a name is lost, and that makes no failure of an update that has come."""
    names = _told(app_home).get("names")
    known = dict(names) if isinstance(names, dict) else {}
    if release is not None:
        known.pop(base, None)
        known[base] = release
    kept = dict(list(known.items())[-MOST_KEPT - 1 :])
    told = {"format": FORM, "branch": BRANCH, "base": base, "names": kept}
    text = json.dumps(told, ensure_ascii=False, indent=1) + "\n"
    # intentionally ignored: git has the commits and the names below `refs/harness/`
    with contextlib.suppress(OSError, ArenaError):
        write_atomically(state_of(app_home) / MEMO, text)


@contextmanager
def held(app_home: Path, what: str) -> Iterator[None]:
    """One command at a time. The system lets go of it when the program ends, however it ends."""
    opened = os.open(state_of(app_home) / LOCK, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o600)
    try:
        try:
            fcntl.flock(opened, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            other = os.pread(opened, 200, 0).decode("utf-8", "replace").strip() or "another command"
            raise Refused("ERR_BUSY", other) from None
        os.ftruncate(opened, 0)
        os.pwrite(opened, f"overlay {what} (program {os.getpid()})".encode(), 0)
        yield
    finally:
        os.close(opened)
