"""The link to a place in a past conversation.

    session://sess-7/12/entry-3f#120-245

It names the conversation, the turn, the entry and the characters. The entry alone would be enough
to find the place. The rest shows a person where the link goes, and a link whose parts do not fit
together is refused, so that it never opens another turn than the one it names.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from harness_memory.errors import MemoryFailure

# The IDs of the contract `Id`, which have no slash and no hash.
_ID: Final = r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}"
_FORM: Final = re.compile(
    rf"session://({_ID})/([0-9]{{1,9}})/({_ID})(?:#([0-9]{{1,12}})-([0-9]{{1,12}}))?"
)


@dataclass(frozen=True, slots=True)
class Link:
    session: str
    turn: int
    entry: str
    # Characters of the whole text, counted in Unicode code points. Without them the link means the
    # entry as a whole.
    start: int = 0
    end: int = 0

    @classmethod
    def read(cls, text: str) -> Link:
        form = _FORM.fullmatch(text)
        if form is None:
            raise MemoryFailure("ERR_LINK", "this is not a link to a past conversation")
        session, turn, entry, start, end = form.groups()
        link = cls(session, int(turn), entry, int(start or 0), int(end or 0))
        if link.start > link.end:
            raise MemoryFailure("ERR_LINK", "the place of this link ends before it begins")
        return link

    def __str__(self) -> str:
        place = f"#{self.start}-{self.end}" if self.end else ""
        return f"session://{self.session}/{self.turn}/{self.entry}{place}"
