"""The saved samples of the feeds: each one is written by hand, marked `synthetic`, and is read
by the parser of its format. No test reads the network instead of them."""

from __future__ import annotations

from harness_evolve.radar.parse_json import parse_json
from harness_evolve.radar.parse_markdown import parse_markdown
from harness_evolve.radar.parse_xml import parse_xml
from tests.harness_evolve.radar.radar_support import SAMPLES, sample, sample_names

BASE = "https://feed.example.com"
READERS = {
    ".xml": lambda body: parse_xml(body, BASE),
    ".json": lambda body: parse_json(body, BASE),
    ".md": lambda body: parse_markdown(body, BASE),
}


def test_every_sample_is_marked_synthetic_and_is_read() -> None:
    names = sample_names()
    assert names, "the samples are missing"
    for name in names:
        assert ".synthetic." in name
        text = (SAMPLES / name).read_text(encoding="utf-8")
        assert "synthetic" in text
        suffix = "." + name.rsplit(".", 1)[-1]
        parsed = READERS[suffix](sample(name, BASE))
        assert parsed.items, f"{name} has no item"
