"""Totals over calls (plan H8). One unknown part makes the total unknown; nothing is guessed."""

from __future__ import annotations

from collections.abc import Iterable

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import make_usage
from harness_eval.usage.prices import LOCAL


def add_counts(left: int | None, right: int | None) -> int | None:
    if left is None or right is None:
        return None
    return left + right


def _sum(values: list[int | None]) -> int | None:
    total: int | None = 0
    for value in values:
        total = add_counts(total, value)
    return total


def total_usage(calls: Iterable[Usage]) -> Usage:
    """The sum of several calls. A call with an unknown count makes that field unknown. Costs add
    up only when every call has one from the same source. When every call was local, the total is
    local too: it has no cost, and it says why."""
    items = list(calls)
    sources = {item.cost_source for item in items}
    costs = [item.cost_usd for item in items]
    cost: float | None = None
    source: str | None = None
    if len(sources) == 1 and all(value is not None for value in costs):
        cost = float(sum(value for value in costs if value is not None))
        source = next(iter(sources))
    elif sources == {LOCAL}:
        source = LOCAL
    return make_usage(
        _sum([item.input_uncached_tokens for item in items]),
        _sum([item.input_cached_tokens for item in items]),
        _sum([item.output_tokens for item in items]),
        cache_write=_sum([item.cache_write_tokens for item in items]) if items else None,
        reasoning=_sum([item.reasoning_tokens for item in items]),
        cost=cost,
        cost_source=source,
    )
