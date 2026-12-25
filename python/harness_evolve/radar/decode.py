"""The bytes of a feed become text, or the feed is refused. Only UTF-8 is read."""

from __future__ import annotations

from harness_evolve.radar.item import refuse


def text_of(body: bytes) -> str:
    """The text of a body. A byte-order mark at the start is removed; other bytes must be UTF-8."""
    try:
        return body.decode("utf-8").removeprefix("\ufeff")
    except UnicodeDecodeError:
        raise refuse("ERR_FEED_DAMAGED", "the feed is not UTF-8 text, so no item is read") from None
