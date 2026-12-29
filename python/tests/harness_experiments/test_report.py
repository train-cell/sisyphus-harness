"""The report comes from the stored results alone, and says what it is about (plan §11.3, §11.4)."""

from __future__ import annotations

import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest
from harness_experiments.errors import ExperimentError
from harness_experiments.report import Shelf, check_report, render, store, write_report
from harness_experiments.result import RESULT_FILE, Result, save
from tests.harness_experiments.made import result


def _half(arm: str, _task: int, _turn: int) -> tuple[int, bool]:
    return (500 if arm == "other" else 1000), True


def _store(folder: Path, made: Result) -> Path:
    save(made, folder / "runs" / "e1" / RESULT_FILE)
    return folder / "runs"


def test_a_report_has_each_number_the_bounds_and_the_verdict() -> None:
    text = render([result(_half, tasks=4, repetitions=3)])
    assert "Status: `tested-isolated`" in text
    assert "says nothing about any model" in " ".join(text.split())
    assert "| E1 | Made for a test | other | undecided |" in text
    assert "**`other`: undecided.** The baseline stays." in text
    for line in (
        "| solved | 12 of 12 | 12 of 12 | 12 of 12 |",
        "| fresh tokens | 12,000 | 12,000 | 6,000 |",
        "| requests sent again | 0 | 0 | 0 |",
        "| helpers | 0 | 0 | 0 |",
    ):
        assert line in text
    assert "12 pairs" in text
    assert "4 tasks, 3 repetitions with each arm" in text
    assert "ran first, with 1 repetition. " in text
    # Each task by itself, so that nobody has to believe a sum.
    assert "| `task-00` | 3 of 3 · 1,000 · 1 | 3 of 3 · 1,000 · 1 | 3 of 3 · 500 · 1 |" in text
    assert "left out by the settings: Greek tasks, because this one has none." in text
    assert "### Cost of the experiment itself" in text
    assert "cannot show how far the baseline differs from itself" in text


def test_a_win_and_a_number_that_nobody_knows() -> None:
    made = result(_half)
    won = render([made])
    assert "**`other`: win.**" in won
    assert "Only a gain that is larger than this counts." in won
    first, *others = made.attempts
    broken = replace(first, fresh_tokens=None, outcome="crashed", why="ERR_PRODUCT: it stopped")
    text = render([replace(made, attempts=(broken, *others))])
    assert "nothing to compare with" in " ".join(text.split())
    assert "ERR_PRODUCT: it stopped. It counts as a failure" in text


def test_a_quick_look_and_an_empty_folder_are_not_reported(tmp_path: Path) -> None:
    made = result(_half, tasks=1, repetitions=1)
    quick = replace(made, protocol={**made.protocol, "is_quick": True})
    shelf = Shelf.below(tmp_path)
    with pytest.raises(ExperimentError, match="quick look"):
        store(_store(tmp_path, quick), shelf)
    with pytest.raises(ExperimentError, match="no result"):
        store(tmp_path / "nothing", shelf)
    with pytest.raises(ExperimentError, match="no result"):
        write_report(shelf)
    assert not shelf.report.exists()
    assert not shelf.recorded.exists()
    assert check_report(shelf) is not None


def _command(*words: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "harness_experiments", "report", *words],
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )


def test_the_command_makes_the_report_and_finds_a_change_by_hand(tmp_path: Path) -> None:
    source, into = _store(tmp_path, result(_half, tasks=4, repetitions=3)), str(tmp_path / "docs")
    assert _command("--from", str(source), "--into", into).returncode == 0
    path = tmp_path / "docs" / "EXPERIMENTS.md"
    assert "| E1 | Made for a test | other | undecided |" in path.read_text(encoding="utf-8")
    assert _command("--check", "--into", into).returncode == 0
    path.write_text(path.read_text(encoding="utf-8").replace("undecided", "win"), encoding="utf-8")
    changed = _command("--check", "--into", into)
    assert changed.returncode == 1
    assert (
        "ERR_EXPERIMENT_REPORT: the report is not the one of the stored results" in changed.stderr
    )
    # From what is stored it is made again without a run, for example when the judge says it anew.
    assert _command("--into", into).returncode == 0
    assert _command("--check", "--into", into).returncode == 0
    assert "| undecided |" in path.read_text(encoding="utf-8")
    # The result of the pilot lies in the same folder, and it has a page of its own.
    (tmp_path / "docs" / "recorded" / "e6.json").write_text('{"format": "pilot_result/1"}', "utf-8")
    assert _command("--check", "--into", into).returncode == 0
    # A changed number in a stored result gives no page at all, and not a new one that fits it.
    stored = tmp_path / "docs" / "recorded" / "e1.json"
    text = stored.read_text(encoding="utf-8")
    stored.write_text(text.replace(",500,", ",400,", 1), encoding="utf-8")
    assert stored.read_text(encoding="utf-8") != text
    for words in ((), ("--check",)):
        refused = _command(*words, "--into", into)
        assert (refused.returncode, "ERR_EXPERIMENT_RECORD" in refused.stderr) == (2, True)
    nothing = _command("--into", str(tmp_path / "empty"))
    assert (nothing.returncode, "no result" in nothing.stderr) == (2, True)


def test_the_page_of_the_repository_is_the_one_of_its_stored_results() -> None:
    shelf = Shelf()
    assert check_report(shelf) is None
    stored = {path.stem for path in shelf.recorded.glob("*.json")}
    # The results of the pilot (`suite-a`, `e6`, `g1`) and of suite B (`core`) are on pages of their
    # own.
    others = {"suite-a", "e6", "g1", "core"}
    assert others <= stored
    assert sorted(stored - others) == ["e1", "e2", "e3", "e4", "e5"]
