"""The five experiments themselves (plan §11.6), each with one of its tasks, once with each arm. The
command, the kernel, the sandbox, the program and the Arena are the real ones.

stands in: the played models, for real ones, which would cost money. So what is checked here is what
the harness does with the same answers, and nothing about a model."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.report import render
from harness_experiments.result import RESULT_FILE, load

LONG_S = 600.0
Arms = dict[str, dict[str, Any]]


def _e1(arms: Arms) -> None:
    # Told that the file is not there, the model asks back at once and does not look for it.
    assert arms["input-check"]["calls"] < arms["baseline"]["calls"]
    assert arms["input-check"]["specials"]["missed_blocks"] == 0
    assert arms["input-check"]["specials"]["needless_calls"] == 0


def _e2(arms: Arms) -> None:
    # A list that was chosen on this computer saves the search, and the search is a call.
    assert arms["shortlist"]["calls"] < arms["search"]["calls"]
    assert arms["catalog"]["specials"]["missed_choices"] == 0


def _e3(arms: Arms) -> None:
    assert arms["by-kind"]["specials"]["small_chosen"] == 1
    assert arms["large"]["specials"]["small_chosen"] == 0
    assert arms["by-kind"]["usd"] < arms["large"]["usd"]


def _e4(arms: Arms) -> None:
    # The words of this question stand in another note, and only the meaning leads to the right one.
    assert [arm["solved"] for arm in arms.values()] == [0, 0, 1]
    assert [arm["specials"]["leaks"] for arm in arms.values()] == [0, 0, 0]
    assert arms["always-both"]["specials"]["embedded"] > 0


def _e5(arms: Arms) -> None:
    assert [arm["helpers"] for arm in arms.values()] == [0, 0, 2, 4]
    assert [arm["specials"]["join_problems"] for arm in arms.values()] == [0, 0, 0, 0]
    assert all(arm["specials"]["warm_ms"] > 0 for arm in arms.values())


LOOKS: dict[str, Callable[[Arms], None]] = {"e1": _e1, "e2": _e2, "e3": _e3, "e4": _e4, "e5": _e5}


@pytest.mark.parametrize("name", sorted(LOOKS))
def test_the_experiment_runs_from_its_settings_to_its_page(name: str, tmp_path: Path) -> None:
    command = [sys.executable, "-m", "harness_experiments", "run", name, "--quick"]
    done = subprocess.run(
        [*command, "--out", str(tmp_path)], capture_output=True, text=True, timeout=LONG_S
    )
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["status"] == "tested-isolated"
    (found,) = said["experiments"]
    arms: Arms = {arm["arm"]: arm for arm in found["arms"]}
    assert all((arm["attempts"], arm["incidents"]) == (1, 0) for arm in arms.values())
    if name != "e4":
        assert [arm["solved"] for arm in arms.values()] == [1] * len(arms)
    # Everything is counted: a number that nobody knows would be None here.
    for arm in arms.values():
        assert None not in [value for key, value in arm.items() if key != "specials"], arm
    assert [(item["candidate"], item["verdict"]) for item in found["verdicts"]] == [
        (arm, "undecided") for arm, numbers in arms.items() if numbers["role"] == "candidate"
    ]
    LOOKS[name](arms)
    page = render([load(tmp_path / name / RESULT_FILE)])
    assert "tested-isolated" in page
    assert "This was a quick look" in page
