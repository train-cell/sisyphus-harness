"""The judge of a change of the core as a program that the kernel starts: one JSON object on stdin,
one on stdout.

`{"kernel": …, "scratch": …, "limit_ms": …, "old": {"folder": …, "paths": […]}, "new": {…}}`: the
files of the two versions as the kernel has laid them out from its own store. The answer has
"checks", "negative_total", "negative_refused" and "not_judged", or "error" and "detail" when there
is none. Which code is the base is not asked: it is the installation that this file belongs to.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import threading
import time
from pathlib import Path
from types import FrameType
from typing import Any, Final, NoReturn

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.core.check import Check
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import FILE, PROGRAM
from harness_eval.core.room import Change, File, Room, tools_of

CHECKOUT: Final = Path(__file__).resolve().parents[3]
MOST_LETTERS: Final = 4 << 20
ASKED_TO_END: Final = (signal.SIGTERM, signal.SIGHUP)
# How often it looks whether its kernel is still there.
LOOK_S: Final = 1.0


def _version(told: Any) -> Change:
    if not isinstance(told, dict) or not isinstance(told.get("paths"), list):
        raise CoreError("ERR_QUESTION", "a version is {folder, paths}")
    folder = Path(told["folder"])
    found: dict[str, File] = {}
    for path in told["paths"]:
        place = folder / path
        is_program = place.lstat().st_mode & 0o100
        found[path] = File(place.read_bytes(), PROGRAM if is_program else FILE)
    return found


def answer(question: dict[str, Any]) -> dict[str, Any]:
    room = Path(question["scratch"]) / "room"
    room.mkdir(mode=0o700)
    try:
        versions = [_version(question[name]) for name in ("old", "new")]
        limit_s = question["limit_ms"] / 1000
        tools = tools_of(CHECKOUT, Path(question["kernel"]).parent)
        found = Check(Room(CHECKOUT, room, tools), versions[0], versions[1], limit_s).run()
    finally:
        # The code of a candidate has worked in there, so nothing in it is as it was made.
        remove_tree(room)
    return {
        "checks": found.checks,
        "negative_total": found.negative_total,
        "negative_refused": found.negative_refused,
        "not_judged": found.not_judged,
    }


def _stop(number: int, frame: FrameType | None) -> NoReturn:
    """End like Ctrl-C does: what runs behind the wall is stopped on the way out. Asked once more,
    it goes on with that."""
    for one in ASKED_TO_END:
        signal.signal(one, signal.SIG_IGN)
    raise KeyboardInterrupt


def _ends_with(parent: int) -> None:
    """Nobody waits for the answer when the kernel that has asked is gone."""
    while os.getppid() == parent:
        time.sleep(LOOK_S)
    os.kill(os.getpid(), signal.SIGTERM)


def main() -> int:
    for number in ASKED_TO_END:
        signal.signal(number, _stop)
    threading.Thread(target=_ends_with, args=(os.getppid(),), daemon=True).start()
    try:
        said = answer(json.loads(sys.stdin.read(MOST_LETTERS)))
    except KeyboardInterrupt:
        return 130
    except (CoreError, ArenaError) as error:
        said = {"error": error.code, "detail": error.message}
    json.dump(said, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
