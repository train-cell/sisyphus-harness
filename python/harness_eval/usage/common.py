"""Shared rules of the usage normalizer: what counts as a count, and how a Usage is built.

The numbers come from the output of a program that may print anything. A number that a record
cannot hold becomes unknown, never an error and never another number. Whoever wants to know which
ones were refused asks with `refused_numbers`.
"""

from __future__ import annotations

import json
import math
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from harness_protocol.run_generated import Usage

# What the contract can hold (`schemas/`): every reader of a record keeps these numbers exactly.
MAX_COUNT = 9_007_199_254_740_991
MAX_COST_USD = 100_000.0
# No count has more digits. Python itself refuses to read a number of more than 4300.
MAX_DIGITS = 20

_refused: ContextVar[dict[str, None] | None] = ContextVar("refused", default=None)


class UsageError(Exception):
    """A refused price table or input. The code is stable; the message holds no secret."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


@contextmanager
def refused_numbers() -> Iterator[dict[str, None]]:
    """Collect what becomes unknown inside this block because no record can hold it: one text for
    each name, in the order in which they were met."""
    found: dict[str, None] = {}
    token = _refused.set(found)
    try:
        yield found
    finally:
        _refused.reset(token)


def _refuse(name: str, limit: str) -> None:
    found = _refused.get()
    if found is not None:
        found[f"ERR_NUMBER_REFUSED: {name} is not {limit}, so it is unknown"] = None


def count(value: object, name: str = "a count") -> int | None:
    """A reported count is a whole number that a record can hold. Anything else is unknown, never
    0. A count that is not there is no news; any other value is refused by its name."""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= MAX_COUNT:
        _refuse(name, f"a whole number from 0 to {MAX_COUNT}")
        return None
    return value


def dollars(value: float | None, name: str = "cost_usd") -> float | None:
    """A cost that a record can hold, or None."""
    if value is None:
        return None
    if not math.isfinite(value) or not 0 <= value <= MAX_COST_USD:
        _refuse(name, f"an amount from 0 to {MAX_COST_USD:.0f} dollars")
        return None
    return value


def _whole(digits: str) -> int:
    if len(digits) <= MAX_DIGITS:
        return int(digits)
    return -1 if digits.startswith("-") else MAX_COUNT + 1


def _each_once(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    found = dict(pairs)
    if len(found) != len(pairs):
        raise ValueError("a name stands twice in one object")
    return found


def read_json(text: str, *, each_name_once: bool = False) -> Any:
    """JSON that a program printed. A number that is too long for every count becomes one that
    every count refuses, so that it costs only itself and not the whole output."""
    hook = _each_once if each_name_once else None
    return json.loads(text, parse_int=_whole, object_pairs_hook=hook)


def count_at(raw: Mapping[str, object], *path: str) -> int | None:
    """The count at a path of keys; a missing key or a non-object on the way is unknown."""
    node: object = raw
    for name in path:
        if not isinstance(node, Mapping):
            return None
        node = node.get(name)
    return count(node, ".".join(path))


def make_usage(
    uncached: int | None,
    cached: int | None,
    output: int | None,
    *,
    cache_write: int | None = None,
    reasoning: int | None = None,
    cost: float | None = None,
    cost_source: str | None = None,
) -> Usage:
    """A Usage record. `cache_write` is the part of `uncached` that was written to the cache. A sum
    that is too large for the record is unknown, like every other number that it cannot hold.
    Optional fields that are unknown are left out, because the schema refuses an explicit null for
    them."""
    cost = dollars(cost)
    data: dict[str, Any] = {
        "input_uncached_tokens": count(uncached, "input_uncached_tokens"),
        "input_cached_tokens": count(cached, "input_cached_tokens"),
        "output_tokens": count(output, "output_tokens"),
        "cost_usd": cost,
    }
    if (cache_write := count(cache_write, "cache_write_tokens")) is not None:
        data["cache_write_tokens"] = cache_write
    if (reasoning := count(reasoning, "reasoning_tokens")) is not None:
        data["reasoning_tokens"] = reasoning
    if cost_source is not None:
        data["cost_source"] = cost_source
    return Usage.model_validate(data)
