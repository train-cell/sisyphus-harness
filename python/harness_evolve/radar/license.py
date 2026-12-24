"""The licence of an idea card (plan §3.2, §10.2).

The licence is what the card's own source says, and nothing else: no repository is opened and
no file is fetched. One known licence that nothing contradicts is used. Anything else is
`unknown`, and `unknown` means ideas only, no code. Only the licences that §3.2 allows for copied
code may be reused.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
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


@dataclass(frozen=True, slots=True)
class Licence:
    value: str
    # True when the source states the licence itself, and no other one contradicts it.
    stated: bool
    reason_en: str
    reason_el: str


def licence_of(item: Item) -> Licence:
    """The licence of the card of an item, from the item's own statements."""
    if not item.statements:
        return _unknown("The source states no licence, so the card is ideas only, no code.")
    names = {_name_of(statement) for statement in item.statements}
    if len(names) != 1:
        return _unknown("The source's statements do not agree on one known licence.")
    (name,) = names
    if name is None:
        return _unknown("The source names no licence that is known here.")
    return Licence(
        value=name,
        stated=True,
        reason_en=f"The source states the licence {name}.",
        reason_el=f"Η πηγή δηλώνει την άδεια {name}.",
    )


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


def _unknown(reason_en: str) -> Licence:
    return Licence(
        value=UNKNOWN,
        stated=False,
        reason_en=reason_en,
        reason_el="Η πηγή δεν δηλώνει άδεια, άρα η κάρτα είναι μόνο ιδέες, χωρίς κώδικα.",
    )
