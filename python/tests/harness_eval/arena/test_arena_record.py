"""The record of a run (plan §11.3, Appendix A, H2, decision D14): complete, valid by the contract,
with measured metrics, connected usage and a cost that comes only from a dated table."""

from __future__ import annotations

import json
import re
import sys
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.adapters.generic import GenericAdapter
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import readable, tree_digest
from harness_eval.arena.plan import RunLabels
from harness_eval.arena.record import METRICS, Attempt, Metrics
from harness_eval.arena.task import load_suite
from harness_eval.usage import DIALECTS, Price, PriceTable
from harness_protocol.arena_run_generated import ArenaRun
from harness_protocol.brand_generated import COMMAND
from harness_protocol.decode import decode, encode_named
from tests.harness_eval.arena.arena_kit import CRASH, GOOD, LAZY, READ, Bench, arm, arms_file

PRICES = PriceTable(
    "https://example.com/prices",
    date(2026, 12, 1),
    {"model-a": Price(2.0, 0.5, 10.0, writes_billed_as_input=True)},
)
CALL = {"input_tokens": 1000, "input_tokens_details": {"cached_tokens": 400}, "output_tokens": 50}


def calls(*usages: dict[str, Any], final: str = "done") -> str:
    """An arm that solves the task and prints what its provider counted for each call."""
    lines = [json.dumps({"usage": usage}) for usage in usages]
    return GOOD + f"print({chr(10).join([*lines, json.dumps({'final_text': final})])!r})\n"


def counted(name: str, code: str, **more: Any) -> dict[str, Any]:
    return arm(name, code, usage_dialect="openai_responses", model_id="model-a", **more)


