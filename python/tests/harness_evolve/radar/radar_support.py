"""Helpers for the radar tests: the real kernel in a temporary home, and what stands in it."""

from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from harness_evolve.clock import SimClock
from harness_evolve.radar.address import HostPolicy
from harness_evolve.radar.cards import record
from harness_evolve.radar.http import NetworkTransport
from harness_evolve.radar.item import Item, Parsed
from harness_evolve.radar.schedule import RADAR_SWITCH, PassReport, Radar
from harness_evolve.radar.sources import Feed
from harness_protocol.client import KernelClient
from tests.harness_evolve.radar.feed_site import FeedSite
from tests.harness_memory.memory_support import Lab, a_lab

# The real kernel in a fresh home. It ends with the test.
a_kernel = contextmanager(a_lab)


def read_from(
    site: FeedSite, home: Path, system: KernelClient, clock: SimClock, feeds: Sequence[Feed]
) -> PassReport:
    """One pass of a radar that has just been started, as each night has one."""
    return Radar(system, home, clock, NetworkTransport(), feeds, site.policy).run_pass()


def card_of(lab: Lab, body: str) -> str:
    """One item of a feed as a card. The same item is the same card."""
    base = "https://feed.example.com"
    feed = Feed("test", "Test feed", f"{base}/feed", "json", "test", "MIT")
    item = Item("2.1.0", "Release 2.1.0 with hooks", f"{base}/notes/2.1.0", None, body)
    policy = HostPolicy(("https",), frozenset({"feed.example.com"}))
    done = record(lab.system, Parsed((item,)), feed, policy, datetime.now(UTC))
    [idea_id] = done.cards or done.known
    return idea_id


def all_cards(system: KernelClient) -> list[dict[str, Any]]:
    """Every idea card in the kernel, read a page at a time."""
    cards: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        page = system.call("ideas.list", {"limit": 50, "cursor": cursor})
        cards.extend(page["items"])
        cursor = page["next_cursor"]
        if cursor is None:
            return cards


def switched_on(lab: Lab) -> None:
    """Both words of the owner: the switch of the radar, and that evolution may run at all."""
    lab.owner.call("guards.set_killswitch", {"evolution_enabled": True, "growth_enabled": False})
    set_switch(lab.system, RADAR_SWITCH, True)


def set_switch(system: KernelClient, flag_id: str, is_on: bool) -> None:
    """Sets a switch for every model, as the owner does. Its benefit is not proven."""
    value: dict[str, Any] = {"kind": "switch", "value": is_on}
    off: dict[str, Any] = {"kind": "switch", "value": False}
    params: dict[str, Any] = {
        "flag_id": flag_id,
        "model_id": "*",
        "value": value,
        "default_value": off,
        "proven_benefit": False,
    }
    known = system.call("flags.list", {})["items"]
    before = next((row["updated_at"] for row in known if row["flag_id"] == flag_id), None)
    system.call("flags.set", params if before is None else {**params, "expected": before})


LEDGER: Final = "state/ledger.sqlite"


def ledger_tables(home: Path) -> dict[str, list[tuple[Any, ...]]]:
    """Every row of every table of the ledger, read without changing the file."""
    connection = sqlite3.connect(f"file:{home / LEDGER}?mode=ro", uri=True)
    try:
        names = [
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
                " ORDER BY name"
            )
        ]
        return {
            name: sorted(connection.execute(f'SELECT * FROM "{name}"').fetchall(), key=repr)
            for name in names
        }
    finally:
        connection.close()


def home_files(home: Path) -> dict[str, tuple[int, str]]:
    """The size and digest of every file of the home. The kernel's log and its run folder (socket
    and tokens) are left out, and so is the ledger, which `ledger_tables` reads row by row."""
    files: dict[str, tuple[int, str]] = {}
    for path in sorted(home.rglob("*")):
        if not path.is_file():
            continue
        name = path.relative_to(home).as_posix()
        if name.startswith(("logs/", "run/", LEDGER)):
            continue
        data = path.read_bytes()
        files[name] = (len(data), hashlib.sha256(data).hexdigest())
    return files
