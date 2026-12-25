"""The settings of an experiment are complete and fit together, or nothing runs (plan §11.4)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_experiments.errors import ExperimentError
from harness_experiments.settings import experiments_in, load_experiment
from tests.harness_experiments.lab import Lab

Change = Callable[[dict[str, Any]], Any]


def test_good_settings_are_read(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    found = load_experiment(lab.root, "e1")
    assert experiments_in(lab.root) == ["e1"]
    assert (found.baseline, found.again, found.candidates) == (
        "baseline",
        "baseline-again",
        ("aided",),
    )
    assert [task.spec.id for task in found.suite.tasks] == ["el-price", "en-size"]
    assert len(found.digest()) == 64


def test_another_layout_of_the_file_is_the_same_experiment(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    before = load_experiment(lab.root, "e1").digest()
    path = lab.folder / "experiment.json"
    path.write_text(path.read_text(encoding="utf-8").replace("\n", "\n  "), encoding="utf-8")
    assert load_experiment(lab.root, "e1").digest() == before


@pytest.mark.parametrize(
    ("change", "why"),
    [
        (lambda s: s.pop("stop_rule"), "it has no stop_rule"),
        (lambda s: s.update(hint="x"), "nobody knows hint"),
        (lambda s: s.update(win=" "), "win is no text"),
        (lambda s: s.update(repetitions=0), "repetitions is a whole number"),
        (lambda s: s.update(repetitions=True), "repetitions is a whole number"),
        (lambda s: s.update(id="e2"), "ID of its folder"),
        (lambda s: s["limits"].pop("token_limit"), "limits are"),
        (lambda s: s["limits"].update(time_limit_s=0), "limits are"),
        # A limit can only be tighter than the one of the task.
        (lambda s: s["limits"].update(time_limit_s=601), "limits are"),
        (lambda s: s.update(quick_task="other"), "quick_task"),
        (lambda s: s["tasks"].pop("en-size"), "exactly the tasks"),
        (lambda s: s.update(specials=["beauty"]), "specials are some of"),
        (lambda s: s["arms"].pop("baseline-again"), "one baseline"),
        (lambda s: s["arms"].pop("aided"), "candidates"),
        (lambda s: s["arms"]["baseline-again"]["setup"].update(flags=["x"]), "exactly as baseline"),
        (lambda s: s["measure"].update(margin=0.2), "the margin is fixed"),
        (lambda s: s["measure"].update(limit=9), "outside"),
        (lambda s: s["measure"].update(primary="success"), "allowed belongs"),
        (lambda s: s["measure"].update(primary="beauty"), "no measure"),
    ],
)
def test_wrong_settings_are_refused(tmp_path: Path, change: Change, why: str) -> None:
    lab = Lab(tmp_path)
    change(lab.settings)
    lab.write_down()
    with pytest.raises(ExperimentError, match=why) as refused:
        load_experiment(lab.root, "e1")
    assert refused.value.code == "ERR_EXPERIMENT_SETTINGS"


def test_a_changed_task_is_refused(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    prompt = lab.folder / "suite/tasks/en-size/repo/notes/size.txt"
    prompt.write_text("8\n", encoding="utf-8")
    with pytest.raises(ExperimentError, match="names another one"):
        load_experiment(lab.root, "e1")


@pytest.mark.parametrize("name", ["e9", "../e1", "x", ""])
def test_an_unknown_experiment_is_refused(tmp_path: Path, name: str) -> None:
    lab = Lab(tmp_path)
    with pytest.raises(ExperimentError, match="There are: e1") as refused:
        load_experiment(lab.root, name)
    assert refused.value.code == "ERR_EXPERIMENT_UNKNOWN"


@pytest.mark.parametrize("text", ["{", '{"id": "e1", "id": "e1"}', "[]"])
def test_a_broken_file_is_refused(tmp_path: Path, text: str) -> None:
    lab = Lab(tmp_path)
    (lab.folder / "experiment.json").write_text(text, encoding="utf-8")
    with pytest.raises(ExperimentError) as refused:
        load_experiment(lab.root, "e1")
    assert refused.value.code == "ERR_EXPERIMENT_SETTINGS"
