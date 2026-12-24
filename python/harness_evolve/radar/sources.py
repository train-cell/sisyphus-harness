"""The feeds that the radar reads, and the one policy for where it may connect (plan §10.2, §16.3).

Only an address that the docs write down is in the list. The docs are docs/PLAN.md, Appendix F. The
other feeds of the plan have no address written down, so they are named here with the reason, and
they are not read until an address is known (see the trace, row R30).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

# The name that the reader sends to a feed. It says what the reader is and nothing about the owner.
CLIENT_NAME: Final = "harness-radar"


@dataclass(frozen=True, slots=True)
class Feed:
    feed_id: str
    name: str
    url: str
    # One of: atom, rss, json, markdown.
    kind: str
    # Where the address is written down.
    noted: str


@dataclass(frozen=True, slots=True)
class HostPolicy:
    """Where a reader may connect: these schemes and these host names, and no others."""

    schemes: tuple[str, ...]
    hosts: frozenset[str]


_NOTED: Final = "docs/PLAN.md Appendix F, public release feeds; read 2026-12-24, not fetched"

FEEDS: Final[tuple[Feed, ...]] = (
    Feed(
        "claude-code",
        "Claude Code",
        "https://code.claude.com/docs/en/changelog.md",
        "markdown",
        _NOTED,
    ),
    Feed(
        "antigravity",
        "Antigravity",
        "https://antigravity.google/api/releases.json",
        "json",
        _NOTED,
    ),
)

# Feeds of the plan without a written address: name, and why they are not read.
WITHOUT_ADDRESS: Final[tuple[tuple[str, str, str], ...]] = (
    ("codex", "Codex", "the plan names its GitHub releases, but no address is written down"),
    ("pi", "Pi", "the plan names its GitHub releases, but neither the repository nor an address"),
    ("oh-my-pi", "oh-my-pi", "the repository is written down (can1357/oh-my-pi), not a feed"),
    ("hermes", "Hermes", "the repository is written down (NousResearch/hermes-agent), not a feed"),
)


def production_policy() -> HostPolicy:
    """The policy of a live read: https, and the hosts of the feeds in the list."""
    hosts = frozenset(host_of(feed.url) for feed in FEEDS)
    return HostPolicy(schemes=("https",), hosts=hosts)


def host_of(url: str) -> str:
    """The host name of an address, in lower case, without a port."""
    rest = url.split("://", 1)[-1]
    return rest.split("/", 1)[0].split("@")[-1].split(":", 1)[0].lower()
