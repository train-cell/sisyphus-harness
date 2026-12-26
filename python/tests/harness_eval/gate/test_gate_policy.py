"""The rules of the gate (plan §10.3): what the file says is what the plan says, and a file with one
thing wrong lets nothing pass."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.errors import GateError
from harness_eval.gate.policy import PLACE, load, parse

type Data = dict[str, Any]
RAW = PLACE.read_bytes()


def edited(change: Callable[[Data], object]) -> bytes:
    data: Data = json.loads(RAW)
    change(data)
    raw = json.dumps(data).encode()
    assert raw != json.dumps(json.loads(RAW)).encode()
    return raw


def to(value: object, *place: str) -> Callable[[Data], object]:
    """Sets the value at this place."""

    def change(data: Data) -> None:
        *way, last = place
        for name in way:
            data = data[name]
        data[last] = value

    return change


def without(*place: str) -> Callable[[Data], object]:
    def change(data: Data) -> None:
        *way, last = place
        for name in way:
            data = data[name]
        del data[last]

    return change


def test_the_file_says_what_the_plan_says() -> None:
    rules = load()
    decides = {ring: one.decides for ring, one in rules.rings.items()}
    assert decides == {"ring_1": "owner_merge", "ring_2a": "automatic", "ring_2b": "owner"}
    assert {ring: one.negative_tests for ring, one in rules.rings.items()} == {
        "ring_1": 10,
        "ring_2a": 0,
        "ring_2b": 10,
    }
    alone = rules.rings["ring_2a"]
    assert (alone.needs_seal, alone.needs_switch, alone.canary) == (True, True, "before_default")
    assert (rules.regression.margin, rules.regression.pairs) == (0.1, 125)
    assert (rules.private.looks_per_candidate, rules.sealed.looks_per_batch) == (1, 1)
    assert (rules.protected.repetitions, rules.protected.fewer) == (9, 2)
    assert (rules.sealed.families, rules.sealed.repetitions) == (10, 3)
    assert (rules.drift.promotions, rules.drift.margin, rules.drift.pairs) == (10, 0.05, 500)
    assert (rules.canary.share, rules.canary.sessions, rules.canary.looks) == (0.2, 20, 20)


def alone(ring: str) -> Callable[[Data], object]:
    """This ring decides alone too, with the seal and the switch that this needs."""

    def change(data: Data) -> None:
        data["rings"][ring] |= {"decides": "automatic", "needs_seal": True, "needs_switch": True}

    return change


@pytest.mark.parametrize(
    "change",
    [
        # Nobody else decides alone, and nothing decides alone without the owner.
        alone("ring_1"),
        alone("ring_2b"),
        to("automatic", "rings", "ring_1", "decides"),
        to("automatic", "rings", "ring_2b", "decides"),
        to("nobody", "rings", "ring_1", "decides"),
        to(False, "rings", "ring_2a", "needs_seal"),
        to(False, "rings", "ring_2a", "needs_switch"),
        to("none", "rings", "ring_2a", "canary"),
        to(0, "rings", "ring_2a", "author_level"),
        to(0, "rings", "ring_1", "critic_level"),
        to(3, "rings", "ring_1", "author_level"),
        # Smaller samples and wider margins prove less than they say.
        to(0.2, "regression", "margin"),
        to(124, "regression", "pairs"),
        to(28, "regression", "families"),
        to(2, "regression", "repetitions"),
        to(4.5, "regression", "limit_factor"),
        to(0.9, "regression", "most_growth"),
        to(124, "private", "pairs"),
        to(28, "private", "families"),
        to(2, "private", "looks_per_candidate"),
        to(2, "sealed", "looks_per_candidate"),
        to(2, "sealed", "looks_per_batch"),
        to(0, "sealed", "families"),
        # A second look that finds no loss, or none that is looked for.
        to(2, "protected", "repetitions"),
        to(0, "protected", "fewer"),
        to(3, "protected", "fewer"),
        to(0, "protected", "level"),
        to(0.6, "protected", "level"),
        without("protected"),
        to(1.1, "benefit", "target"),
        to(0, "benefit", "level"),
        to(0.6, "rollback", "margin"),
        to(0.1, "drift", "margin"),
        to(499, "drift", "pairs"),
        to(0, "drift", "most_lost"),
        to(19, "canary", "looks"),
        to(0, "canary", "days"),
        to(0, "shadow", "sessions"),
        # Another form.
        to("promotion_policy/2", "format"),
        to(1, "more"),
        to(1, "critic", "more"),
        to({}, "rings", "ring_0"),
        to("125", "regression", "pairs"),
        to(True, "regression", "pairs"),
        to(1, "rings", "ring_2a", "needs_seal"),
        to(None, "critic"),
        to(-1, "critic", "most_letters"),
        to(10**9, "critic", "most_letters"),
        without("rings", "ring_1"),
        without("regression", "margin"),
        without("sealed"),
        without("format"),
    ],
)
def test_one_wrong_thing_closes_the_gate(change: Callable[[Data], object]) -> None:
    with pytest.raises(GateError) as closed:
        parse(edited(change))
    assert closed.value.code == "ERR_GATE_CLOSED"


@pytest.mark.parametrize(
    "raw",
    [b"", b"[]", b"null", RAW[:-3], b"\xff" + RAW, b"[" * 100_000,
     RAW.replace(b'"format"', b'"format": "promotion_policy/1", "format"')],
)  # fmt: skip
def test_a_damaged_file_closes_the_gate(raw: bytes) -> None:
    with pytest.raises(GateError) as closed:
        parse(raw)
    assert closed.value.code == "ERR_GATE_CLOSED"


def test_a_missing_file_closes_the_gate(tmp_path: Path) -> None:
    with pytest.raises(GateError) as closed:
        load(tmp_path / "promotion.json")
    assert closed.value.code == "ERR_GATE_CLOSED"
