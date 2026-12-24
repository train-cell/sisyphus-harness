"""The licence of an idea card (plan §3.2, §10.2).

The licence is the one that a person has noted from the files of the project (`sources.py`). A line
such as "License: MIT" in the text of a release is no licence: whoever writes the text writes the
line. It can only take the licence away. Anything else is `unknown`, and `unknown` means ideas only,
no code. Only the licences that §3.2 allows for copied code may be reused.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Final

from harness_evolve.radar.item import Item

UNKNOWN: Final = "unknown"
# The licences that §3.2 allows for code that is copied or changed.
CODE_LICENCES: Final = frozenset({"MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0"})
# The other licences that §3.2 accepts for unmodified dependencies and assets. A card may name them,
# but they do not make code reusable here.
OTHER_KNOWN: Final = frozenset(
    {
        "Zlib",
        "0BSD",
        "CC0-1.0",
        "Unlicense",
        "BSL-1.0",
        "Unicode-3.0",
        "PSF-2.0",
        "BlueOak-1.0.0",
        "MPL-2.0",
        "OFL-1.1",
    }
)
_KNOWN: Final = CODE_LICENCES | OTHER_KNOWN
_ALIASES: Final = {
    "mit license": "MIT",
    "the mit license": "MIT",
    "apache license 2.0": "Apache-2.0",
    "apache 2.0": "Apache-2.0",
    "bsd 2-clause": "BSD-2-Clause",
    "bsd 3-clause": "BSD-3-Clause",
    "bsd 3 clause": "BSD-3-Clause",
}
_SPACES: Final = re.compile(r"\s+")


def licence_of(item: Item, of_project: str) -> str:
    """The licence of the card. `of_project` is what the list of the feeds has noted from the files
    of the project. The words of the item can only take a licence away, and never give one."""
    is_other = any(_name_of(statement) != of_project for statement in item.statements)
    return UNKNOWN if is_other or of_project not in _KNOWN else of_project


def allows_code(value: str) -> bool:
    """True only for a licence that §3.2 allows for copied code."""
    return value in CODE_LICENCES


def _name_of(statement: str) -> str | None:
    cleaned = "".join(
        sign
        for sign in unicodedata.normalize("NFC", statement)
        if unicodedata.category(sign) not in ("Cf", "Cc")
    )
    key = _SPACES.sub(" ", cleaned).strip().casefold()
    if key in _ALIASES:
        return _ALIASES[key]
    for known in _KNOWN:
        if key == known.casefold():
            return known
    return None
