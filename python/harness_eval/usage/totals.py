"""Totals over calls (plan H8). One unknown part makes the total unknown; nothing is guessed."""

from __future__ import annotations

from collections.abc import Iterable

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import dollars, make_usage
from harness_eval.usage.prices import LOCAL


def add_counts(left: int | None, right: int | None) -> int | None:
    if left is None or right is None:
        return None
    return left + right


def sum_counts(values: Iterable[int | None]) -> int | None:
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
        cost = dollars(float(sum(value for value in costs if value is not None)))
        source = next(iter(sources)) if cost is not None else None
    elif sources == {LOCAL}:
        source = LOCAL
    return make_usage(
        sum_counts([item.input_uncached_tokens for item in items]),
        sum_counts([item.input_cached_tokens for item in items]),
        sum_counts([item.output_tokens for item in items]),
        cache_write=sum_counts([item.cache_write_tokens for item in items]) if items else None,
        reasoning=sum_counts([item.reasoning_tokens for item in items]),
        cost=cost,
        cost_source=source,
    )
