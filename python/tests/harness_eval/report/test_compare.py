"""Two arms side by side: what happened, with bounds, and never a verdict (plan H12, H11)."""

from __future__ import annotations

import json
import shutil
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.report.__main__ import main
from harness_eval.report.compare import ArmOfRun, compare_arms, side_by_side
from harness_eval.report.errors import ReportError
from harness_eval.report.recorded import MAIN, load
from harness_eval.report.runs import Bench
from tests.harness_eval.report.report_kit import STORED, small_run


@pytest.fixture(scope="module")
def bench(tmp_path_factory: pytest.TempPathFactory) -> Bench:
    return small_run(tmp_path_factory.mktemp("compare"))[0]


def place(bench: Bench, run: str, arm: str | None = None) -> str:
    folder = str(bench.folder / run)
    return folder if arm is None else f"{folder}:{arm}"


def notes(result: dict[str, Any]) -> set[str]:
    return {note["code"] for note in result["notes"]}


def test_two_arms_of_one_run_stand_side_by_side(bench: Bench) -> None:
    result = compare_arms(
        place(bench, "main-dev", "baseline"), place(bench, "main-dev", "worse"), bench.root
    )
    assert (result["second_better"], result["second_worse"], result["same"]) == (0, 1, 1)
    assert [arm["name"] for arm in result["arms"]] == ["baseline", "worse"]
    assert [arm["solved"] for arm in result["arms"]] == [1, 0]
    lost = [task["task"] for task in result["tasks"] if task["difference"] == -1]
    assert lost == ["none-limits-conflict"]
    # Two tasks, once each: nothing is claimed, whatever the numbers look like.
    assert result["verdict"] is None
    assert "declared before the run" in result["why_no_verdict"]
    assert {"few-repetitions", "few-families"} <= notes(result)
    effect = result["solved_difference"]
    assert (effect["estimate"], effect["at_least"], effect["at_most"]) == (-0.5, None, None)


def test_arms_of_two_runs_are_compared_and_a_run_with_one_arm_needs_no_name(bench: Bench) -> None:
    result = compare_arms(
        place(bench, "earlier-dev"), place(bench, "main-dev", "cheaper"), bench.root
    )
    assert [arm["name"] for arm in result["arms"]] == ["baseline", "cheaper"]
    assert "two-runs" in notes(result)
    assert result["arms"][1]["tokens"]["total"] < result["arms"][0]["tokens"]["total"]


@pytest.mark.parametrize(
    ("first", "second", "code"),
    [
        (("main-dev", None), ("main-dev", "worse"), "ERR_COMPARE_ARM"),
        (("main-dev", "άλλο"), ("main-dev", "worse"), "ERR_COMPARE_ARM"),
        (("main-dev", "worse"), ("main-dev", "worse"), "ERR_COMPARE_SAME"),
        (("main-dev", "worse"), ("main-frozen", "worse"), "ERR_COMPARE_SUITE"),
        (("nothing-here", None), ("main-dev", "worse"), "ERR_COMPARE_RUN"),
    ],
)
def test_what_cannot_be_compared_is_refused(
    bench: Bench, first: tuple[str, str | None], second: tuple[str, str | None], code: str
) -> None:
    with pytest.raises(ReportError) as refused:
        compare_arms(place(bench, *first), place(bench, *second), bench.root)
    assert refused.value.code == code
    assert not (bench.folder / "nothing-here").exists()


def test_a_suite_that_was_changed_since_is_not_taken_for_the_same(
    bench: Bench, tmp_path: Path
) -> None:
    shutil.copytree(bench.root / "evals" / "dev", tmp_path / "evals" / "dev")
    task = next((tmp_path / "evals" / "dev" / "tasks").iterdir()) / "task.toml"
    task.write_text(task.read_text(encoding="utf-8") + "\n# changed\n", encoding="utf-8")
    arms = (place(bench, "main-dev", "baseline"), place(bench, "main-dev", "worse"))
    with pytest.raises(ReportError, match="ERR_COMPARE_SUITE"):
        compare_arms(*arms, tmp_path)
    assert compare_arms(*arms, tmp_path, bench.root / "evals" / "dev")["same"] == 1


