"""`python -I -B -m harness_documents < file`: the text of a document, as one line of JSON.

It starts itself once more behind the wall, and only that one looks at the bytes."""

from __future__ import annotations

import json
import os
import pwd
import sys
from pathlib import Path
from typing import Any, Final

from harness_documents import wall
from harness_documents.errors import DocumentFailure, too_large

INSIDE: Final = "--inside"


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

    data = sys.stdin.buffer.read(MOST_BYTES + 1)
    if len(data) > MOST_BYTES:
        raise too_large(f"it has more than {MOST_BYTES} bytes")
    text, notes = text_of(data)
    return {"ok": True, "text": text, "notes": notes}


def say(answer: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(answer, ensure_ascii=True) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
