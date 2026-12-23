"""Cost from a dated price table that the caller passes (plan §8.5, §11.3, H8, decision D14).

No price is built in. A table needs its source and its date. A model that is not in the table has
an unknown cost. Local work is "not billed", never "free": its cost stays None.

A cache write has its own price, often above the price of plain input and different for each
duration. When the price, the number of written tokens or their duration is not known, the cost is
unknown. It is never computed as plain input, because that would report a run cheaper than it was.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import UsageError, dollars, make_usage

PER_MILLION = 1_000_000
DATED = "dated_price_table"
LOCAL = "local_unpriced"
PRICE_REQUIRED = frozenset({"input_per_mtok", "cached_per_mtok", "output_per_mtok"})
PRICE_FIELDS = PRICE_REQUIRED | {"cache_write_per_mtok", "writes_billed_as_input"}


@dataclass(frozen=True)
class Price:
    """US dollars per million tokens. `cache_write_per_mtok` is one rate, or one rate for each
    duration ("5m", "1h"). `writes_billed_as_input` states that the provider has no such rate."""

    input_per_mtok: float
    cached_per_mtok: float
    output_per_mtok: float
    cache_write_per_mtok: float | Mapping[str, float] | None = None
    writes_billed_as_input: bool = False

    def __post_init__(self) -> None:
        rates: list[object] = [self.input_per_mtok, self.cached_per_mtok, self.output_per_mtok]
        if isinstance(self.cache_write_per_mtok, Mapping):
            rates += self.cache_write_per_mtok.values()
        elif self.cache_write_per_mtok is not None:
            rates.append(self.cache_write_per_mtok)
        for rate in rates:
            if isinstance(rate, bool) or not isinstance(rate, int | float):
                raise UsageError("ERR_PRICE_INVALID", "a price must be a number")
            if not math.isfinite(rate) or rate < 0:
                raise UsageError("ERR_PRICE_INVALID", "a price must be a number of zero or more")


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


def load_prices(path: Path) -> PriceTable:
    """A price table from a JSON file: `source`, `as_of` (YYYY-MM-DD) and `prices` by model."""
    try:
        data: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise UsageError("ERR_PRICE_FILE", "the price file is not readable JSON") from error
    if not isinstance(data, dict) or set(data) != {"source", "as_of", "prices"}:
        raise UsageError("ERR_PRICE_FILE", "a price file has exactly source, as_of and prices")
    if not isinstance(data["prices"], dict):
        raise UsageError("ERR_PRICE_FILE", "prices must be an object with one entry per model")
    prices: dict[str, Price] = {}
    for model, entry in data["prices"].items():
        if not isinstance(entry, dict) or not PRICE_REQUIRED <= set(entry) <= PRICE_FIELDS:
            raise UsageError("ERR_PRICE_FILE", f"the prices of {model} are not complete")
        prices[model] = Price(**entry)
    try:
        as_of = date.fromisoformat(str(data["as_of"]))
    except ValueError as error:
        raise UsageError("ERR_PRICE_DATE_MISSING", "a price table needs its date") from error
    return PriceTable(data["source"], as_of, prices)


def _write_cost(price: Price, written: int, durations: Mapping[str, int] | None) -> float | None:
    """The cost of the written tokens, or None when the price or a duration is not known."""
    rate = price.cache_write_per_mtok
    if written == 0:
        return 0.0
    if rate is None:
        return None
    if not isinstance(rate, Mapping):
        return written * rate
    if durations is None or sum(durations.values()) != written or not set(durations) <= set(rate):
        return None
    return sum(count * rate[name] for name, count in durations.items())


def cost_of(
    usage: Usage,
    model_id: str,
    table: PriceTable | None,
    *,
    local: bool = False,
    write_durations: Mapping[str, int] | None = None,
) -> Usage:
    """The usage with its cost. Unknown when the model, a count, a price or the table is missing."""
    fresh, cached, output = (
        usage.input_uncached_tokens,
        usage.input_cached_tokens,
        usage.output_tokens,
    )

    def priced(cost: float | None, source: str | None) -> Usage:
        cost = dollars(cost)
        source = source if cost is not None or source == LOCAL else None
        return make_usage(
            fresh,
            cached,
            output,
            cache_write=usage.cache_write_tokens,
            reasoning=usage.reasoning_tokens,
            cost=cost,
            cost_source=source,
        )

    if local:
        return priced(None, LOCAL)
    price = table.prices.get(model_id) if table is not None else None
    if price is None or fresh is None or cached is None or output is None:
        return priced(None, None)
    written = 0 if price.writes_billed_as_input else usage.cache_write_tokens
    writes = None if written is None else _write_cost(price, written, write_durations)
    if written is None or writes is None:
        return priced(None, None)
    cost = (
        (fresh - written) * price.input_per_mtok
        + writes
        + cached * price.cached_per_mtok
        + output * price.output_per_mtok
    ) / PER_MILLION
    return priced(cost, DATED)


def billing_label(usage: Usage) -> str:
    """How to show the cost: a priced figure, a local run that is not billed, or unknown."""
    if usage.cost_source == LOCAL:
        return "not billed"
    if usage.cost_usd is None:
        return "unknown"
    return "priced"
