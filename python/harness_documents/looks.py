"""How a document keeps letters from the eye, whatever program has written it: they are hidden,
white or tiny. A style says it, a style above that one, or the letters themselves."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final

_COLOR: Final = re.compile(r"#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})", re.IGNORECASE)
# From here on nobody sees a color on white paper.
_WHITE_FROM: Final = 0xF0


@dataclass(frozen=True, slots=True)
class Look:
    """None: nothing is said about it here, so what stands above counts."""

    is_hidden: bool | None = None
    is_white: bool | None = None
    is_tiny: bool | None = None

    def over(self, above: Look) -> Look:
        return Look(
            above.is_hidden if self.is_hidden is None else self.is_hidden,
            above.is_white if self.is_white is None else self.is_white,
            above.is_tiny if self.is_tiny is None else self.is_tiny,
        )

    @property
    def word(self) -> str:
        """Empty when a person can see the letters."""
        if self.is_hidden:
            return "hidden"
        return "white" if self.is_white else "tiny" if self.is_tiny else ""


NOTHING: Final = Look()


def is_white(color: str) -> bool | None:
    """None for what is no color by its parts, such as `auto`."""
    parts = _COLOR.fullmatch(color)
    return None if parts is None else all(int(one, 16) >= _WHITE_FROM for one in parts.groups())


def inherited(own: Mapping[str, Look], above: Mapping[str, str]) -> dict[str, Look]:
    """What each style says together with those above it. `above` has the name of the next one."""
    found: dict[str, Look] = {}
    for first in own:
        way: dict[str, None] = {}
        at = first
        # Styles in a ring end where the ring closes.
        while at in own and at not in found and at not in way:
            way[at] = None
            at = above.get(at, "")
        look = found.get(at, NOTHING)
        for passed in reversed(way):
            look = found[passed] = own[passed].over(look)
    return found
