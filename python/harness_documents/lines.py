"""The lines that become the text of a document, with a limit for all of them together."""

from __future__ import annotations

import re
from typing import Final

# As much as `read` takes of a stored output.
MOST_BYTES: Final = 4 << 20
# Signs that move the cursor or turn the direction of writing, and letters that nobody sees and a
# model reads (U+E0000): a person would see another text than the model does.
_STRANGE: Final = re.compile(
    "[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\U000e0000-\U000e007f]"
)
_BREAKS: Final = re.compile(r"[\r\n\v\f]+")
_ROUND: Final = str.maketrans("[]", "()")


class Full(Exception):
    """There is no room for more. What is there already stays."""


class Lines:
    def __init__(self, most: int = MOST_BYTES) -> None:
        self._all: list[str] = []
        self._room = most

    def add(self, text: str) -> None:
        """One line. A break inside becomes a space, because a line has a number."""
        line = plain(text)
        whole = line.encode()
        if len(whole) >= self._room:
            # The beginning of a line that is longer than the room says more than nothing.
            self._all.append(whole[: max(0, self._room - 1)].decode(errors="ignore"))
            self._room = 0
            raise Full
        self._room -= len(whole) + 1
        self._all.append(line)

    def title(self, text: str) -> None:
        if self._all:
            self.add("")
        self.add(f"## {text}")

    @property
    def text(self) -> str:
        return "".join(f"{line}\n" for line in self._all)

    @property
    def is_empty(self) -> bool:
        return not any(line and not line.startswith("## ") for line in self._all)


def plain(text: str) -> str:
    whole = text.encode("utf-8", "replace").decode("utf-8")
    first, *others = _BREAKS.split(whole)
    if others:
        # The spaces beside a break are part of it.
        last = others.pop().lstrip(" \t")
        whole = " ".join([first.rstrip(" \t"), *(one.strip(" \t") for one in others), last])
    return _STRANGE.sub("\ufffd", whole).rstrip()


def named(how: str, text: str) -> str:
    """Words that a person does not see, or that stand beside the text, in brackets that say so. A
    bracket among them would end ours, and the rest would look like words that stand on the page."""
    return f"[{how}: {text.translate(_ROUND)}]"
