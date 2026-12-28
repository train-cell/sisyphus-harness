"""`python -I -B -m harness_documents < file`: the text of a document, as one line of JSON.

It starts itself once more behind the wall, and only that one looks at the bytes."""

from __future__ import annotations

import json
import os
import pwd
import resource
import sys
import threading
import time
from pathlib import Path
from typing import Any, Final

from harness_documents import wall
from harness_documents.errors import DocumentFailure, too_large

INSIDE: Final = "--inside"
# What a document of the largest size needs is far below that.
MOST_MEMORY: Final = 2 << 30
LOOKS_S: Final = 0.05
# Whoever has started it waits for a minute. When that one is gone, nobody else would end it.
MOST_SECONDS: Final = 90


def main(words: list[str]) -> int:
    try:
        if words == []:
            _goes_inside()
        if words != [INSIDE]:
            raise DocumentFailure("ERR_DOCUMENT_USAGE", "it takes a document and no words")
        say(_read())
    except DocumentFailure as problem:
        _refuse(problem)
    except MemoryError:
        _refuse(_too_much_memory())
    return 0


def _goes_inside() -> None:
    try:
        # The one of the person, whatever the environment says.
        home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
    except KeyError as problem:
        why = "nobody knows where the home of this user is, so there is no wall around it"
        raise DocumentFailure("ERR_DOCUMENT_NO_WALL", why) from problem
    command = [*wall.wall(home), str(Path(sys.executable).absolute()), "-I", "-B"]
    os.execve(command[0], [*command, "-m", "harness_documents", INSIDE], {"LANG": "en_US.UTF-8"})


def _read() -> dict[str, Any]:
    # The readers are loaded behind the wall and not before.
    from harness_documents.reader import MOST_BYTES, text_of

    threading.Thread(target=_watch, daemon=True).start()
    keep_to_limits()
    data = sys.stdin.buffer.read(MOST_BYTES + 1)
    if len(data) > MOST_BYTES:
        raise too_large(f"it has more than {MOST_BYTES} bytes")
    text, notes = text_of(data)
    return {"ok": True, "text": text, "notes": notes}


def keep_to_limits() -> None:
    """What the system itself holds this program to. Nobody can raise it again from inside."""
    limits = {
        resource.RLIMIT_CPU: MOST_SECONDS,
        # No other program, and no copy of the memory in a file when this one falls over.
        resource.RLIMIT_NPROC: 0,
        resource.RLIMIT_CORE: 0,
    }
    if sys.platform != "darwin":
        # A Mac takes this one and does not keep it, so `_watch` looks.
        limits[resource.RLIMIT_AS] = MOST_MEMORY + (1 << 30)
    for kind, most in limits.items():
        _, hard = resource.getrlimit(kind)
        given = most if hard == resource.RLIM_INFINITY else min(most, hard)
        resource.setrlimit(kind, (given, given))


def _watch() -> None:
    unit = 1 if sys.platform == "darwin" else 1024
    while resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * unit < MOST_MEMORY:
        time.sleep(LOOKS_S)
    _refuse(_too_much_memory())
    os._exit(0)


def _too_much_memory() -> DocumentFailure:
    return too_large("it needs too much memory")


def _refuse(problem: DocumentFailure) -> None:
    say({"ok": False, "code": problem.code, "why": problem.why})


_TURN: Final = threading.Lock()


def say(answer: dict[str, Any]) -> None:
    """The first answer is the only one."""
    if _TURN.acquire(blocking=False):
        sys.stdout.write(json.dumps(answer, ensure_ascii=True) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
