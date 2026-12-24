"""Helpers for the radar tests: the synthetic samples of each feed format, and the real kernel in a
temporary home. A sample names its own address as `FEED_BASE`; the tests put the address of the
feed in its place, so that every link of an item stays on the feed's own host."""

from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_protocol.client import KernelClient
from tests.harness_protocol.client_support import kill_kernel, make_home, remove_homes, start_kernel

SAMPLES: Final[Path] = Path(__file__).resolve().parent / "samples"
FEED_BASE_TOKEN: Final = "FEED_BASE"


def sample(name: str, base: str) -> bytes:
    """A saved sample of a feed, with its own address filled in."""
    text = (SAMPLES / name).read_text(encoding="utf-8")
    return text.replace(FEED_BASE_TOKEN, base.rstrip("/")).encode("utf-8")


def sample_names() -> list[str]:
    """The names of all saved samples, in order."""
    return sorted(path.name for path in SAMPLES.iterdir() if path.is_file())


@dataclass(frozen=True)
class Kernel:
    """A real kernel in a temporary home, and a client of it as the system."""

    home: Path
    system: KernelClient


@contextmanager
def a_kernel() -> Iterator[Kernel]:
    """Starts the real kernel in a fresh home, and stops it when the test ends."""
    home = make_home()
    child = start_kernel(home)
    try:
        with KernelClient.connect(home, "system") as system:
            yield Kernel(home, system)
    finally:
        kill_kernel(child)
        remove_homes()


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
    system.call("flags.set", params)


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
