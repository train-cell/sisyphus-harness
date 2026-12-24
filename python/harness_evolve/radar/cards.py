"""Idea cards, recorded through the kernel's `ideas.add` (plan §10.2, Appendix A idea_cards).

One item is one card: the address of its source and its version say which one it is. The cards that
are there are asked first, because the kernel forgets the ID of a command after some weeks. A text
that has changed under the same address makes no second card and changes nothing: the pass says it.

A card is text. Its summary is stored with the control signs of the source removed, and is never run
(plan §0 rule 4).
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Final

from harness_protocol.client import KernelClient
from harness_protocol.client.errors import KernelError

from harness_evolve.radar.address import HostPolicy
from harness_evolve.radar.dates import parse_when
from harness_evolve.radar.item import Item, Parsed
from harness_evolve.radar.license import licence_of
from harness_evolve.radar.limits import MAX_CARDS, MAX_SUMMARY_CHARS, MAX_TITLE_CHARS
from harness_evolve.radar.rules import Verdict, judge, source_of
from harness_evolve.radar.sources import Feed

# Control signs other than a line break and a tab are removed before a card is stored. Every other
# sign stays, and the terminal shows it by name (see text.py).
_CONTROL: Final = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
_PAGE: Final = 50


@dataclass(slots=True)
class Skipped:
    """So many items became no card for this reason."""

    code: str
    items: int
    reason_en: str
    reason_el: str


@dataclass(slots=True)
class Outcome:
    """What one reading did with its items."""

    # The new cards.
    cards: list[str] = field(default_factory=list)
    # Cards that were there already, and among them those whose text the feed has changed since.
    known: list[str] = field(default_factory=list)
    changed: list[str] = field(default_factory=list)
    # Each reason once.
    skipped: list[Skipped] = field(default_factory=list)
    # (kernel code, message) of each card that the kernel refused.
    refused: list[tuple[str, str]] = field(default_factory=list)
    # Older items that would have been cards. A person cannot read hundreds of them.
    left_out: int = 0
    # Items after the first two hundred, at which nobody has looked.
    not_looked_at: int = 0


def record(
    system: KernelClient, parsed: Parsed, feed: Feed, policy: HostPolicy, now: datetime
) -> Outcome:
    """Records the newest relevant items of one reading as cards."""
    done = Outcome(not_looked_at=parsed.dropped)
    there = {(card["source_url"], card["source_version"]): card for card in list_cards(system)}
    seen = 0
    for item in newest_first(parsed.items):
        verdict = judge(item, feed, policy, now)
        source = source_of(item, feed, policy)
        if not verdict.keep or source is None:
            _skip(done, verdict)
            continue
        if seen == MAX_CARDS:
            done.left_out += 1
            continue
        seen += 1
        card = there.get((source, item.version))
        if card is not None:
            done.known.append(str(card["idea_id"]))
            if card["summary"] != stored_text(item):
                done.changed.append(str(card["idea_id"]))
            continue
        try:
            card = system.call("ideas.add", _wish(item, source, feed.licence))
        except KernelError as problem:
            done.refused.append((problem.code, problem.message))
            continue
        there[(source, item.version)] = card
        done.cards.append(str(card["idea_id"]))
    return done


def _skip(done: Outcome, verdict: Verdict) -> None:
    for known in done.skipped:
        if known.code == verdict.code:
            known.items += 1
            return
    done.skipped.append(Skipped(verdict.code, 1, verdict.reason_en, verdict.reason_el))


def newest_first(items: Sequence[Item]) -> list[Item]:
    """By their dates. When one of them has none, the feed knows better: the newest stands first."""
    dated = [(when, item) for item in items if (when := parse_when(item.published or ""))]
    if len(dated) < len(items):
        return list(items)
    return [item for _, item in sorted(dated, key=lambda one: one[0], reverse=True)]


def stored_text(item: Item) -> str:
    """The title and the text of an item, cut to the limits, without the source's control signs."""
    title = _tidy(item.title, MAX_TITLE_CHARS)
    body = _tidy(item.body, MAX_SUMMARY_CHARS - len(title) - 1)
    return f"{title}\n{body}" if body else title


def _wish(item: Item, source: str, of_project: str) -> dict[str, Any]:
    # Two passes at once would both find no card. The kernel does the same command only once.
    name = hashlib.sha256(f"{source}\n{item.version or ''}".encode()).hexdigest()
    return {
        "source_url": source,
        "source_version": item.version,
        "license": licence_of(item, of_project),
        "summary": stored_text(item),
        "command_id": f"radar-{name[:40]}",
    }


def _tidy(text: str, limit: int) -> str:
    return _CONTROL.sub("", text).strip()[: max(0, limit)]


def list_cards(system: KernelClient) -> list[dict[str, Any]]:
    """Every idea card of the kernel, read a page at a time. Reading changes nothing."""
    cards: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        page = system.call("ideas.list", {"limit": _PAGE, "cursor": cursor})
        cards.extend(page["items"])
        cursor = page["next_cursor"]
        if cursor is None:
            return cards
