"""The dry run of the comparison with real models (card M8.4, plan §11.1, §8.6, §19.5). The arms are
stand-ins of this repository: the scripted arms of evals/dev, and one arm of another agent's name
whose program would leave a marker if it ran. No test starts any arm (the marker stays absent)."""

from __future__ import annotations

import json
import re
import shlex
import subprocess
import sys
from pathlib import Path

import pytest
from harness_eval.arena.__main__ import _parser as arena_parser
from harness_eval.arena.limits import limits_of
from harness_eval.arena.task import load_suite
from harness_eval.report.arms import scripted_arms
from harness_experiments.final.__main__ import _parser as final_parser
from harness_experiments.final.live_rows import ARENA, DRY_RUN, LIVE_ROWS
from harness_experiments.kernel import ROOT
from tests.harness_experiments.final.reading import rows, section

DEV = ROOT / "evals/dev"
PRICES = DEV / "arms/prices.json"
ROUTE = {
    "terms_url": "https://example.com/terms",
    "read_on": "2026-12-24",
    "allows": "headless runs of the owner's own tasks",
}


# stands in: a program of somebody else, which the page only names here and nobody may start.
def _stand_in(
    name: str, marker: Path, model: str = "scripted", route: bool = False
) -> dict[str, object]:
    """An arm named as another agent's program. Its program would write `marker`; it never runs."""
    entry: dict[str, object] = {
        "name": name,
        "version": "1.0.0",
        "adapter": "generic",
        "command": [sys.executable, "-c", f"open({str(marker)!r}, 'w').write('started')", "codex"],
        "stdin": "prompt",
        "usage_dialect": "openai_responses",
        "model_id": model,
        "local": False,
    }
    if route:
        entry["permitted_route"] = ROUTE
    return entry


def _write(folder: Path, entries: list[dict[str, object]]) -> Path:
    path = folder / "arms.json"
    path.write_text(json.dumps(entries), encoding="utf-8")
    return path


def _options(
    folder: Path, arms: Path, *extra: str, budget: str = "1000", without: str = ""
) -> list[str]:
    values = {
        "--arms": str(arms),
        "--suite": str(DEV),
        "--prices": str(PRICES),
        "--budget-usd": budget,
        "--repetitions": "1",
        "--out": str(folder / "out"),
    }
    words: list[str] = []
    for key, value in values.items():
        if key != without:
            words += [key, value]
    return [sys.executable, "-m", "harness_experiments.final", "live", *words, *extra]


def _run(command: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, capture_output=True, text=True, check=False, cwd=ROOT)


@pytest.fixture
def scripted(tmp_path: Path) -> Path:
    """The scripted arms of evals/dev, written as an arms file by the real arms code."""
    return _write(tmp_path, scripted_arms(DEV / "arms", DEV))


def test_live_refuses_without_the_owners_options(tmp_path: Path, scripted: Path) -> None:
    for option in ("--arms", "--suite", "--prices", "--budget-usd", "--repetitions", "--out"):
        command = _options(tmp_path, scripted, without=option)
        done = _run(command)
        assert done.returncode == 2, option
        assert "ERR_LIVE_OPTION_MISSING" in done.stderr and option in done.stderr, option
        assert "harness_eval.arena run" not in done.stdout


def test_without_the_yes_the_steps_are_shown_and_nothing_is_printed_to_run(
    tmp_path: Path, scripted: Path
) -> None:
    done = _run(_options(tmp_path, scripted))
    assert done.returncode == 2
    assert "ERR_LIVE_NOT_CONFIRMED" in done.stderr
    assert "1. read the arms file" in done.stdout
    assert "harness_eval.arena run" not in done.stdout


def test_a_foreign_arm_needs_allow_live_and_a_permitted_route(tmp_path: Path) -> None:
    marker = tmp_path / "started.txt"
    plain = _write(tmp_path, [_stand_in("stand-in-codex", marker)])
    refused = _run(_options(tmp_path, plain, "--yes"))
    assert refused.returncode == 2 and "ERR_LIVE_NOT_ALLOWED" in refused.stderr

    no_route = _run(_options(tmp_path, plain, "--yes", "--allow-live", "stand-in-codex"))
    assert no_route.returncode == 2 and "ERR_ROUTE_NOT_PERMITTED" in no_route.stderr

    with_route = _write(tmp_path, [_stand_in("stand-in-codex", marker, route=True)])
    allowed = _run(_options(tmp_path, with_route, "--yes", "--allow-live", "stand-in-codex"))
    assert allowed.returncode == 0, allowed.stderr
    assert "--allow-live stand-in-codex" in allowed.stdout
    assert not marker.exists()


def test_live_stops_when_the_upper_limit_is_over_the_budget(tmp_path: Path, scripted: Path) -> None:
    done = _run(_options(tmp_path, scripted, "--yes", budget="0.000001"))
    assert done.returncode == 2
    assert "ERR_LIVE_OVER_BUDGET" in done.stderr
    assert "harness_eval.arena run" not in done.stdout


def test_an_arm_without_a_price_makes_the_cost_unknown_and_stops(tmp_path: Path) -> None:
    unpriced = scripted_arms(DEV / "arms", DEV)
    for entry in unpriced:
        entry["model_id"] = "a-model-without-a-price"
    done = _run(_options(tmp_path, _write(tmp_path, unpriced), "--yes"))
    assert done.returncode == 2
    assert "ERR_LIVE_COST_UNKNOWN" in done.stderr


