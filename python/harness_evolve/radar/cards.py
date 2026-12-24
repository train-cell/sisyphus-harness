"""Idea cards, recorded through the kernel's `ideas.add` (plan §10.2, Appendix A idea_cards).

The kernel does not deduplicate. Each item gets a command ID made of its source address and its
version, so a second record of the same item gives back the first card and changes nothing. A text
that changed under the same address is refused by the kernel, and the first card stays as it is.

A card is text. Its summary is stored with the control signs of the source removed, and is never run
(plan §0 rule 4).
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final

from harness_protocol.client import KernelClient
from harness_protocol.client.errors import KernelError

from harness_evolve.radar.item import Item, Parsed
from harness_evolve.radar.license import licence_of
from harness_evolve.radar.limits import MAX_SUMMARY_CHARS, MAX_TITLE_CHARS
from harness_evolve.radar.rules import judge
from harness_evolve.radar.sources import HostPolicy

# Control signs other than a line break and a tab are removed before a card is stored. Every other
# sign stays, and the terminal shows it by name (see text.py).
_CONTROL: Final = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")


@dataclass(frozen=True, slots=True)
class Outcome:
    """What one reading did with its items."""

    # The idea IDs of the cards of this reading: new ones, and cards that were already there.
    cards: tuple[str, ...]
    # (code, reason in English) of each item that became no card.
    skipped: tuple[tuple[str, str], ...]
    # (kernel code, message) of each card that the kernel refused.
    refused: tuple[tuple[str, str], ...]


_PAGE = 50


def record(
    system: KernelClient,
    parsed: Parsed,
    policy: HostPolicy,
    now: datetime,
) -> Outcome:
    """Records the relevant items of one reading as cards."""
    cards: list[str] = []
    skipped: list[tuple[str, str]] = []
    refused: list[tuple[str, str]] = []
    for item in parsed.items:
        verdict = judge(item, policy, now)
        if not verdict.keep:
            skipped.append((verdict.code, verdict.reason_en))
            continue
        try:
            card = _add(system, item)
        except KernelError as problem:
            refused.append((problem.code, problem.message))
            continue
        cards.append(str(card["idea_id"]))
    return Outcome(cards=tuple(cards), skipped=tuple(skipped), refused=tuple(refused))


def command_id_of(item: Item) -> str:
    """The same for the same address and the same version, so the kernel gives back one card."""
    key = f"{item.link or ''}\n{item.version or ''}".encode()
    return "radar-" + hashlib.sha256(key).hexdigest()[:40]


def stored_text(item: Item) -> str:
    """The title and the text of an item, cut to the limits, without the source's control signs."""
    title = _tidy(item.title, MAX_TITLE_CHARS)
    body = _tidy(item.body, MAX_SUMMARY_CHARS - len(title) - 1)
    return f"{title}\n{body}" if body else title


def _add(system: KernelClient, item: Item) -> dict[str, Any]:
    licence = licence_of(item)
    params: dict[str, Any] = {
        "source_url": item.link,
        "source_version": item.version,
        "license": licence.value,
        "summary": stored_text(item),
        "command_id": command_id_of(item),
    }
    card: dict[str, Any] = system.call("ideas.add", params)
    return card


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
