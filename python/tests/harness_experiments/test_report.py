"""The report comes from the stored results alone, and says what it is about (plan §11.3, §11.4)."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from harness_experiments import report
from harness_experiments.errors import ExperimentError
from harness_experiments.result import RESULT_FILE, Result, save
from tests.harness_experiments.made import result


def _half(arm: str, _task: int, _turn: int) -> tuple[int, bool]:
    return (500 if arm == "other" else 1000), True


@pytest.fixture
def places(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The report and its results in a folder of the test."""
    monkeypatch.setattr(report, "REPORT", tmp_path / "EXPERIMENTS.md")
    monkeypatch.setattr(report, "RECORDED", tmp_path / "recorded")
    return tmp_path


def _store(folder: Path, made: Result) -> Path:
    save(made, folder / "runs" / "e1" / RESULT_FILE)
    return folder / "runs"


def test_a_report_has_each_number_the_bounds_and_the_verdict() -> None:
    text = report.render([result(_half, tasks=4, repetitions=3)])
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
    assert "left out by the settings: Greek tasks, because this one has none." in text
    assert "### Cost of the experiment itself" in text
    assert "cannot show how far the baseline differs from itself" in text


def test_a_win_and_a_number_that_nobody_knows() -> None:
    made = result(_half)
    won = report.render([made])
    assert "**`other`: win.**" in won
    assert "A smaller difference is noise." in won
    first, *others = made.attempts
    broken = replace(first, fresh_tokens=None, outcome="crashed", why="ERR_PRODUCT: it stopped")
    text = report.render([replace(made, attempts=(broken, *others))])
    assert "nothing to compare with" in " ".join(text.split())
    assert "ERR_PRODUCT: it stopped. It counts as a failure" in text


def test_the_report_is_made_from_the_stored_results_and_a_change_by_hand_is_found(
    places: Path,
) -> None:
    source = _store(places, result(_half, tasks=4, repetitions=3))
    path = report.write_report(source)
    assert report.check_report() is None
    path.write_text(path.read_text(encoding="utf-8").replace("undecided", "win"), encoding="utf-8")
    assert report.check_report() == "the report is not the one of the stored results"
    path.unlink()
    assert report.check_report() is not None


def test_a_quick_look_and_an_empty_folder_are_not_reported(places: Path) -> None:
    made = result(_half, tasks=1, repetitions=1)
    quick = replace(made, protocol={**made.protocol, "is_quick": True})
    with pytest.raises(ExperimentError, match="quick look"):
        report.write_report(_store(places, quick))
    with pytest.raises(ExperimentError, match="no result"):
        report.write_report(places / "nothing")
    assert not (places / "EXPERIMENTS.md").exists()
