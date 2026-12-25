"""The feeds that the radar reads (plan §10.2, Appendix F), and what is known about each of them.

The list is the one policy for where the radar may connect (plan §16.3). Nothing that a feed says
adds an address to it. The licence is the one of the project, as the plan has noted it from the
project's own files (§3.1), because whoever writes a release may write any words into it.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from harness_evolve.radar.address import HostPolicy, address_of
from harness_evolve.radar.license import UNKNOWN

# The name that the reader sends to a feed. It says what the reader is and nothing about the owner.
CLIENT_NAME: Final = "harness-radar"


@dataclass(frozen=True, slots=True)
class Feed:
    feed_id: str
    name: str
    url: str
    # One of: atom, rss, json, markdown.
    kind: str
    # How and when somebody has looked at the address.
    noted: str
    # The licence of the project whose news it has. `unknown` allows ideas and no code.
    licence: str = UNKNOWN
    # The source of each card begins with this path, on the host of the feed.
    below: str = "/"


_READ: Final = "docs/PLAN.md Appendix F; a person looked at the page on 2026-12-24"
_RULE: Final = "docs/PLAN.md Appendix F; the address follows the rule of GitHub, nobody has read it"


def _github(feed_id: str, name: str, project: str, licence: str, noted: str) -> Feed:
    below = f"/{project}/releases/"
    address = f"https://github.com/{project}/releases.atom"
    return Feed(feed_id, name, address, "atom", noted, licence, below)


FEEDS: Final[tuple[Feed, ...]] = (
    Feed(
        "claude-code",
        "Claude Code",
        "https://code.claude.com/docs/en/changelog.md",
        "markdown",
        _READ,
        below="/docs/en/changelog",
    ),
    Feed(
        "antigravity",
        "Antigravity",
        "https://antigravity.google/api/releases.json",
        "json",
        _READ,
        below="/docs/changelog/",
    ),
    _github("codex", "Codex", "openai/codex", "Apache-2.0", _READ),
    _github("pi", "Pi", "earendil-works/pi", "MIT", _RULE),
    _github("oh-my-pi", "oh-my-pi", "can1357/oh-my-pi", "MIT", _READ),
    _github("hermes", "Hermes", "NousResearch/hermes-agent", "MIT", _READ),
)
_HTTPS_ANYWHERE: Final = ("code.claude.com", "antigravity.google", "github.com")


def production_policy() -> HostPolicy:
    """The policy of a live read: https, and the hosts of the feeds in the list."""
    policy = HostPolicy(schemes=("https",), hosts=frozenset(_HTTPS_ANYWHERE))
    for feed in FEEDS:
        address_of(feed.url, policy)
    return policy
