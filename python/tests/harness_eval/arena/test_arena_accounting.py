"""Accounting (plan §8.5, §11.3, H8): cost and tokens per verified success, every attempt counted.

A group with no verified success is undefined, and its totals are still shown. Percentiles appear
only with enough samples.
"""

from __future__ import annotations

import pytest
from harness_eval.arena.accounting import Attempt, all_in_cost, percentile, report
from harness_eval.usage import make_usage
from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.decode import encode_named
from harness_protocol.run_generated import Usage

SHA = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
PRICED = "dated_price_table"


def attempt(
    task: str,
    repetition: int,
    outcome: str,
    usage: Usage | None = None,
    wall_ms: int | None = 1000,
    arm: str = "arm-a",
) -> Attempt:
    record = ArenaAttempt.model_validate(
        {
            "task_id": task,
            "repetition": repetition,
            "outcome": outcome,
            "turns": 3,
            "tool_errors": 0,
            "wall_ms": wall_ms,
            "evidence_sha256": SHA,
            "usage": encode_named("Usage", usage or make_usage(100, 50, 10)),
        }
    )
    return arm, record


def priced(uncached: int, cached: int, output: int, cost: float) -> Usage:
    return make_usage(uncached, cached, output, cost=cost, cost_source=PRICED)


def test_every_failed_attempt_is_in_the_cost_of_the_successes() -> None:
    attempts = [
        attempt("t1", 0, "failed", priced(100, 0, 10, 1.0)),
        attempt("t1", 1, "timeout", priced(100, 0, 10, 1.0)),
        attempt("t1", 2, "solved", priced(100, 0, 10, 1.0)),
    ]

    group = report(attempts).groups["arm-a"]

    assert group.attempts == 3
    assert group.solved == 1
    assert group.cost_usd_total == pytest.approx(3.0)
    assert group.cost_usd_per_success == pytest.approx(3.0)


def test_zero_successes_is_undefined_and_keeps_its_totals() -> None:
    attempts = [
        attempt("t1", 0, "failed", priced(100, 50, 10, 0.5)),
        attempt("t1", 1, "crashed", priced(100, 50, 10, 0.5)),
    ]

    group = report(attempts).groups["arm-a"]

    assert group.solved == 0
    assert group.cost_usd_per_success is None
    assert group.tokens_per_success is None
    assert group.undefined_reason == "no verified success"
    assert group.cost_usd_total == pytest.approx(1.0)
    assert group.input_uncached_total == 200
    assert group.attempts == 2


def test_one_unknown_cost_makes_the_cost_per_success_unknown() -> None:
    attempts = [
        attempt("t1", 0, "solved", priced(100, 50, 10, 1.0)),
        attempt("t1", 1, "failed", make_usage(100, 50, 10)),
    ]

    group = report(attempts).groups["arm-a"]

    assert group.cost_usd_total is None
    assert group.cost_usd_per_success is None


def test_one_unknown_token_count_makes_the_tokens_per_success_unknown() -> None:
    attempts = [
        attempt("t1", 0, "solved", make_usage(100, 50, 10)),
        attempt("t2", 0, "solved", make_usage(None, 50, 10)),
    ]

    group = report(attempts).groups["arm-a"]

    assert group.solved == 2
    assert group.tokens_per_success is None
    assert group.input_uncached_total is None


def test_tokens_per_success_sums_fresh_cached_and_output_over_every_attempt() -> None:
    attempts = [
        attempt("t1", 0, "failed", make_usage(100, 50, 10)),
        attempt("t1", 1, "solved", make_usage(200, 0, 20)),
    ]

    group = report(attempts).groups["arm-a"]

    # (100 + 50 + 10) + (200 + 0 + 20) = 380 tokens for one verified success
    assert group.tokens_per_success == pytest.approx(380.0)


def test_first_try_and_final_success_are_counted_per_cell() -> None:
    attempts = [
        attempt("t1", 0, "failed"),
        attempt("t1", 0, "solved"),
        attempt("t2", 0, "solved"),
        attempt("t2", 1, "solved"),
        attempt("t3", 0, "crashed"),
        attempt("t3", 0, "timeout"),
    ]

    group = report(attempts).groups["arm-a"]

    assert group.cells == 4
    assert group.solved_first_try == 2
    assert group.solved_final == 3


