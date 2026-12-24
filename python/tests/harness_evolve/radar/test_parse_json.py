"""The JSON release lists: what an item keeps, and what is refused because its shape is not
known."""

from __future__ import annotations

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.parse_json import parse_json
from tests.harness_evolve.radar.radar_support import sample

BASE = "https://feed.example.com"


def test_json_release_list_becomes_items() -> None:
    parsed = parse_json(sample("releases.synthetic.json", BASE), BASE)
    first, second = parsed.items
    assert first.version == "0.9.0"
    assert first.link == "https://feed.example.com/releases/0.9.0"
    assert first.published == "2026-12-18"
    assert first.title == "Sandbox and permission prompts"
    assert "permission prompt" in first.body
    assert "δικαιωμάτων" in first.body
    assert second.version == "0.8.2"


@pytest.mark.parametrize(
    "shape",
    [b'{"something": 1}', b"[1, 2]", b'{"releases": [1]}', b'{"releases": [{"version": 3}]}'],
)
def test_a_shape_that_is_not_known_is_refused(shape: bytes) -> None:
    with pytest.raises(EvolveFailure) as refused:
        parse_json(shape, BASE)
    assert refused.value.code == "ERR_FEED_SHAPE"


def test_damaged_json_and_numbers_that_are_not_numbers_are_refused() -> None:
    for body in (b'{"releases": [', b'{"releases": [NaN]}', b"[" * 100_000):
        with pytest.raises(EvolveFailure) as refused:
            parse_json(body, BASE)
        assert refused.value.code == "ERR_FEED_DAMAGED"


def test_text_that_is_not_utf8_is_refused() -> None:
    with pytest.raises(EvolveFailure) as refused:
        parse_json(b'{"releases": [{"version": "1.0.0", "title": "\xff"}]}', BASE)
    assert refused.value.code == "ERR_FEED_DAMAGED"
