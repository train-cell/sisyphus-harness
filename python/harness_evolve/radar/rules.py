"""The fixed rules that decide whether an item becomes an idea card (plan §10.2).

The rules are read in order, and the first one that decides gives the answer, with its reason in
English and in Greek. No model is asked. Text that a feed wrote is only read here: a topic word
in it makes an item relevant, and an instruction in it changes nothing (see text.py).
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Final

from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.address import HostPolicy, address_of
from harness_evolve.radar.dates import parse_when
from harness_evolve.radar.item import Item
from harness_evolve.radar.sources import Feed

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


# The signs of a version for testers, in its number or its tag: 0.9.0-alpha.17, canary.20261224.
_EARLY: Final = re.compile(
    r"(?<![a-z])(alpha|beta|canary|nightly|preview|rc|pre|prerelease|dev|next|snapshot)(?![a-z])",
    re.I,
)
_SPACES: Final = re.compile(r"\s+")
# Letters without a picture. The other signs that nobody sees are known by their kind.
FILLERS: Final = frozenset("\u115f\u1160\u2800\u3164\uffa0")
# Steps out of the folder, also written with the numbers of the signs.
_UPWARDS: Final = re.compile(r"(?:^|/)(?:\.|%2e){1,2}(?:/|$)|%2f|%5c", re.I)


@dataclass(frozen=True, slots=True)
class Verdict:
    keep: bool
    # One of: relevant, no_version, early, no_source, wrong_date, future_date, too_old, no_topic.
    code: str
    reason_en: str
    reason_el: str


def judge(item: Item, feed: Feed, policy: HostPolicy, now: datetime) -> Verdict:
    """The verdict for one item of this feed, at the time of the clock."""
    if item.version is None:
        return _no(
            "no_version",
            "The item names no version, so it is no release.",
            "Το στοιχείο δεν αναφέρει έκδοση, άρα δεν είναι κυκλοφορία.",
        )
    if _is_early(item):
        return _no(
            "early",
            "The version is one for testers, not a release.",
            "Η έκδοση είναι για δοκιμαστές, όχι κυκλοφορία.",
        )
    if source_of(item, feed, policy) is None:
        return _no(
            "no_source",
            "The item has no secure source address on the feed's own host.",
            "Το στοιχείο δεν έχει ασφαλή διεύθυνση πηγής στον ιστότοπο της ροής του.",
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
                "The item is older than 400 days, so it is no news.",
                "Το στοιχείο είναι παλαιότερο από 400 ημέρες, άρα δεν είναι νέο.",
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


def fold(text: str) -> str:
    """The text for matching: decomposed, with invisible signs and accents removed, in lower case.
    A zero width letter inside a word therefore does not hide the word. The end of a line is a
    control sign too, and stays as a space: without it the words of two lines would be one."""
    decomposed = unicodedata.normalize("NFD", _SPACES.sub(" ", text))
    kept = "".join(
        sign
        for sign in decomposed
        if sign not in FILLERS and unicodedata.category(sign) not in ("Cf", "Mn", "Cc")
    )
    return kept.casefold()


def source_of(item: Item, feed: Feed, policy: HostPolicy) -> str | None:
    """The address of the item, if it is https and lies where this feed has its releases."""
    secure = replace(policy, schemes=("https",))
    try:
        place = address_of(item.link or "", secure)
        host = address_of(feed.url, policy).host
    except EvolveFailure:
        # intentionally ignored: None says that this item has no source that a card may name.
        return None
    is_there = place.host == host and place.path.startswith(feed.below)
    return place.text if is_there and not _UPWARDS.search(place.path) else None


def _is_early(item: Item) -> bool:
    """A version for testers. Some projects make several of them every day."""
    title = next((word for word in item.title.split() if item.version and item.version in word), "")
    return any(_EARLY.search(one) for one in (item.version or "", item.tag, title))


def _topic_of(item: Item) -> str | None:
    """The first topic word of the item, as it is shown: the Greek word for a Greek stem."""
    found = _TOPIC.search(fold(f"{item.title} {item.body}"))
    if found is None:
        return None
    return _LABEL_OF.get(found.group(1), found.group(1))


def _no(code: str, reason_en: str, reason_el: str) -> Verdict:
    return Verdict(keep=False, code=code, reason_en=reason_en, reason_el=reason_el)