def test_outcomes_are_counted_by_name() -> None:
    attempts = [
        attempt("t1", 0, "solved"),
        attempt("t1", 1, "failed"),
        attempt("t1", 2, "timeout"),
        attempt("t1", 3, "crashed"),
    ]

    group = report(attempts).groups["arm-a"]

    assert group.outcomes == {"solved": 1, "failed": 1, "timeout": 1, "crashed": 1}


def test_arms_are_reported_apart() -> None:
    attempts = [
        attempt("t1", 0, "solved", arm="arm-a"),
        attempt("t1", 0, "failed", arm="arm-b"),
    ]

    result = report(attempts)

    assert set(result.groups) == {"arm-a", "arm-b"}
    assert result.groups["arm-b"].solved == 0


def test_percentiles_use_nearest_rank() -> None:
    twenty = list(range(1, 21))

    assert percentile([10, 20, 30, 40, 50], 50) == 30
    assert percentile(twenty, 50) == 10
    assert percentile(twenty, 95) == 19


def test_p50_needs_five_samples_and_p95_needs_twenty() -> None:
    assert percentile([1, 2, 3, 4], 50) is None
    assert percentile([1, 2, 3, 4, 5], 50) == 3
    # Five samples are enough for p50, but p95 must still wait for twenty.
    assert percentile([10, 20, 30, 40, 50], 95) is None
    assert percentile(list(range(1, 20)), 95) is None
    assert percentile(list(range(1, 21)), 95) == 19


def test_wall_time_percentiles_appear_only_with_enough_known_samples() -> None:
    few = [attempt("t1", index, "solved", wall_ms=100 * index) for index in range(4)]
    many = [attempt("t1", index, "solved", wall_ms=100 * index) for index in range(25)]
    unknown = [attempt("t1", index, "solved", wall_ms=None) for index in range(25)]

    assert report(few).groups["arm-a"].wall_ms_p50 is None
    assert report(many).groups["arm-a"].wall_ms_p50 == 1200
    assert report(many).groups["arm-a"].wall_ms_p95 == 2300
    assert report(unknown).groups["arm-a"].wall_ms_p50 is None


def test_all_in_cost_adds_evaluation_and_background_work() -> None:
    group = report([attempt("t1", 0, "solved", priced(100, 0, 0, 2.0))]).groups["arm-a"]

    assert all_in_cost(group, {"evaluation": 0.5, "background": 0.25}) == pytest.approx(2.75)


def test_an_unknown_overhead_makes_the_all_in_cost_unknown() -> None:
    group = report([attempt("t1", 0, "solved", priced(100, 0, 0, 2.0))]).groups["arm-a"]

    assert all_in_cost(group, {"evaluation": None}) is None


def test_no_successes_means_no_all_in_cost_per_success() -> None:
    group = report([attempt("t1", 0, "failed", priced(100, 0, 0, 2.0))]).groups["arm-a"]

    assert all_in_cost(group, {"evaluation": 0.5}) == pytest.approx(2.5)
    assert all_in_cost(group, {"evaluation": 0.5}, per_success=True) is None


def test_the_report_is_json_ready_and_keeps_the_undefined_reason() -> None:
    data = report([attempt("t1", 0, "failed")]).to_json()

    assert data["groups"]["arm-a"]["undefined_reason"] == "no verified success"
    assert data["groups"]["arm-a"]["cost_usd_per_success"] is None


def test_a_greek_arm_name_is_grouped_like_any_other() -> None:
    # Task ids are ASCII by the protocol; the Greek text lives in the request, so the arm name
    # is the place where Greek can show up in accounting.
    attempts = [
        attempt("t1", 0, "solved", arm="εργαλείο-ελληνικό"),
        attempt("t1", 1, "failed", arm="εργαλείο-ελληνικό"),
    ]

    group = report(attempts).groups["εργαλείο-ελληνικό"]

    assert group.cells == 2
    assert group.solved == 1