def test_live_with_stand_in_arms_prints_each_step_and_the_command_and_starts_nothing(
    tmp_path: Path,
) -> None:
    marker = tmp_path / "started.txt"
    entries = [*scripted_arms(DEV / "arms", DEV), _stand_in("stand-in-codex", marker, route=True)]
    arms = _write(tmp_path, entries)
    done = _run(_options(tmp_path, arms, "--yes", "--allow-live", "stand-in-codex"))
    assert done.returncode == 0, done.stderr
    for number in range(1, 8):
        assert f"{number}. " in done.stdout, number
    assert (
        "the upper limit holds only while no attempt uses more than its token limit" in done.stdout
    )
    assert "add --purpose and --experiment-id" in done.stdout
    command = done.stdout.strip().splitlines()[-1]
    assert command.startswith(".venv/bin/python -m harness_eval.arena run ")
    assert "--allow-live stand-in-codex" in command and "--repeat 1" in command
    assert not marker.exists()


def test_the_upper_limit_is_the_token_limits_times_the_highest_rate(tmp_path: Path) -> None:
    """Independent arithmetic on the same files: each task's token limit, the highest rate of the
    scripted model (10 per million output tokens), and one repetition of each of the arms."""
    arms = _write(tmp_path, scripted_arms(DEV / "arms", DEV))
    done = _run(_options(tmp_path, arms, "--yes"))
    assert done.returncode == 0, done.stderr
    limits = limits_of(load_suite(DEV))
    per_arm = sum(item["token_limit"] for item in limits.values()) * 10 / 1_000_000
    arm_count = len(scripted_arms(DEV / "arms", DEV))
    expected = per_arm * arm_count
    line = next(text for text in done.stdout.splitlines() if text.strip().startswith("together:"))
    assert f"${expected:.4f}" in line


def test_live_accepts_a_greek_arm_name(tmp_path: Path) -> None:
    entries = scripted_arms(DEV / "arms", DEV)
    entries[0]["name"] = "βασική-γραμμή"
    done = _run(_options(tmp_path, _write(tmp_path, entries), "--yes"))
    assert done.returncode == 0, done.stderr
    assert "βασική-γραμμή" in done.stdout


def test_each_live_row_is_pending_with_its_command_its_cost_and_what_the_owner_does(
    page: str,
) -> None:
    found = rows(section(page, "Live runs"))
    assert len(found) == len(LIVE_ROWS) == 8
    for cells in found:
        assert len(cells) == 5, cells
        assert cells[1] == "pending"
        assert cells[2] and cells[3] and cells[4], cells
    assert "passed" not in section(page, "Live runs").lower()
    # A reader who has never done it finds where the entries of these arms are explained.
    guide = (ROOT / "docs/guides/ARENA.md").read_text(encoding="utf-8")
    assert "### This harness as an arm" in guide
    for cells in found[:2]:
        assert '(docs/guides/ARENA.md, "This harness as an arm")' in cells[4]
    # E6 has the size of a trial beside it, from the stored trials.
    stored = json.loads((ROOT / "evals/experiments/recorded/e6.json").read_text(encoding="utf-8"))
    tokens = [part["bill"]["tokens"] for part in stored["parts"].values()]
    assert f"{min(tokens):,} to {max(tokens):,} tokens each" in found[4][3]


def _filled(command: str) -> list[str]:
    """A command of the page with something in each of its places."""
    words = shlex.split(re.sub(r"<([^<>]*)>", lambda place: f"'{place[1]}'", command))
    assert words[:2] == [".venv/bin/python", "-m"]
    return ["9" if word == "budget in dollars" else word for word in words[3:]]


def test_the_commands_of_the_page_have_every_option_that_their_programs_ask_for() -> None:
    dry = final_parser().parse_args(_filled(DRY_RUN))
    asked = (dry.arms, dry.suite, dry.prices, dry.budget_usd, dry.repetitions, dry.out)
    assert None not in asked and dry.yes
    run = arena_parser().parse_args(_filled(ARENA))
    assert (run.command, run.repeat, run.seed) == ("run", 3, 1)
    assert run.suite == dry.suite and run.prices is not None
    for row in LIVE_ROWS[:2]:
        assert "live" in row.command or "the same two commands" in row.command


def test_the_command_that_live_prints_has_the_shape_of_the_one_on_the_page(
    tmp_path: Path, scripted: Path
) -> None:
    printed = _run(_options(tmp_path, scripted, "--yes")).stdout.strip().splitlines()[-1]
    options = [word for word in shlex.split(printed) if word.startswith("--")]
    assert options == [word for word in ARENA.split() if word.startswith("--")]
    arena_parser().parse_args(shlex.split(printed)[3:])


def test_the_dry_run_never_starts_a_program_in_the_package() -> None:
    """The code of `live` only prints; no import of a process starter (plan §19.5)."""
    text = (ROOT / "python/harness_experiments/final/live.py").read_text(encoding="utf-8")
    assert "subprocess" not in text and "Popen" not in text and "os.system" not in text
