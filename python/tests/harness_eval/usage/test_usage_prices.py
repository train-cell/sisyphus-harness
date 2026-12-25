"""Prices (plan H8, §8.5, decision D14): a cache write has its own price, and what is not known
about it makes the cost unknown. A cost is never reported lower than it was."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from harness_eval.usage import (
    Price,
    PriceTable,
    UsageError,
    billing_label,
    cost_of,
    load_prices,
    make_usage,
    total_usage,
)

MILLION = 1_000_000


def table(**write: Any) -> PriceTable:
    price = Price(input_per_mtok=5.0, cached_per_mtok=0.5, output_per_mtok=25.0, **write)
    return PriceTable("https://example.com/prices", date(2026, 12, 1), {"model-a": price})


def test_a_cache_write_costs_its_own_price_and_not_the_input_price() -> None:
    usage = make_usage(3 * MILLION, 0, 0, cache_write=2 * MILLION)

    cost = cost_of(usage, "model-a", table(cache_write_per_mtok=6.25))

    # 1M plain input * 5.00 + 2M written * 6.25 = 17.50; as plain input it would be 15.00
    assert cost.cost_usd == pytest.approx(17.5)
    assert cost.cache_write_tokens == 2 * MILLION, "the count itself is kept"


def test_a_missing_write_price_makes_the_cost_unknown() -> None:
    usage = make_usage(3 * MILLION, 0, 0, cache_write=2 * MILLION)

    assert cost_of(usage, "model-a", table()).cost_usd is None


def test_a_write_count_that_was_not_reported_makes_the_cost_unknown() -> None:
    usage = make_usage(3 * MILLION, 0, 0)

    assert cost_of(usage, "model-a", table(cache_write_per_mtok=6.25)).cost_usd is None
    assert cost_of(usage, "model-a", table()).cost_usd is None


def test_no_writes_need_no_write_price() -> None:
    usage = make_usage(MILLION, 0, 0, cache_write=0)

    assert cost_of(usage, "model-a", table()).cost_usd == pytest.approx(5.0)


def test_each_duration_of_a_write_has_its_price() -> None:
    usage = make_usage(3 * MILLION, 0, 0, cache_write=3 * MILLION)
    prices = table(cache_write_per_mtok={"5m": 6.25, "1h": 10.0})

    cost = cost_of(usage, "model-a", prices, write_durations={"5m": 2 * MILLION, "1h": MILLION})

    # 2M * 6.25 + 1M * 10.00 = 22.50
    assert cost.cost_usd == pytest.approx(22.5)


@pytest.mark.parametrize(
    "durations",
    [
        None,
        {"5m": 1 * MILLION},  # one of the two million is not explained
        {"5m": 1 * MILLION, "2h": 1 * MILLION},  # the table has no price for this duration
    ],
)
def test_an_unknown_duration_makes_the_cost_unknown(durations: dict[str, int] | None) -> None:
    usage = make_usage(2 * MILLION, 0, 0, cache_write=2 * MILLION)
    prices = table(cache_write_per_mtok={"5m": 6.25, "1h": 10.0})

    assert cost_of(usage, "model-a", prices, write_durations=durations).cost_usd is None


@pytest.mark.parametrize("rate", [-0.1, float("nan"), float("inf")])
@pytest.mark.parametrize(
    "field", ["input_per_mtok", "cached_per_mtok", "output_per_mtok", "cache_write_per_mtok"]
)
def test_a_price_is_a_finite_number_of_zero_or_more(field: str, rate: float) -> None:
    values: dict[str, Any] = {
        "input_per_mtok": 5.0,
        "cached_per_mtok": 0.5,
        "output_per_mtok": 25.0,
        field: rate,
    }

    with pytest.raises(UsageError) as refused:
        Price(**values)

    assert refused.value.code == "ERR_PRICE_INVALID"


def test_the_total_of_local_calls_is_still_not_billed() -> None:
    local = cost_of(make_usage(1, 1, 1), "model-a", table(), local=True)

    total = total_usage([local, local])

    assert total.cost_usd is None
    assert billing_label(total) == "not billed"


def test_a_local_call_and_an_unknown_one_have_an_unknown_cost_together() -> None:
    local = cost_of(make_usage(1, 1, 1), "model-a", table(), local=True)

    assert billing_label(total_usage([local, make_usage(1, 1, 1)])) == "unknown"


def test_written_tokens_add_up_and_one_unreported_count_makes_the_sum_unreported() -> None:
    known = make_usage(10, 0, 0, cache_write=4)

    assert total_usage([known, known]).cache_write_tokens == 8
    assert total_usage([known, make_usage(10, 0, 0)]).cache_write_tokens is None


def _file(path: Path, **changes: Any) -> Path:
    data: dict[str, Any] = {
        "source": "https://example.com/prices",
        "as_of": "2026-12-01",
        "prices": {
            "μοντέλο-α": {
                "input_per_mtok": 5,
                "cached_per_mtok": 0.5,
                "output_per_mtok": 25,
                "cache_write_per_mtok": {"5m": 6.25, "1h": 10},
            }
        },
    }
    path.write_text(json.dumps(data | changes, ensure_ascii=False), encoding="utf-8")
    return path


def test_a_price_file_is_read_with_its_source_and_date(tmp_path: Path) -> None:
    prices = load_prices(_file(tmp_path / "prices.json"))

    assert prices.source == "https://example.com/prices"
    assert prices.as_of == date(2026, 12, 1)
    usage = make_usage(MILLION, 0, 0, cache_write=MILLION)
    cost = cost_of(usage, "μοντέλο-α", prices, write_durations={"1h": MILLION})
    assert cost.cost_usd == pytest.approx(10.0)


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"source": " "}, "ERR_PRICE_SOURCE_MISSING"),
        ({"as_of": "December"}, "ERR_PRICE_DATE_MISSING"),
        ({"as_of": None}, "ERR_PRICE_DATE_MISSING"),
        ({"prices": []}, "ERR_PRICE_FILE"),
        ({"prices": {"m": {"input_per_mtok": 5}}}, "ERR_PRICE_FILE"),
        ({"prices": {"m": "5"}}, "ERR_PRICE_FILE"),
        ({"extra": 1}, "ERR_PRICE_FILE"),
        (
            {"prices": {"m": {"input_per_mtok": "5", "cached_per_mtok": 1, "output_per_mtok": 1}}},
            "ERR_PRICE_INVALID",
        ),
    ],
)
def test_a_price_file_that_is_not_complete_is_refused(
    tmp_path: Path, changes: dict[str, Any], code: str
) -> None:
    with pytest.raises(UsageError) as refused:
        load_prices(_file(tmp_path / "prices.json", **changes))

    assert refused.value.code == code


def test_a_price_file_that_is_not_json_is_refused(tmp_path: Path) -> None:
    (tmp_path / "prices.json").write_text("{", encoding="utf-8")

    with pytest.raises(UsageError) as refused:
        load_prices(tmp_path / "prices.json")

    assert refused.value.code == "ERR_PRICE_FILE"
