"""Numbers that no record can hold (H8, H11). An arm prints what it wants. A count that does not fit
is unknown and named, a sum that does not fit too, and no number can end the runner."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from dataclasses import replace
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena import draft as draft_module
from harness_eval.arena.accounting import report as report_of
from harness_eval.arena.adapters import ADAPTERS, GenericAdapter
from harness_eval.arena.adapters.base import AdapterReport, Arm
from harness_eval.arena.adapters.foreign import ClaudeCodeAdapter
from harness_eval.arena.draft import Draft, record_of
from harness_eval.arena.record import Attempt
from harness_eval.arena.task import load_suite
from harness_eval.usage import (
    DIALECTS,
    PriceTable,
    count,
    make_usage,
    read_json,
    refused_numbers,
    sum_counts,
    total_usage,
)
from harness_eval.usage.common import MAX_COST_USD, MAX_COUNT, dollars
from harness_eval.usage.prices import Price
from harness_protocol.decode import decode, encode_named
from harness_protocol.run_generated import Usage
from tests.harness_eval.arena.arena_kit import GOOD, READ, Bench, arm, make_suite

HERE = Path(__file__).parent
CODE = "ERR_NUMBER_REFUSED: "
# As a program would print them.
ABSURD = {
    "ten billion": "10000000000",
    "the largest that fits": str(2**53 - 1),
    "one more": str(2**53),
    "more than 64 bits": str(2**64),
    "ten to the twentieth": "1" + "0" * 20,
    "four hundred digits": "9" * 400,
    "more digits than Python reads": "9" * 5000,
    "below zero": "-1",
    "far below zero": "-" + "9" * 5000,
    "a fraction": "1.5",
    "a whole fraction": "12.0",
    "too large for a fraction": "1e999",
    "not a number": "NaN",
    "without an end": "Infinity",
    "yes": "true",
    "a word": '"12"',
    "a list": "[1]",
}
NUMBER = re.compile(r"(?<=[:\s])-?\d+(?=[,}\s])")
RATES = Price(3.0, 0.3, 15.0, {"5m": 3.75, "1h": 6.0})
PRICES = PriceTable("a test", date(2026, 12, 23), {"model-large": RATES})


def printed(text: str) -> Iterator[tuple[str, str]]:
    """Each number of a recording in turn, with every absurd value in its place."""
    for found in NUMBER.finditer(text):
        for name, value in ABSURD.items():
            yield (
                f"{text[max(0, found.start() - 40) : found.start()]}<{name}>",
                text[: found.start()] + value + text[found.end() :],
            )


def fits(value: int | None) -> bool:
    return value is None or 0 <= value <= MAX_COUNT


def counts(usage: Usage) -> list[int | None]:
    return [
        usage.input_uncached_tokens,
        usage.input_cached_tokens,
        usage.output_tokens,
        usage.cache_write_tokens,
        usage.reasoning_tokens,
    ]


GOOD_RECORDINGS = [
    path
    for path in sorted((HERE / "fixtures").glob("*/*.json"))
    if json.loads(path.read_text(encoding="utf-8"))["expected"]["complete"]
]


@pytest.fixture(scope="module")
def some_task(tmp_path_factory: pytest.TempPathFactory) -> Any:
    return load_suite(make_suite(tmp_path_factory.mktemp("numbers") / "suite")).tasks[0]


@pytest.mark.parametrize(
    "path", GOOD_RECORDINGS, ids=lambda path: f"{path.parent.name}-{path.stem}"
)
def test_every_number_of_every_adapter_may_be_absurd(path: Path, some_task: Any) -> None:
    case = json.loads(path.read_text(encoding="utf-8"))
    adapter = ADAPTERS[case["header"]["adapter"]]()
    who = Arm("one", "1.0.0", adapter, model_id="model-large")
    tried = 0
    for place, stdout in printed(case["stdout"]):
        with refused_numbers() as refused:
            report = adapter.parse(stdout, case["stderr"], case["exit_code"])
            draft = Draft([], report=report, verdict="solved")
            attempt = record_of(who, some_task, 0, 1, PRICES, draft)
        record = attempt.record
        assert draft.crash == [], place  # nothing had to be thrown away as a whole
        assert all(map(fits, [*counts(record.usage), record.turns, record.tool_errors])), place
        assert fits(attempt.metrics.first_token_ms), place
        # The record can be written, and it can be read back.
        again = Attempt.from_json(json.loads(json.dumps(attempt.as_json(), allow_nan=False)))
        assert again == attempt, place
        assert report_of([attempt, replace_number(attempt)]).groups["one"].attempts == 2, place
        assert all(text.startswith(CODE) for text in refused), place
        tried += 1
    assert tried == len(ABSURD) * len(NUMBER.findall(case["stdout"]))


def replace_number(attempt: Attempt) -> Attempt:
    return replace(attempt, record=attempt.record.model_copy(update={"attempt": 2}))


@pytest.mark.parametrize(
    "path", sorted((HERE.parent / "usage" / "fixtures").glob("*.json")), ids=lambda path: path.stem
)
def test_every_number_of_every_dialect_may_be_absurd(path: Path) -> None:
    data = json.loads(path.read_text(encoding="utf-8"))
    for case in data["cases"]:
        for place, text in printed(json.dumps(case["raw"])):
            usage = DIALECTS[path.stem](read_json(text))
            assert all(map(fits, counts(usage))), place
            assert decode(Usage, encode_named("Usage", usage)) == usage, place


@pytest.mark.parametrize("name", ABSURD)
def test_a_refused_number_is_unknown_and_named(name: str) -> None:
    value = read_json(ABSURD[name])

    with refused_numbers() as refused:
        found = count(value, "num_turns")

    if name in ("ten billion", "the largest that fits"):
        assert (found, list(refused)) == (int(ABSURD[name]), [])
    else:
        limit = "a whole number from 0 to 9007199254740991"
        assert found is None
        assert list(refused) == [f"{CODE}num_turns is not {limit}, so it is unknown"]


def test_a_number_that_is_not_there_is_no_news() -> None:
    with refused_numbers() as refused:
        assert count(None, "num_turns") is None
        assert make_usage(None, 0, 1).input_uncached_tokens is None

    assert list(refused) == []


@pytest.mark.parametrize("cost", [MAX_COST_USD + 0.01, float("inf"), float("nan"), -0.5])
def test_a_cost_that_no_record_can_hold_is_unknown_and_has_no_source(cost: float) -> None:
    with refused_numbers() as refused:
        assert dollars(cost) is None

    assert list(refused) == [
        f"{CODE}cost_usd is not an amount from 0 to 100000 dollars, so it is unknown"
    ]


def test_a_sum_that_no_record_can_hold_is_unknown() -> None:
    large = make_usage(MAX_COUNT, 1, MAX_COUNT, cost=90_000.0, cost_source="provider_usage")

    with refused_numbers() as refused:
        total = total_usage([large, large])

    assert (total.input_uncached_tokens, total.input_cached_tokens) == (None, 2)
    assert (total.output_tokens, total.cost_usd, total.cost_source) == (None, None, None)
    assert len(refused) == 3
    assert sum_counts([MAX_COUNT, None]) is None


def test_numbers_are_collected_for_one_attempt_only() -> None:
    with refused_numbers() as first:
        count(-1, "one")
        with refused_numbers() as second:
            count(-1, "two")
        count(-1, "three")
    count(-1, "nobody asks")

    assert [text.split()[1] for text in first] == ["one", "three"]
    assert [text.split()[1] for text in second] == ["two"]


# ---- whole runs


def claude(**more: Any) -> str:
    """The output of a program that reports its own usage, as an arm of ours prints it."""
    model = {
        "inputTokens": 10, "outputTokens": 5, "thinkingTokens": 0, "cacheReadInputTokens": 0,
        "cacheCreationInputTokens": 0, "cacheCreationEphemeral5mInputTokens": 0,
        "cacheCreationEphemeral1hInputTokens": 0,
    }  # fmt: skip
    result = {"type": "result", "subtype": "success", "is_error": False, "num_turns": 2}
    models = {"modelUsage": {"m": model | more.pop("model", {})}}
    return json.dumps(result | {"result": "done"} | models | more)


@pytest.fixture
def reads_claude(monkeypatch: pytest.MonkeyPatch) -> None:
    """Our scripted arm speaks like that program, so the runner reads real numbers. The program
    itself never starts."""
    real = ClaudeCodeAdapter()

    def parse(self: GenericAdapter, stdout: str, stderr: str, code: int | None) -> AdapterReport:
        return real.parse(stdout, stderr, code)

    monkeypatch.setattr(GenericAdapter, "parse", parse)


def says(text: str, **more: Any) -> dict[str, Any]:
    return arm("one", GOOD + f"print({text!r})", model_id="model-large", **more)


@pytest.mark.usefixtures("reads_claude")
def test_ten_billion_tokens_with_a_price_end_no_run(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    entry = says(claude(model={"outputTokens": 10**10}))

    summary = bench.run(entry, prices=PRICES)

    (end,) = bench.ends()
    usage = end["result"]["record"]["usage"]
    assert (usage["output_tokens"], usage["cost_usd"]) == (10**10, None)
    assert "cost_source" not in usage or usage["cost_source"] is None
    assert any(text.startswith(f"{CODE}cost_usd ") for text in end["incidents"])
    # The count itself fits, so the limit of the task still holds.
    assert bench.outcomes() == ["failed"]
    assert summary.valid
    assert bench.run(entry, prices=PRICES).attempts_run == 0


@pytest.mark.usefixtures("reads_claude")
def test_two_attempts_whose_sum_is_too_large_still_get_a_report(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")

    summary = bench.run(says(claude(model={"outputTokens": MAX_COUNT}, num_turns=MAX_COUNT)))

    assert summary.valid
    group = bench.report()["groups"]["one"]
    assert group["output_total"] is None
    assert group["metrics"]["turns"]["total"] is None
    assert group["metrics"]["turns"]["samples"] == 2
    assert any("output_tokens" in text and "totals of one" in text for text in summary.warnings)
    assert any("the sum of turns" in text for text in summary.warnings)
    assert len(bench.runs()[0]["attempts"]) == 2


@pytest.mark.usefixtures("reads_claude")
def test_more_turns_than_a_record_holds_are_unknown(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    assert bench.run(says(claude(num_turns=10**20, ttft_ms=-1))).valid

    (end,) = bench.ends()
    assert bench.outcomes() == ["solved"]
    assert end["result"]["record"]["turns"] is None
    assert [text.split()[1] for text in end["incidents"]] == ["num_turns", "ttft_ms"]


def test_a_report_that_fits_no_record_is_left_out_and_the_attempt_stays(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # An adapter that forgets a check is a fault of ours, and still no arm can end the runner.
    odd = AdapterReport(
        complete=True, usage=None, turns=-5, tool_errors=None, final_text="", notes=()
    )
    monkeypatch.setattr(GenericAdapter, "parse", lambda *_: odd)
    bench = Bench(tmp_path)

    summary = bench.run(arm("one", GOOD))

    assert (bench.outcomes(), summary.valid) == (["crashed"], True)
    assert "ERR_RECORD: " in bench.incidents()
    assert bench.ends()[0]["result"]["record"]["turns"] is None


def test_an_error_in_the_record_without_a_report_is_not_hidden(
    monkeypatch: pytest.MonkeyPatch, some_task: Any
) -> None:
    def broken(*_: Any, **__: Any) -> Usage:
        raise RuntimeError("a fault of ours")

    monkeypatch.setattr(draft_module, "cost_of", broken)
    who = Arm("one", "1.0.0", GenericAdapter(["x"], None), model_id="model-large")

    with pytest.raises(RuntimeError):
        record_of(who, some_task, 0, 1, PRICES, Draft([]))


def test_an_output_of_only_digits_is_read_in_no_time(tmp_path: Path) -> None:
    # Reading a number of a million digits takes Python minutes when nobody limits it.
    bench = Bench(tmp_path)
    code = READ + "print('{\"type\":\"result\",\"num_turns\":' + '9' * 900_000 + '}')"

    assert bench.run(arm("one", code)).valid
