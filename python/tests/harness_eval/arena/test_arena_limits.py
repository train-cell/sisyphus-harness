"""Tighter limits for one run (plan §11.4, decision D17): a comparison of cost holds only where no
attempt can use more than a few times the usual amount of its task."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.limits import load_limits, with_limits
from harness_eval.arena.task import load_suite
from tests.harness_eval.arena.arena_kit import GOOD, HANG, Bench, arm, make_suite

# A right answer that says what it used: 700 fresh, 200 cached and 100 output tokens.
SPENDS = GOOD + (
    "import json\n"
    "print(json.dumps({'usage': {'input_tokens': 900, 'input_tokens_details': "
    "{'cached_tokens': 200}, 'output_tokens': 100, 'output_tokens_details': "
    "{'reasoning_tokens': 0}, 'total_tokens': 1000}}))\n"
    "print(json.dumps({'final_text': 'έτοιμο'}))\n"
)


def limit(seconds: object = 30, tokens: object = 5000) -> dict[str, object]:
    return {"time_limit_s": seconds, "token_limit": tokens}


def limits_file(folder: Path, entries: object) -> Path:
    path = folder / "limits.json"
    path.write_text(json.dumps(entries), encoding="utf-8")
    return path


def run(bench: Bench, entry: dict[str, Any], limits: object) -> subprocess.CompletedProcess[str]:
    more = ("--limits", str(limits_file(bench.root, limits)))
    return subprocess.run(
        bench.command(entry, more=more), capture_output=True, text=True, check=False
    )


def test_an_arm_is_stopped_at_the_tighter_time_limit(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    done = run(bench, arm("hangs", HANG), {"sum-one": limit(seconds=1)})

    assert done.returncode == 0, done.stderr
    assert bench.outcomes() == ["timeout"]
    # The task itself allows ten minutes, and the arm would have slept for one.
    assert 1000 <= bench.ends()[0]["result"]["record"]["wall_ms"] < 30_000


@pytest.mark.parametrize(("tokens", "outcome"), [(1000, "solved"), (999, "failed")])
def test_tokens_above_the_tighter_limit_are_no_success(
    tmp_path: Path, tokens: int, outcome: str
) -> None:
    bench = Bench(tmp_path)
    entry = arm("spends", SPENDS, usage_dialect="openai_responses")

    done = run(bench, entry, {"sum-one": limit(tokens=tokens)})

    assert done.returncode == 0, done.stderr
    assert bench.outcomes() == [outcome]
    assert bench.ends()[0]["result"]["over_budget"] is (outcome == "failed")
    # The arm did its work to the end: the runner sees the tokens only afterwards.
    assert bench.ends()[0]["verdict"] == "solved"


def test_the_records_name_the_limits_of_each_task(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    limits = {"sum-one": limit(31, 4321)}

    assert run(bench, arm("good", GOOD), limits).returncode == 0

    assert bench.lines("header")[0]["identity"]["limits"] == limits
    assert bench.runs()[0]["settings"]["budgets"] == limits


def test_without_a_file_the_limits_of_the_tasks_hold(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(arm("good", GOOD))

    task = load_suite(bench.suite_dir).tasks[0].spec
    own = {"sum-one": limit(task.time_limit_s, task.token_limit)}
    assert bench.lines("header")[0]["identity"]["limits"] == own


def test_a_run_does_not_go_on_with_other_limits(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    assert run(bench, arm("good", GOOD), {"sum-one": limit(tokens=5000)}).returncode == 0

    done = run(bench, arm("good", GOOD), {"sum-one": limit(tokens=5001)})

    assert done.returncode == 2
    assert done.stderr.startswith("ERR_RUN_MISMATCH: ")
    assert "limits" in done.stderr


def test_a_limited_run_does_not_go_on_without_its_limits(tmp_path: Path) -> None:
    """Leaving the file out would loosen the limits in the middle of a run."""
    bench = Bench(tmp_path)
    assert run(bench, arm("good", GOOD), {"sum-one": limit()}).returncode == 0
    before = (bench.out / "attempts.jsonl").read_bytes()

    done = subprocess.run(
        bench.command(arm("good", GOOD)), capture_output=True, text=True, check=False
    )

    assert done.returncode == 2
    assert done.stderr.startswith("ERR_RUN_MISMATCH: ")
    assert "limits" in done.stderr
    assert (bench.out / "attempts.jsonl").read_bytes() == before


@pytest.mark.parametrize(
    "text",
    [
        '{"sum-one": {"time_limit_s": 30, "token_limit": 9}, "sum-one": '
        '{"time_limit_s": 30, "token_limit": 5000}}',
        '{"sum-one": {"time_limit_s": 30, "token_limit": 9, "token_limit": 5000}}',
    ],
)
def test_two_limits_for_one_task_are_refused(tmp_path: Path, text: str) -> None:
    """The last one would win in silence, and a reader may have seen the first."""
    path = tmp_path / "limits.json"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ArenaError, match="ERR_LIMITS_FILE"):
        load_limits(path)


def test_the_digest_of_the_suite_stays_the_same(tmp_path: Path) -> None:
    suite = load_suite(make_suite(tmp_path, "sum-one", "sum-two"))
    path = limits_file(tmp_path, {"sum-one": limit(30, 1), "sum-two": limit(40, 2)})

    limited = with_limits(suite, load_limits(path))

    assert limited.digest == suite.digest
    found = [(task.spec.time_limit_s, task.spec.token_limit) for task in limited.tasks]
    assert found == [(30, 1), (40, 2)]


@pytest.mark.parametrize(
    "entries",
    [
        [],
        {},
        {"sum-one": 30},
        {"sum-one": {"time_limit_s": 30}},
        {"sum-one": limit() | {"cost_limit": 1}},
        {"sum-one": limit(seconds=0)},
        {"sum-one": limit(seconds=1.5)},
        {"sum-one": limit(tokens=True)},
        {"sum-one": limit(tokens="5000")},
        {"sum-one": limit(tokens=-1)},
    ],
)
def test_a_file_that_is_not_right_is_refused(tmp_path: Path, entries: object) -> None:
    with pytest.raises(ArenaError, match="ERR_LIMITS_FILE"):
        load_limits(limits_file(tmp_path, entries))


def test_a_file_that_is_not_there_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ArenaError, match="ERR_LIMITS_FILE"):
        load_limits(tmp_path / "nothing.json")


@pytest.mark.parametrize(
    ("entries", "named"),
    [
        ({"sum-one": limit()}, "sum-two"),  # no limit for one task
        ({"sum-one": limit(), "sum-two": limit(), "άλλο": limit()}, "άλλο"),
        ({"sum-one": limit(), "sum-two": limit(seconds=3601)}, "sum-two"),
        ({"sum-one": limit(tokens=5_000_001), "sum-two": limit()}, "sum-one"),
    ],
)
def test_limits_name_every_task_and_only_tighten(
    tmp_path: Path, entries: dict[str, object], named: str
) -> None:
    suite = load_suite(make_suite(tmp_path, "sum-one", "sum-two"))

    with pytest.raises(ArenaError, match=f"ERR_LIMITS_TASK.*{named}"):
        with_limits(suite, load_limits(limits_file(tmp_path, entries)))


def test_a_refused_file_starts_nothing(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    done = run(bench, arm("good", GOOD), {"another": limit()})

    assert done.returncode == 2
    assert done.stderr.startswith("ERR_LIMITS_TASK: ")
    assert not bench.out.exists()