def test_a_run_that_was_changed_is_not_used(bench: Bench, tmp_path: Path) -> None:
    folder = tmp_path / "run"
    shutil.copytree(bench.folder / "main-dev", folder)
    journal = folder / "attempts.jsonl"
    text = journal.read_text(encoding="utf-8")
    journal.write_text(text.replace('"failed"', '"solved"', 1), encoding="utf-8")
    assert journal.read_text(encoding="utf-8") != text
    assert (
        main(["compare", f"{folder}:baseline", f"{folder}:worse", "--root", str(bench.root)]) == 2
    )


def stored(name: str) -> ArmOfRun:
    run = next(item for item in load(STORED).runs if (item.part, item.suite) == (MAIN, "dev"))
    return ArmOfRun(run, name, {})


def families() -> dict[str, str]:
    return {task.task: task.family for task in load(STORED).suites["dev"].tasks}


def test_bounds_count_each_family_once_and_hold_the_known_truth() -> None:
    worse = side_by_side(stored("baseline"), stored("worse"), families())["solved_difference"]
    # The script of "worse" loses 35 points more. Eleven families show that, and do not prove it.
    assert worse["at_least"] < -0.35 < worse["at_most"]
    assert worse["estimate"] == pytest.approx(-3 / 11)
    assert worse["at_most"] > 0
    same = side_by_side(stored("baseline"), stored("equal"), families())["solved_difference"]
    assert same["at_least"] < 0 < same["at_most"]
    turned = side_by_side(stored("worse"), stored("baseline"), families())["solved_difference"]
    assert turned["at_least"] == pytest.approx(-worse["at_most"])


def test_an_unknown_value_makes_the_sum_unknown_and_never_zero() -> None:
    arm = stored("worse")
    attempts = list(arm.run.attempts)
    at = next(number for number, item in enumerate(attempts) if item.arm == "worse")
    attempts[at] = replace(attempts[at], cost_usd=None, isolation="none")
    changed = replace(arm, run=replace(arm.run, attempts=tuple(attempts)))
    result = side_by_side(stored("baseline"), changed, families())
    assert result["arms"][1]["cost_usd"]["total"] is None
    assert result["arms"][1]["cost_usd"]["unknown"] == 1
    assert result["arms"][0]["cost_usd"]["total"] > 0
    assert {"no-wall", "walls-differ"} <= notes(result)


def test_a_fault_of_ours_is_counted_and_is_no_result_of_the_arm() -> None:
    arm = stored("worse")
    task = arm.attempts[0].task
    broken = tuple(
        replace(item, incident=True, outcome="crashed")
        if (item.arm, item.task) == ("worse", task)
        else item
        for item in arm.run.attempts
    )
    result = side_by_side(
        stored("baseline"), replace(arm, run=replace(arm.run, attempts=broken)), families()
    )
    row = next(item for item in result["tasks"] if item["task"] == task)
    assert (row["second"]["attempts"], row["difference"]) == (0, None)
    assert "incidents" in notes(result)
    # The tasks that are left may be the easy ones, so nothing is estimated.
    assert result["solved_difference"] is None


def test_an_arm_without_any_result_has_no_numbers() -> None:
    arm = stored("worse")
    broken = tuple(replace(item, incident=item.arm == "worse") for item in arm.run.attempts)
    changed = replace(arm, run=replace(arm.run, attempts=broken))
    told = side_by_side(stored("baseline"), changed, families())["arms"][1]
    assert told["attempts"] == 0
    for name in ("tokens", "cost_usd", "wall_ms"):
        assert told[name] == {"total": None, "per_solved": None, "unknown": 0}


def test_the_command_prints_one_json_value(
    bench: Bench, capsys: pytest.CaptureFixture[str]
) -> None:
    arms = [place(bench, "main-dev", "baseline"), place(bench, "main-dev", "worse")]
    assert main(["compare", *arms, "--root", str(bench.root)]) == 0
    said = capsys.readouterr()
    assert json.loads(said.out)["second_worse"] == 1
    assert main(["compare", arms[0], str(bench.folder), "--root", str(bench.root)]) == 2
    said = capsys.readouterr()
    assert (said.out, "ERR_COMPARE_RUN" in said.err) == ("", True)
