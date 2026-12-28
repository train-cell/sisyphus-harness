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


def main(words: list[str]) -> int:
    try:
        if words == []:
            _goes_inside()
        if words != [INSIDE]:
            raise DocumentFailure("ERR_DOCUMENT_USAGE", "it takes a document and no words")
        say(_read())
    except DocumentFailure as problem:
        say({"ok": False, "code": problem.code, "why": problem.why})
    return 0


def _goes_inside() -> None:
    # The one of the person, whatever the environment says.
    home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
    command = [*wall.wall(home), str(Path(sys.executable).absolute()), "-I", "-B"]
    os.execve(command[0], [*command, "-m", "harness_documents", INSIDE], {"LANG": "en_US.UTF-8"})


def _read() -> dict[str, Any]:
    # The readers are loaded behind the wall and not before.
    from harness_documents.reader import MOST_BYTES, text_of

    threading.Thread(target=_watch, daemon=True).start()
    data = sys.stdin.buffer.read(MOST_BYTES + 1)
    if len(data) > MOST_BYTES:
        raise too_large(f"it has more than {MOST_BYTES} bytes")
    text, notes = text_of(data)
    return {"ok": True, "text": text, "notes": notes}


def _watch() -> None:
    """A Mac keeps no program to a limit of memory, so this one looks at its own."""
    unit = 1 if sys.platform == "darwin" else 1024
    while resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * unit < MOST_MEMORY:
        time.sleep(LOOKS_S)
    why = "it needs too much memory"
    say({"ok": False, "code": "ERR_DOCUMENT_TOO_LARGE", "why": why})
    os._exit(0)


_TURN: Final = threading.Lock()


def say(answer: dict[str, Any]) -> None:
    """The first answer is the only one."""
    if _TURN.acquire(blocking=False):
        sys.stdout.write(json.dumps(answer, ensure_ascii=True) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
