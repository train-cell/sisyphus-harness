"""Cost from a dated price table that the caller passes (plan §8.5, §11.3, H8).

No price is built in. A table needs its source and its date. A model that is not in the table has
an unknown cost. Local work is "not billed", never "free": its cost stays None.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import UsageError, make_usage

PER_MILLION = 1_000_000
DATED = "dated_price_table"
LOCAL = "local_unpriced"


@dataclass(frozen=True)
class Price:
    """US dollars per million tokens: fresh input, cached input and output."""

    input_per_mtok: float
    cached_per_mtok: float
    output_per_mtok: float

    def __post_init__(self) -> None:
        rates = (self.input_per_mtok, self.cached_per_mtok, self.output_per_mtok)
        if any(rate < 0 or rate != rate for rate in rates):
            raise UsageError("ERR_PRICE_INVALID", "a price must be zero or more")


@dataclass(frozen=True)
class PriceTable:
    source: str
    as_of: date
    prices: Mapping[str, Price] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not isinstance(self.source, str) or not self.source.strip():
            raise UsageError("ERR_PRICE_SOURCE_MISSING", "a price table needs its source")
        if type(self.as_of) is not date:
            raise UsageError("ERR_PRICE_DATE_MISSING", "a price table needs its date")


def cost_of(usage: Usage, model_id: str, table: PriceTable, *, local: bool = False) -> Usage:
    """The usage with its cost. Unknown when the model, a count or the table is missing."""
    counts = (
        usage.input_uncached_tokens,
        usage.input_cached_tokens,
        usage.output_tokens,
    )
    reasoning = usage.reasoning_tokens
    if local:
        return make_usage(*counts, reasoning=reasoning, cost_source=LOCAL)
    price = table.prices.get(model_id)
    if price is None or any(part is None for part in counts):
        return make_usage(*counts, reasoning=reasoning)
    uncached, cached, output = counts
    assert uncached is not None and cached is not None and output is not None
    cost = (
        uncached * price.input_per_mtok
        + cached * price.cached_per_mtok
        + output * price.output_per_mtok
    ) / PER_MILLION
    return make_usage(*counts, reasoning=reasoning, cost=cost, cost_source=DATED)


def billing_label(usage: Usage) -> str:
    """How to show the cost: a priced figure, a local run that is not billed, or unknown."""
    if usage.cost_source == LOCAL:
        return "not billed"
    if usage.cost_usd is None:
        return "unknown"
    return "priced"