def test_the_record_of_each_arm_is_one_complete_arena_run(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    before = datetime.now(UTC).replace(microsecond=0)

    bench.run(
        counted("good", calls(CALL)),
        arm("crash", CRASH),
        labels=RunLabels("dev", "candidate", "exp-7", "cold"),
        prices=PRICES,
    )

    runs = {run["arm"]: run for run in bench.runs()}
    assert set(runs) == {"good 1.0.0", "crash 1.0.0"}
    assert len({run["arena_run_id"] for run in runs.values()}) == 2
    for run in runs.values():
        assert encode_named("ArenaRun", decode(ArenaRun, run)) == run
        assert (run["suite_id"], run["purpose"], run["cache_state"]) == ("dev", "candidate", "cold")
        assert run["experiment_id"] == "exp-7"
        assert run["suite_sha256"] == load_suite(bench.suite_dir).digest
        started, finished = (
            datetime.fromisoformat(run[name]) for name in ("started_utc", "finished_utc")
        )
        assert before <= started <= finished
        settings = run["settings"]
        assert (settings["seed"], settings["concurrency"]) == (7, 1)
        assert settings["arm"]["version_source"] == "stated, not measured"
        assert settings["hardware"]["processors"] > 0
        assert settings["prices"]["source"] == "https://example.com/prices"
    good = runs["good 1.0.0"]
    assert good["model_id"] == "model-a"
    assert runs["crash 1.0.0"]["model_id"] == "unstated"
    assert good["report"]["solved"] == 1
    numbers = [run["attempts"][0]["attempt"] for run in runs.values()]
    assert sorted(numbers) == [1, 2]


def test_a_run_that_is_not_finished_has_no_end_time(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    target = bench.suite_dir / "tasks" / "sum-two" / "prompt.md"

    bench.run(arm("spoiler", READ + f"open({str(target)!r}, 'a').write('x')\n"))

    assert "finished_utc" not in bench.runs()[0]
    assert "1 of 2 attempts were not made" in bench.report()["invalid_reasons"]


def test_the_counts_of_the_provider_reach_the_attempt_the_cost_and_the_total(
    tmp_path: Path,
) -> None:
    bench = Bench(tmp_path)

    bench.run(counted("good", calls(CALL, CALL)), prices=PRICES)

    usage = bench.ends()[0]["result"]["record"]["usage"]
    # Two calls of 1000 input tokens, 400 of them cached, and 50 output tokens.
    assert usage["input_uncached_tokens"] == 1200
    assert usage["input_cached_tokens"] == 800
    assert usage["output_tokens"] == 100
    # 1200 x 2.00 + 800 x 0.50 + 100 x 10.00 dollars for a million tokens
    assert usage["cost_usd"] == pytest.approx(0.0038)
    assert usage["cost_source"] == "dated_price_table"
    assert bench.ends()[0]["result"]["record"]["turns"] == 2
    group = bench.report()["groups"]["good"]
    assert group["cost_usd_total"] == group["cost_usd_per_success"] == pytest.approx(0.0038)
    assert group["billing"] == "priced"
    text = bench.out / "evidence" / "1" / "transcript.txt"
    assert text.read_text(encoding="utf-8") == "done"


def test_a_local_arm_is_not_billed_and_not_free(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(counted("good", calls(CALL), local=True), prices=PRICES)

    group = bench.report()["groups"]["good"]
    assert (group["billing"], group["cost_usd_total"]) == ("not billed", None)
    assert group["input_uncached_total"] == 600


def test_an_output_that_cannot_be_read_gives_no_count_at_all(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(counted("cut", calls(CALL) + "print('{\"usa')\n"), prices=PRICES)

    record = bench.ends()[0]["result"]["record"]
    assert record["outcome"] == "crashed"
    assert set(record["usage"].values()) == {None}
    assert "ERR_OUTPUT_UNREADABLE" in bench.incidents()


@pytest.mark.parametrize("dialect", sorted(DIALECTS))
def test_a_scripted_arm_may_speak_every_dialect(dialect: str) -> None:
    adapter = GenericAdapter(["x"], None, dialect)

    report = adapter.parse('{"usage": {}}\n{"final_text": "Έτοιμο"}\n', "", 0)

    assert report.complete
    assert report.final_text == "Έτοιμο"
    assert report.usage is not None
    assert report.usage.input_uncached_tokens is None


@pytest.mark.parametrize(
    "stdout",
    [
        "",
        '{"usage": {}}\n',
        '{"final_text": "a"}\n{"final_text": "b"}\n',
        '{"final_text": "a"}\n{"usage": {}}\n',
        '{"usage": 5}\n{"final_text": "a"}\n',
        '{"usage": {}, "final_text": "a"}\n',
        '{"final_text": 5}\n',
        "words\n",
    ],
)
def test_lines_that_do_not_fit_the_format_are_unreadable(stdout: str) -> None:
    assert not GenericAdapter(["x"], None, "openai_chat").parse(stdout, "", 0).complete


def test_an_unknown_dialect_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ArenaError, match="ERR_ARM_FIELD"):
        load_arms(arms_file(tmp_path / "arms.json", arm("one", LAZY, usage_dialect="klingon")))


def test_more_tokens_than_the_task_allows_is_no_success(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    exact = {"input_tokens": 900, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": 50}

    bench.run(
        counted("over", calls(CALL)),
        counted("exact", calls(exact)),
        counted("partly known", calls({"output_tokens": 951})),
        counted("unknown", calls({"output_tokens": 5})),
        tokens=950,
    )

    found = {line["arm"]: line for line in bench.ends()}
    outcomes = {name: line["result"]["record"]["outcome"] for name, line in found.items()}
    assert outcomes == {
        "over": "failed", "exact": "solved", "partly known": "failed", "unknown": "solved",
    }  # fmt: skip
    assert {name: line["result"]["over_budget"] for name, line in found.items()} == {
        "over": True, "exact": False, "partly known": True, "unknown": None,
    }  # fmt: skip
    # What the grader said is kept next to the outcome.
    assert found["over"]["verdict"] == "solved"
    assert "ERR_TOKEN_LIMIT: at least 1050 tokens" in bench.incidents()
    assert bench.report()["groups"]["over"]["over_budget"] == 1


def ours(tmp_path: Path) -> tuple[dict[str, Any], dict[str, str]]:
    """The arm `ours` with a small script of the test in the place of the product."""
    receipt: dict[str, Any] = {
        "run_id": "run-1", "terminal_state": "succeeded", "checks": [], "evidence": [],
        "base_revision": None, "approvals": [], "outstanding_effects": [],
        "started_utc": "2026-01-01T00:00:00Z", "finished_utc": "2026-01-01T00:01:00Z",
        "usage": {"input_uncached_tokens": 800, "input_cached_tokens": 200, "output_tokens": 90,
                  "cost_usd": None},
        "corrections": [], "rollback_available": False,
    }  # fmt: skip
    program = tmp_path / "bin" / COMMAND
    program.parent.mkdir()
    work = "if os.path.exists('calc'):\n    " + GOOD.removeprefix(READ)
    program.write_text(
        f"#!{sys.executable}\n{READ}{work}print({json.dumps(receipt)!r})\n", encoding="utf-8"
    )
    program.chmod(0o755)
    entry = {"name": "ours", "version": "0.1.0", "adapter": "ours", "model_id": "model-a"}
    return entry, {"PATH": f"{program.parent}:/usr/bin:/bin"}


def test_our_own_harness_is_read_through_its_receipt(tmp_path: Path) -> None:
    entry, env = ours(tmp_path)
    bench = Bench(tmp_path)

    bench.run(entry, env=env, prices=PRICES)

    result = bench.ends()[0]["result"]
    assert result["record"]["outcome"] == "solved"
    # 800 x 2.00 + 200 x 0.50 + 90 x 10.00 dollars for a million tokens
    assert result["record"]["usage"]["cost_usd"] == pytest.approx(0.0026)
    assert result["metrics"]["human_corrections"] == 0


def test_an_output_without_the_answer_in_words_is_not_graded_as_an_empty_answer(
    tmp_path: Path,
) -> None:
    # The receipt has no final text. That is our gap and no wrong answer of the arm.
    entry, env = ours(tmp_path)
    bench = Bench(tmp_path, "limit-one", question=True)

    summary = bench.run(entry, env=env)

    assert not summary.valid
    assert bench.ends()[0]["verdict"] is None
    assert "ERR_GRADER: the task asks for an answer in words" in bench.incidents()


def test_measured_metrics_are_there_and_the_others_are_named_as_unknown(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(arm("one", READ + "x = 'x' * (80 << 20)\ntime.sleep(0.8)\n"))

    metrics = bench.ends()[0]["result"]["metrics"]
    assert set(metrics) == set(METRICS)
    assert metrics["wall_ms"] >= 800
    assert metrics["queue_ms"] > 0
    assert metrics["peak_memory_bytes"] > 80 << 20
    assert metrics["first_token_ms"] is None
    assert metrics["human_corrections"] is None
    assert metrics["false_blocks"] is None
    shown = bench.report()["groups"]["one"]["metrics"]
    assert set(shown) == {*METRICS, "turns", "tool_errors"}
    assert (shown["wall_ms"]["samples"], shown["false_blocks"]["samples"]) == (1, 0)


def test_an_attempt_survives_its_way_through_the_journal(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    bench.run(counted("good", calls(CALL)), prices=PRICES)
    data = bench.ends()[0]["result"]

    again = Attempt.from_json(data)

    assert again.as_json() == data
    assert again.metrics.wall_ms == data["metrics"]["wall_ms"]
    wrong: list[dict[str, Any]] = [
        {**data, "metrics": {}, "interrupted": None},
        {**data, "metrics": {"speed": 1}},
        {name: value for name, value in data.items() if name != "ungraded"},
    ]
    for spoiled in wrong:
        with pytest.raises((KeyError, TypeError)):
            Attempt.from_json(spoiled)
    assert Metrics() == Metrics(**dict.fromkeys(METRICS))


def test_nothing_of_the_user_stands_in_the_results(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    planted = "geheim" + "nis"

    bench.run(arm("one", LAZY), env={"PATH": "/usr/bin:/bin", "USER": planted, "HOME": planted})

    for path in bench.out.rglob("*"):
        if path.is_file():
            assert planted.encode() not in path.read_bytes()


def test_the_digest_of_the_evidence_covers_names_kinds_rights_and_content(tmp_path: Path) -> None:
    root = tmp_path / "evidence"
    (root / "a").mkdir(parents=True)
    file = root / "a" / "f"
    file.write_text("one", encoding="utf-8")
    seen = [tree_digest(root)]

    file.write_text("two", encoding="utf-8")
    seen.append(tree_digest(root))
    file.chmod(0o755)
    seen.append(tree_digest(root))
    file.rename(root / "a" / "g")
    seen.append(tree_digest(root))
    (root / "empty").mkdir()
    seen.append(tree_digest(root))
    (root / "link").symlink_to("a")
    seen.append(tree_digest(root))
    (root / "link").unlink()
    (root / "link").symlink_to("b")
    seen.append(tree_digest(root))

    assert len(set(seen)) == len(seen)
    assert all(re.fullmatch("[0-9a-f]{64}", digest) for digest in seen)


def test_incidents_are_always_text_and_never_without_end() -> None:
    kept = readable(["x" * 5000, "name \udcff", *map(str, range(100))])

    assert len(kept) == 51
    assert len(kept[0]) == 1000
    assert kept[1].encode("utf-8") == b"name \\udcff"
    assert kept[-1] == "and 52 more"
