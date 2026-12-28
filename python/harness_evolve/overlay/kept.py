"""The states that were there before an update. A way back reaches the last three of them.

They are names in the git of the person, so git cleans nothing of them away.
"""

from __future__ import annotations

import contextlib
from datetime import UTC, datetime
from pathlib import Path

from harness_eval.core.errors import CoreError

from harness_evolve.overlay.journal import Ref
from harness_evolve.overlay.names import IDENTITY, KEPT, KEPT_BASE, KEPT_TIP, LEFT
from harness_evolve.overlay.standing import quiet


def states(checkout: Path) -> list[tuple[str, dict[str, str]]]:
    """Every state that a way back can reach, the oldest first."""
    found: dict[str, dict[str, str]] = {}
    for name, commit in _names(checkout, KEPT):
        state, _, part = name.rpartition("/")
        found.setdefault(state, {})[part] = commit
    whole = {KEPT_TIP, KEPT_BASE}
    return [(name, state) for name, state in sorted(found.items()) if set(state) == whole]


def set_aside(checkout: Path) -> tuple[Ref, ...]:
    """What moves the states of an earlier overlay to the names of what was left. Its commits can
    be work that no other name leads to."""
    moves = []
    for name, state in states(checkout):
        left = f"{LEFT}{name.removeprefix(KEPT)}"
        moves += [Ref(f"{name}/{part}", commit, None) for part, commit in state.items()]
        moves.append(Ref(left, None, state[KEPT_TIP]))
    return tuple(moves)


def forget(checkout: Path, below: str, *, most: int) -> None:
    """Of what stands below this name only the newest ones stay."""
    # intentionally ignored: a name that is still there costs a little room, and the next command
    # tries it again
    with contextlib.suppress(CoreError):
        names = _names(checkout, below)
        times = sorted({name.removeprefix(below).split("/")[0] for name, _ in names})
        old = set(times[: max(0, len(times) - most)])
        lines = [
            f"delete {name} {commit}\n"
            for name, commit in names
            if name.removeprefix(below).split("/")[0] in old
        ]
        if lines:
            quiet(checkout, **IDENTITY).ask("update-ref", "--stdin", given="".join(lines).encode())


def stamp() -> str:
    """The names stand in the order of the time."""
    return f"{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}"


def _names(checkout: Path, below: str) -> list[tuple[str, str]]:
    said = quiet(checkout).line("for-each-ref", "--format=%(refname) %(objectname)", below)
    lines = [line.split(" ") for line in said.splitlines()]
    return sorted((name, commit) for name, commit in lines)
