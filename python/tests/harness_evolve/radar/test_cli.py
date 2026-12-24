"""The terminal `ideas` lists the cards in Greek, English or both, and only reads (plan §0, §10.2).

The command runs as its own process against the real kernel. The ledger is read before and after,
and it must be the same."""

from __future__ import annotations

import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from harness_evolve.radar.cards import record
from harness_evolve.radar.item import Item, Parsed
from harness_evolve.radar.sources import HostPolicy
from tests.harness_evolve.radar.radar_support import a_kernel, ledger_tables

PYTHON_FOLDER = Path(__file__).parents[3]
POLICY = HostPolicy(schemes=("https",), hosts=frozenset({"feed.example.com"}))
NOW = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)


def run_ideas(home: Path, lang: str) -> str:
    """The terminal's output for one language, from a process of its own."""
    command = [
        sys.executable,
        "-m",
        "harness_evolve.radar",
        "ideas",
        "--home",
        str(home),
        "--lang",
        lang,
    ]
    done = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        env={**os.environ, "PYTHONPATH": str(PYTHON_FOLDER)},
        check=False,
        timeout=120,
    )
    assert done.returncode == 0, done.stderr
    return done.stdout


def test_the_terminal_lists_the_cards_in_greek_english_or_both_and_only_reads() -> None:
    item = Item(
        version="2.1.0",
        title="Release 2.1.0: εργαλεία",
        link="https://feed.example.com/notes/2.1.0",
        published="2026-12-20",
        body="Εργαλεία: ταχύτερα.",
        statements=(),
    )
    with a_kernel() as kernel:
        record(kernel.system, Parsed(items=(item,)), POLICY, NOW)
        before = ledger_tables(kernel.home)
        greek = run_ideas(kernel.home, "el")
        english = run_ideas(kernel.home, "en")
        both = run_ideas(kernel.home, "both")
        assert ledger_tables(kernel.home) == before
    assert "Ιδέες" in greek and "Ideas" not in greek
    assert "Ideas" in english and "Ιδέες" not in english
    assert "Ιδέες / Ideas (1)" in both
    assert "Release 2.1.0" in greek and "Release 2.1.0" in english
