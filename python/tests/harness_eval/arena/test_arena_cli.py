"""The command line (card M0.4 item 3): what a user and a script see of a run."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.__main__ import main
from tests.harness_eval.arena.arena_kit import CRASH, GOOD, LAZY, READ, Bench, arm, stand_in


def run(command: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, capture_output=True, text=True, check=False)


def test_two_arms_run_and_the_report_is_valid(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    prices = tmp_path / "prices.json"
    prices.write_text(
        '{"source": "https://example.com", "as_of": "2026-12-01", "prices": {}}', encoding="utf-8"
    )
    more = ("--prices", str(prices), "--purpose", "noise", "--cache-state", "warm")

    done = run(bench.command(arm("good", GOOD), arm("lazy", LAZY), more=more))

    assert done.returncode == 0
    # Only the wall around the judged code is named: there is nothing to warn of.
    assert re.fullmatch(r"arena: judged code in python runs behind [a-z-]+\n", done.stderr)
    said = json.loads(done.stdout)
    assert (said["attempts_run"], said["attempts_total"], said["valid"]) == (2, 2, True)
    assert said["report"] == str(bench.out / "report.json")
    assert said["journal"] == bench.report()["journal"]
    assert bench.runs()[0]["purpose"] == "noise"
    assert bench.runs()[0]["cache_state"] == "warm"
    assert bench.runs()[0]["suite_id"] == "suite"
    # The same command again has nothing to do and says the same.
    assert (
        json.loads(run(bench.command(arm("good", GOOD), arm("lazy", LAZY), more=more)).stdout)[
            "attempts_run"
        ]
        == 0
    )


def test_a_failing_arm_is_a_result_and_no_error_of_the_run(tmp_path: Path) -> None:
    assert run(Bench(tmp_path).command(arm("crash", CRASH))).returncode == 0


@pytest.mark.parametrize(
    ("more", "code"),
    [
        (("--arms", "nobody"), "ERR_ARM_UNKNOWN"),
        (("--arms", ","), "ERR_ARM_UNKNOWN"),
        (("--repeat", "0"), "ERR_SETTINGS"),
        (("--grace-s", "nan"), "ERR_SETTINGS"),
        (("--suite-id", "my suite"), "ERR_LABEL"),
        (("--prices", "/not/there.json"), "ERR_PRICE_FILE"),
        (("--suite", "/not/there"), "ERR_SUITE_EMPTY"),
    ],
)
def test_a_refused_run_writes_nothing_and_says_why(
    tmp_path: Path, more: tuple[str, ...], code: str
) -> None:
    bench = Bench(tmp_path)

    done = run(bench.command(arm("one", LAZY), more=more))

    assert done.returncode == 2
    assert done.stderr.startswith(f"{code}: ")
    assert "Traceback" not in done.stderr
    assert done.stdout == ""
    assert not bench.out.exists()


def test_a_run_that_is_not_valid_ends_with_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    bench = Bench(tmp_path)
    stand_in(monkeypatch, tmp_path, "raise SystemExit(2)")
    entries = [arm("good", GOOD)]

    assert main(bench.command(*entries)[3:]) == 1
    assert json.loads(capsys.readouterr().out)["valid"] is False

    monkeypatch.undo()
    regrade = ["regrade", "--suite", str(bench.suite_dir), "--out", str(bench.out)]
    assert main(regrade) == 0
    assert json.loads(capsys.readouterr().out)["valid"] is True
    assert bench.report()["groups"]["good"]["solved"] == 1


def test_an_error_of_the_disk_is_one_line_and_no_traceback(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bench = Bench(tmp_path)
    bench.out.write_text("a file in the place of the folder", encoding="utf-8")

    assert main(bench.command(arm("one", LAZY))[3:]) == 1

    assert capsys.readouterr().err.startswith("ERR_RUN_STOPPED: ")


def test_only_the_chosen_arms_run(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    run(bench.command(arm("one", LAZY), arm("two", LAZY), more=("--arms", "two")))

    assert [line["arm"] for line in bench.ends()] == ["two"]


SPY = READ + (
    "rows = subprocess.run(['ps', '-A', '-ww', '-o', 'pid=,ppid=,command='], capture_output=True,"
    " text=True).stdout.split('\\n')\n"
    "table = {int(r.split()[0]): (int(r.split()[1]), r) for r in rows if r.strip()}\n"
    "pid = os.getppid()\nprint(table[pid][1])\n"
)


def test_the_arm_does_not_find_the_suite_in_the_arguments_of_the_runner(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    done = run(bench.command(arm("spy", SPY)))

    assert done.returncode == 0
    seen = (bench.out / "evidence" / "1" / "stdout").read_text(encoding="utf-8")
    assert "harness_eval.arena" in seen
    for word in (str(bench.suite_dir), str(bench.out), str(bench.arms), "--suite"):
        assert word not in seen


def test_very_long_arguments_still_work(tmp_path: Path) -> None:
    # They do not fit into the pipe, so they stay on the command line. Nothing waits for ever.
    bench = Bench(tmp_path)

    done = run(bench.command(arm("one", LAZY), more=("--arms", "one" + "," * 9000)))

    assert done.returncode == 0


def test_help_needs_no_suite() -> None:
    environment: dict[str, Any] = {**os.environ, "COLUMNS": "100"}
    command = [sys.executable, "-m", "harness_eval.arena", "run", "--help"]

    done = subprocess.run(command, capture_output=True, text=True, env=environment, check=False)

    assert done.returncode == 0
    assert "--allow-live" in done.stdout
