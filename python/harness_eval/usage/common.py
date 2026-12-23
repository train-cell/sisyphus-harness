"""Shared rules of the usage normalizer: what counts as a count, and how a Usage is built."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from harness_protocol.run_generated import Usage


class UsageError(Exception):
    """A refused price table or input. The code is stable; the message holds no secret."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def count(value: object) -> int | None:
    """A reported count is a whole number of zero or more. Anything else is unknown, never 0."""
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def count_at(raw: Mapping[str, object], *path: str) -> int | None:
    """The count at a path of keys; a missing key or a non-object on the way is unknown."""
    node: object = raw
    for name in path:
        if not isinstance(node, Mapping):
            return None
        node = node.get(name)
    return count(node)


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
    """A Usage record. `cache_write` is the part of `uncached` that was written to the cache.
    Optional fields that are unknown are left out, because the schema refuses an explicit null for
    them."""
    data: dict[str, Any] = {
        "input_uncached_tokens": uncached,
        "input_cached_tokens": cached,
        "output_tokens": output,
        "cost_usd": cost,
    }
    if cache_write is not None:
        data["cache_write_tokens"] = cache_write
    if reasoning is not None:
        data["reasoning_tokens"] = reasoning
    if cost_source is not None:
        data["cost_source"] = cost_source
    return Usage.model_validate(data)
