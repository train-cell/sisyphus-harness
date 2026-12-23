"""The order of the attempts, the settings and the labels of a run (plan §11.3, §11.4)."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import pytest
from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.plan import RunLabels, RunSettings, plan_cells
from harness_eval.arena.task import Suite, load_suite
from tests.harness_eval.arena.arena_kit import LAZY, arm, arms_file, make_suite


def three(tmp_path: Path) -> tuple[Suite, list[Arm]]:
    suite = load_suite(make_suite(tmp_path / "suite", "sum-a", "sum-b", "sum-c"))
    names = ("one", "two", "three")
    return suite, load_arms(arms_file(tmp_path / "arms.json", *(arm(n, LAZY) for n in names)))


def orders(suite: Suite, arms: list[Arm], settings: RunSettings) -> list[tuple[str, ...]]:
    return [tuple(a.name for a in cell.order) for cell in plan_cells(suite.tasks, arms, settings)]


def test_every_arm_takes_every_place_equally_often(tmp_path: Path) -> None:
    suite, arms = three(tmp_path)

    found = orders(suite, arms, RunSettings(repeat=2))

    for place in range(3):
        assert set(Counter(order[place] for order in found).values()) == {2}


def test_the_first_arm_changes_with_the_task_and_with_the_repetition(tmp_path: Path) -> None:
    suite, arms = three(tmp_path)
    found = orders(suite, arms, RunSettings(repeat=2))

    # Two repetitions of one task stand next to each other in the plan.
    assert found[0] != found[1]
    assert found[0] != found[2]


def test_the_order_depends_on_the_seed_and_on_nothing_else(tmp_path: Path) -> None:
    suite, arms = three(tmp_path)
    by_seed = {seed: tuple(orders(suite, arms, RunSettings(seed=seed))) for seed in range(20)}

    assert len(set(by_seed.values())) > 1
    assert tuple(orders(suite, list(reversed(arms)), RunSettings(seed=3))) == by_seed[3]


@pytest.mark.parametrize(
    "wrong",
    [
        {"repeat": 0},
        {"repeat": 10_001},
        {"grace_s": -1.0},
        {"grace_s": float("nan")},
        {"grace_s": float("inf")},
        {"output_limit": 10},
        {"output_limit": 1 << 40},
    ],
)
def test_settings_that_make_no_sense_are_refused(wrong: dict[str, float]) -> None:
    with pytest.raises(ArenaError, match="ERR_SETTINGS"):
        RunSettings(**wrong)  # type: ignore[arg-type]


def test_labels_must_fit_the_record_of_the_contract() -> None:
    RunLabels("frozen", "candidate", "exp-1", "cold")
    for wrong in ("", "με κενό", "a b", "x" * 200):
        with pytest.raises(ArenaError, match="ERR_LABEL"):
            RunLabels(wrong)
    with pytest.raises(ArenaError, match="ERR_LABEL"):
        RunLabels("frozen", experiment_id="a b")
    with pytest.raises(ArenaError, match="ERR_LABEL"):
        RunLabels("frozen", purpose="fun")  # type: ignore[arg-type]
