"""The steps of the check script (`scripts/harness_dev/check.py`) on one version of the code.

The script of the base says itself which steps a change needs. How each one ended is read from what
the script writes on its own output, which nobody else has. The files that it leaves are only read
for a person who wants to know why: a step can have started code of the change beside them.
"""

from __future__ import annotations

import os
import re
import stat
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.room import Stand
from harness_eval.core.talk import Program
from harness_eval.core.wall import BUILT, GENERATED

CHECK: Final = "scripts/harness_dev/check.py"
# Where it writes the words of each step.
LOGS: Final = ".cache/check"
FAILED: Final = "failed"
MOST_LINES: Final = 12
MOST_NAMED: Final = 5
_STATE: Final = re.compile(r"(passed|failed|not-applicable) +([a-z0-9-]+) +[0-9.]+s(?:  (.*))?")
_COLOUR: Final = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_WORD: Final = re.compile(r"[^\W_]")
_LARGEST: Final = 16 << 20


@dataclass(frozen=True, slots=True)
class Step:
    status: str
    note: str


def run_steps(
    stand: Stand,
    names: Iterable[str],
    limit_s: float,
    *,
    env: Mapping[str, str] | None = None,
    builds: bool = False,
) -> dict[str, Step]:
    """These steps behind the closed wall."""
    wanted = list(names)
    words = [str(stand.wall.tools.python), CHECK, "--root", str(stand.tree)]
    words += ["--changed", "--only", ",".join(wanted)]
    (stand.tree / LOGS).mkdir(parents=True, exist_ok=True)
    asked = Program(words, env or {}, limit_s=limit_s)
    (heard,) = stand.wall.run_all([asked], stand.tree, limit_s, opened(stand, builds=builds))
    said = [_STATE.fullmatch(line) for line in heard.out.splitlines()]
    states = [(one[2], Step(one[1], one[3] or "")) for one in said if one is not None]
    found = dict(states)
    is_failed = any(step.status == FAILED for step in found.values())
    is_whole = sorted(name for name, _ in states) == sorted(wanted)
    if heard.problem or not is_whole or heard.code != int(is_failed):
        raise CoreError("ERR_STEPS", f"the check script gave no report: {heard.why}")
    return found


def opened(stand: Stand, *, builds: bool) -> list[Path]:
    """Where the steps may write. Only one that `builds` may write programs, and what the library
    of the app generates for them. No code of a change works while something is built
    (`place.py`), so nobody else leaves anything there."""
    places = [LOGS, *([BUILT, *(stand.ours & {GENERATED})] if builds else [])]
    return [stand.tree / place for place in places]


def last_lines(stand: Stand, name: str, note: str, changed: Iterable[str]) -> str:
    """Which files of the change the step has named, and what it has written at its end, without the
    command, the colours and the frames."""
    text = _COLOUR.sub("", _own_text(stand.tree, f"{LOGS}/{name}.log"))
    lines = [" ".join(line.split()) for line in text.splitlines() if not line.startswith("$ ")]
    last = " | ".join([line for line in lines if _WORD.search(line)][-MOST_LINES:]) or note
    named = [path for path in sorted(changed) if path in text and path not in last]
    return f"{', '.join(named[:MOST_NAMED])}: {last}" if named else last


def _own_text(tree: Path, path: str) -> str:
    """A file that lies here and is no other name of one that lies elsewhere. The judge itself
    stands before the wall, so it could read everything for whoever has put a link there."""
    place = tree.resolve() / path
    try:
        if place.resolve() != place:
            return ""
        with os.fdopen(os.open(place, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as file:
            about = os.fstat(file.fileno())
            if not stat.S_ISREG(about.st_mode) or about.st_nlink > 1:
                return ""
            return file.read(_LARGEST).decode("utf-8", "replace")
    except OSError:
        return ""
