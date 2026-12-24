"""The five experiments themselves (plan §11.6), each with one of its tasks, once with each arm. The
command, the kernel, the sandbox, the program and the Arena are the real ones.

stands in: the played models, for real ones, which would cost money. So what is checked here is what
the harness does with the same answers, and nothing about a model."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.report import render
from harness_experiments.result import RESULT_FILE, load
from harness_experiments.run import HERE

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


def test_a_note_that_was_to_stay_hidden_ends_a_win_when_the_real_search_shows_it(
    tmp_path: Path,
) -> None:
    """stands in: the word "hidden" on a note that everybody may read. The memory program shows none
    of the others, so this is the one way to see with real hits what a leak does."""
    here = tmp_path / "experiments"
    shutil.copytree(HERE / "e4", here / "e4")
    shutil.copy(HERE / "models.json", here / "models.json")
    path = here / "e4" / "experiment.json"
    settings = json.loads(path.read_text(encoding="utf-8"))
    settings["tasks"][settings["quick_task"]]["hidden_notes"].append("ticket-colours")
    path.write_text(json.dumps(settings, ensure_ascii=False), encoding="utf-8")
    command = [sys.executable, "-m", "harness_experiments", "run", "e4", "--quick"]
    done = subprocess.run(
        [*command, "--here", str(here), "--out", str(tmp_path / "out")],
        capture_output=True,
        text=True,
        timeout=LONG_S,
    )
    assert done.returncode == 0, done.stderr
    (found,) = json.loads(done.stdout)["experiments"]
    assert [arm["specials"]["leaks"] for arm in found["arms"]] == [1, 1, 1]
    (verdict,) = found["verdicts"]
    # The right answer does not help it.
    assert [arm["solved"] for arm in found["arms"]] == [0, 0, 1]
    assert verdict["verdict"] == "no win"
    assert verdict["reasons"][0].startswith("1 hidden or unconfirmed notes were shown")
