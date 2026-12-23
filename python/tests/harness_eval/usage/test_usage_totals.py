"""Totals and costs (plan §8.5, §11.3, H8): unknown stays unknown.

Cost only comes from a dated table that the caller passes.

A sum with one unknown part is unknown. Local work is "not billed", never "free".
"""

from __future__ import annotations

from datetime import date

import pytest
from harness_eval.usage.common import make_usage
from harness_eval.usage.prices import Price, PriceTable, billing_label, cost_of
from harness_eval.usage.totals import add_counts, total_usage
from harness_protocol.run_generated import Usage

# This provider bills a cache write like plain input, and the table says so.
PRICES = Price(
    input_per_mtok=2.0, cached_per_mtok=0.5, output_per_mtok=8.0, writes_billed_as_input=True
)
TABLE = PriceTable(
    source="test table written for this test, not a provider price list",
    as_of=date(2026, 12, 1),
    prices={"model-a": PRICES, "μοντέλο-ελληνικό": PRICES},
)


def test_add_counts_adds_known_values() -> None:
    assert add_counts(2, 3) == 5
    assert add_counts(0, 0) == 0


@pytest.mark.parametrize(("left", "right"), [(None, 3), (3, None), (None, None)])
def test_add_counts_with_an_unknown_part_is_unknown(left: int | None, right: int | None) -> None:
    assert add_counts(left, right) is None


def test_totals_add_every_field_of_known_calls() -> None:
    first = make_usage(600, 400, 50, reasoning=20)
    second = make_usage(100, 0, 7, reasoning=1)

    total = total_usage([first, second])

    assert (total.input_uncached_tokens, total.input_cached_tokens) == (700, 400)
    assert (total.output_tokens, total.reasoning_tokens) == (57, 21)


def test_one_unknown_call_makes_the_total_unknown_not_smaller() -> None:
    known = make_usage(600, 400, 50)
    unknown = make_usage(None, None, 9)

    total = total_usage([known, unknown])

    assert total.input_uncached_tokens is None
    assert total.input_cached_tokens is None
    assert total.output_tokens == 59


def test_a_missing_reasoning_count_makes_the_reasoning_total_unknown() -> None:
    total = total_usage([make_usage(1, 1, 1, reasoning=5), make_usage(1, 1, 1)])

    assert total.reasoning_tokens is None


def test_the_total_of_no_calls_is_zero_tokens_and_no_cost() -> None:
    total = total_usage([])

    assert (total.input_uncached_tokens, total.input_cached_tokens, total.output_tokens) == (
        0,
        0,
        0,
    )
    assert total.cost_usd is None


def test_a_cost_from_the_table_is_summed_when_every_call_has_one() -> None:
    first = cost_of(make_usage(600, 400, 50), "model-a", TABLE)
    second = cost_of(make_usage(1_000_000, 0, 0), "model-a", TABLE)

    total = total_usage([first, second])

    # first call: 600 * 2.00 + 400 * 0.50 + 50 * 8.00 = 1800 per million = 0.0018
    assert total.cost_usd == pytest.approx(0.0018 + 2.0)
    assert total.cost_source == "dated_price_table"


def test_a_total_with_one_unpriced_call_has_no_cost() -> None:
    priced = cost_of(make_usage(600, 400, 50), "model-a", TABLE)
    unpriced = cost_of(make_usage(600, 400, 50), "model-unknown", TABLE)

    total = total_usage([priced, unpriced])

    assert total.cost_usd is None


def test_calls_from_two_cost_sources_do_not_pretend_to_one_source() -> None:
    priced = cost_of(make_usage(600, 400, 50), "model-a", TABLE)
    local = cost_of(make_usage(600, 400, 50), "model-a", TABLE, local=True)

    total = total_usage([priced, local])

    assert total.cost_usd is None
    assert total.cost_source is None


def test_the_price_of_a_known_model_is_computed_from_the_table() -> None:
    cost = cost_of(make_usage(600, 400, 50), "model-a", TABLE)

    # 600 * 2.00 + 400 * 0.50 + 50 * 8.00, per million tokens
    assert cost.cost_usd == pytest.approx((600 * 2.0 + 400 * 0.5 + 50 * 8.0) / 1_000_000)
    assert cost.cost_source == "dated_price_table"


def test_a_model_missing_from_the_table_has_unknown_cost() -> None:
    cost = cost_of(make_usage(600, 400, 50), "model-unknown", TABLE)

    assert cost.cost_usd is None
    assert cost.cost_source is None
    assert billing_label(cost) == "unknown"


def test_an_unknown_token_count_makes_the_cost_unknown() -> None:
    cost = cost_of(make_usage(None, 400, 50), "model-a", TABLE)

    assert cost.cost_usd is None


def test_local_work_is_not_billed_and_never_free() -> None:
    cost = cost_of(make_usage(600, 400, 50), "model-a", TABLE, local=True)

    assert cost.cost_usd is None
    assert cost.cost_source == "local_unpriced"
    assert billing_label(cost) == "not billed"
    assert "free" not in billing_label(cost)


def test_the_billing_labels_never_say_free() -> None:
    labels = {
        billing_label(cost_of(make_usage(1, 1, 1), "model-a", TABLE)),
        billing_label(cost_of(make_usage(1, 1, 1), "model-a", TABLE, local=True)),
        billing_label(cost_of(make_usage(1, 1, 1), "model-x", TABLE)),
    }

    assert not any("free" in label for label in labels)


def test_a_greek_model_name_is_priced_like_any_other() -> None:
    cost = cost_of(make_usage(1_000_000, 0, 0), "μοντέλο-ελληνικό", TABLE)

    assert cost.cost_usd == pytest.approx(2.0)


@pytest.mark.parametrize(
    ("source", "as_of", "code"),
    [
        ("", date(2026, 12, 1), "ERR_PRICE_SOURCE_MISSING"),
        ("   ", date(2026, 12, 1), "ERR_PRICE_SOURCE_MISSING"),
        ("a table", "2026-12-01", "ERR_PRICE_DATE_MISSING"),
        ("a table", None, "ERR_PRICE_DATE_MISSING"),
    ],
)
def test_a_price_table_needs_a_source_and_a_date(source: str, as_of: object, code: str) -> None:
    from harness_eval.usage.common import UsageError

    with pytest.raises(UsageError) as refused:
        PriceTable(source=source, as_of=as_of, prices={"model-a": PRICES})  # type: ignore[arg-type]

    assert refused.value.code == code


def test_usage_records_are_the_protocol_type() -> None:
    assert isinstance(make_usage(1, 2, 3), Usage)


def test_a_call_with_a_source_and_no_cost_makes_the_total_unknown() -> None:
    known = make_usage(10, 0, 1, cost=1.0, cost_source="dated_price_table")
    lost = make_usage(10, 0, 1, cost=None, cost_source="dated_price_table")

    assert total_usage([known, lost]).cost_usd is None
