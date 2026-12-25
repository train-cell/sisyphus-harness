"""What a parser makes of a feed: items with their own words, and the words that are only data."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.limits import MAX_BODY_BYTES, MAX_VERSION_CHARS

# A release number such as 2.1.0, v1.4 or 0.9.0-beta.1. A number inside a longer word is no
# release number.
_VERSION: Final = re.compile(r"(?<![\w.])v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?)(?![\w.])")
# A line that states a licence: "License: MIT", or the Greek word for it.
_STATEMENT: Final = re.compile(
    r"^[ \t]{0,20}(?:license|licence|άδεια)[ \t]{0,20}:([^\n]{1,200})", re.I | re.M
)


@dataclass(frozen=True, slots=True)
class Item:
    """One release or changelog entry. Every field is text from the feed, untrusted."""

    version: str | None
    title: str
    link: str | None
    published: str | None
    body: str
    # The licence statements that the feed makes about itself, as written.
    statements: tuple[str, ...] = ()
    # The name of the version in its repository, when the feed says it: `rust-v0.9.0-alpha.1`.
    tag: str = ""


@dataclass(frozen=True, slots=True)
class Parsed:
    items: tuple[Item, ...]
    # How many items were cut by the count limit.
    dropped: int = 0


def refuse(code: str, message: str) -> EvolveFailure:
    """The failure of a feed that is not read. The message is for a person."""
    return EvolveFailure(code, message)


def check_size(body: bytes) -> None:
    """Refuses a body above the size limit before anything reads it."""
    if len(body) > MAX_BODY_BYTES:
        raise refuse("ERR_FEED_TOO_LARGE", "the feed is larger than the size limit")


def version_of(text: str) -> str | None:
    """The first release number in a text, or None. A number that is too long is no version."""
    found = _VERSION.search(text)
    if found is None or len(found.group(1)) > MAX_VERSION_CHARS:
        return None
    return found.group(1)


def statements_of(text: str) -> tuple[str, ...]:
    """The licence lines of a text, in the order they stand, as written."""
    found = (one.group(1).strip() for one in _STATEMENT.finditer(text))
    return tuple(statement for statement in found if statement)
