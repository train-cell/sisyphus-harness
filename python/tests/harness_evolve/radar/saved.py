"""The saved samples of the feeds, each in the shape of a real one and written by hand. A sample
names its own address as `FEED_BASE`. The tests put the address of the feed in its place, so that
every link of an item stays on the feed's own host."""

from __future__ import annotations

from pathlib import Path
from typing import Final

SAMPLES: Final[Path] = Path(__file__).resolve().parent / "samples"
FEED_BASE_TOKEN: Final = "FEED_BASE"


def sample(name: str, base: str) -> bytes:
    """A saved sample of a feed, with its own address filled in."""
    text = (SAMPLES / name).read_text(encoding="utf-8")
    return text.replace(FEED_BASE_TOKEN, base.rstrip("/")).encode("utf-8")


def sample_names() -> list[str]:
    """The names of all saved samples, in order."""
    return sorted(path.name for path in SAMPLES.iterdir() if path.is_file())
