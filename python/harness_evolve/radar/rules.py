"""The fixed rules that decide whether an item becomes an idea card (plan §10.2).

The rules are read in order, and the first one that decides gives the answer, with its reason in
English and in Greek. No model is asked. Text that a feed wrote is only read here: a topic word
in it makes an item relevant, and an instruction in it changes nothing (see text.py).
"""

from __future__ import annotations

import email.utils
import re
import unicodedata
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Final

from harness_evolve.radar.item import Item
from harness_evolve.radar.sources import HostPolicy, host_of

# An item older than this is no news for the harness; a later date than this is a wrong date.
MAX_AGE: Final = timedelta(days=400)
MAX_FUTURE: Final = timedelta(days=1)
# English topic words, matched at the start of a word. Each one is a part of the harness.
TOPICS_EN: Final = (
    "hook",
    "tool",
    "agent",
    "memory",
    "sandbox",
    "permission",
    "plugin",
    "skill",
    "mcp",
    "context",
    "cache",
    "compact",
    "model",
    "provider",
    "session",
    "subagent",
    "worktree",
    "token",
    "cost",
    "eval",
    "sdk",
    "prompt",
)
# Greek stems, folded (no accents, lower case), with the word that is shown for each. The same parts
# of the harness, in Greek.
TOPICS_EL: Final = (
    ("εργαλ", "εργαλεία"),
    ("μνημ", "μνήμη"),
    ("πρακτορ", "πράκτορες"),
    ("δικαιωμ", "δικαιώματα"),
    ("προσθετ", "πρόσθετα"),
    ("δεξιοτ", "δεξιότητες"),
    ("μοντελ", "μοντέλα"),
    ("συνεδρ", "συνεδρίες"),
    ("κοστ", "κόστος"),
)
_LABEL_OF: Final = {stem: label for stem, label in TOPICS_EL}
_TOPIC: Final = re.compile(r"(?<!\w)(" + "|".join(TOPICS_EN + tuple(_LABEL_OF)) + ")")


@dataclass(frozen=True, slots=True)
class Verdict:
    keep: bool
    # One of: relevant, no_version, no_source, wrong_date, future_date, too_old, no_topic.
    code: str
    reason_en: str
    reason_el: str


def judge(item: Item, policy: HostPolicy, now: datetime) -> Verdict:
    """The verdict for one item, under the policy of the reader and the time of the clock."""
    if item.version is None:
        return _no(
            "no_version",
            "The item names no version, so it is no release.",
            "Το στοιχείο δεν αναφέρει έκδοση, άρα δεν είναι κυκλοφορία.",
        )
    if not _allowed_source(item.link, policy):
        return _no(
            "no_source",
            "The item has no secure source address on the feed's own host.",
            "Το στοιχείο δεν έχει ασφαλή διεύθυνση πηγής στον ίδιο κεντρικό υπολογιστή.",
        )
    if item.published is not None:
        when = parse_when(item.published)
        if when is None:
            return _no(
                "wrong_date",
                "The date of the item is not a date, so it is refused.",
                "Η ημερομηνία του στοιχείου δεν είναι ημερομηνία, άρα απορρίπτεται.",
            )
        if when > now + MAX_FUTURE:
            return _no(
                "future_date",
                "The date of the item lies in the future, so it is refused.",
                "Η ημερομηνία του στοιχείου είναι στο μέλλον, άρα απορρίπτεται.",
            )
        if now - when > MAX_AGE:
            return _no(
                "too_old",
                "The item is older than a year and a bit, so it is no news.",
                "Το στοιχείο είναι παλαιότερο από ένα χρόνο, άρα δεν είναι νέο.",
            )
    topic = _topic_of(item)
    if topic is None:
        return _no(
            "no_topic",
            "No part of the harness is named in the item.",
            "Το στοιχείο δεν αναφέρει κανένα μέρος του harness.",
        )
    return Verdict(
        keep=True,
        code="relevant",
        reason_en=f"The item names the part «{topic}» of the harness.",
        reason_el=f"Το στοιχείο αναφέρει το μέρος «{topic}» του harness.",
    )


def parse_when(text: str) -> datetime | None:
    """The moment of a date in ISO 8601 or RFC 822, in UTC. A text that is no date gives None."""
    value = text.strip()
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        try:
            moment = email.utils.parsedate_to_datetime(value)
        except (TypeError, ValueError):
            return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


def fold(text: str) -> str:
    """The text for matching: decomposed, with invisible signs and accents removed, in lower case.
    A zero width letter inside a word therefore does not hide the word."""
    decomposed = unicodedata.normalize("NFD", text)
    kept = "".join(
        sign for sign in decomposed if unicodedata.category(sign) not in ("Cf", "Mn", "Cc")
    )
    return kept.casefold()


def _allowed_source(link: str | None, policy: HostPolicy) -> bool:
    """True when the source is https, as the kernel requires of a card, on a host of the policy."""
    return link is not None and link.startswith("https://") and host_of(link) in policy.hosts


def _topic_of(item: Item) -> str | None:
    """The first topic word of the item, as it is shown: the Greek word for a Greek stem."""
    found = _TOPIC.search(fold(f"{item.title} {item.body}"))
    if found is None:
        return None
    return _LABEL_OF.get(found.group(1), found.group(1))


def _no(code: str, reason_en: str, reason_el: str) -> Verdict:
    return Verdict(keep=False, code=code, reason_en=reason_en, reason_el=reason_el)
