"""The JSON release lists: what an item keeps, and what is refused because its shape is not
known."""

from __future__ import annotations

import json

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.radar.parse_json import parse_json
from tests.harness_evolve.radar.saved import sample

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


def test_the_list_of_several_products_becomes_items_with_whole_addresses() -> None:
    feed = "https://feed.example.com/api/releases.json"
    hub, cli = parse_json(sample("products.synthetic.json", BASE), feed).items
    assert (hub.title, hub.version, hub.published) == ("hub 2.43.1", "2.43.1", "2026-12-24")
    assert hub.link == "https://feed.example.com/docs/changelog/?tab=app#rel-hub-2.43.1"
    assert hub.body == "The agent keeps its context after a restart"
    # The same number of another product is another release.
    assert (cli.title, cli.version) == ("cli 2.43.1", "2.43.1")
    assert cli.link != hub.link


def test_a_link_that_nobody_can_read_leaves_the_item_without_a_source() -> None:
    body = b'{"releases": [{"version": "1.0.0", "title": "a tool", "url": "https://[x"}]}'
    [item] = parse_json(body, BASE).items
    assert item.link is None


def test_the_launch_of_a_model_keeps_its_place_in_the_list() -> None:
    """Such a release has a `link` to an article too, and the news of a model is the largest."""
    launch = {
        "product": "hub",
        "version": "2.44.0",
        "date": "2026-12-25",
        "summary": "A new model",
        "description": "The agent works with a new model",
        "isModelLaunch": True,
        "surfaces": ["app", "cli"],
        "link": "https://another.example/blog/new-model",
        "url": "/docs/changelog/?tab=app#rel-hub-2.44.0",
    }
    body = json.dumps({"releases": [launch]}).encode()
    (item,) = parse_json(body, f"{BASE}/api/releases.json").items
    assert item.link == f"{BASE}/docs/changelog/?tab=app#rel-hub-2.44.0"
    assert item.body == "A new model\nThe agent works with a new model"


def test_a_sign_that_is_none_is_shown_as_such() -> None:
    """Half of a pair cannot be written in UTF-8, so nobody could keep a card with it."""
    row = r'{"version": "1.0.0", "title": "a \ud800 tool", "body": "\udfffb", "url": "/r"}'
    (item,) = parse_json(f'{{"releases": [{row}]}}'.encode(), BASE).items
    assert (item.title, item.body) == ("a \ufffd tool", "\ufffdb")
