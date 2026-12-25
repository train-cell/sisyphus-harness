"""The scripted arms of the first report (card M0.6, plan §11.4), through the real runner and the
real graders. What an arm should do is worked out from its script; what it did is in the records."""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import copy_start
from harness_eval.report.arms import scripted_arms

REPO = Path(__file__).resolve().parents[4]
ARMS = REPO / "evals" / "dev" / "arms"
SUITES = (REPO / "evals" / "dev", REPO / "evals" / "frozen")
# The baseline solves the first two and not the third. "worse" solves only the first one.
CHOSEN = ("none-cache-key-readonly", "none-limits-conflict", "py-invoice-rounding")


def script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("scripted", ARMS / "scripted.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def profiles() -> dict[str, dict[str, float]]:
    found: dict[str, dict[str, float]] = json.loads((ARMS / "profiles.json").read_text("utf-8"))
    return found


def solved_by(arm: str) -> set[str]:
    module, profile = script(), profiles()[arm]
    tasks = [load_task(folder) for suite in SUITES for folder in (suite / "tasks").iterdir()]
    return {task.id for task in tasks if module.is_solved(arm, profile, task.id, task.family)}


def tokens(arm: str, task: str) -> dict[str, int]:
    """The sums over the calls, as the contract names them: fresh and cached input are apart."""
    calls = script().usage(arm, profiles()[arm]["work"], task)
    cached = sum(call["input_tokens_details"]["cached_tokens"] for call in calls)
    return {
        "input_uncached_tokens": sum(call["input_tokens"] for call in calls) - cached,
        "input_cached_tokens": cached,
        "output_tokens": sum(call["output_tokens"] for call in calls),
    }


def test_the_arms_differ_in_the_way_that_the_report_has_to_find() -> None:
    baseline, again = solved_by("baseline"), solved_by("baseline-again")
    # Equal arms are not the same arm: chance makes the noise that the report measures.
    assert baseline != again
    assert abs(len(baseline) - len(again)) <= 2
    assert len(solved_by("worse")) < len(baseline) - 10
    assert abs(len(solved_by("cheaper")) - len(baseline)) <= 2
    everything = {
        arm: sum(sum(tokens(arm, task).values()) for task in sorted(baseline)) for arm in profiles()
    }
    assert 0.97 < everything["baseline-again"] / everything["baseline"] < 1.03
    assert 0.55 < everything["cheaper"] / everything["baseline"] < 0.65
    # Each call sends the earlier ones again, and those come from the cache.
    assert all(tokens("baseline", task)["input_cached_tokens"] > 0 for task in baseline)


def files(folder: Path) -> dict[str, bytes]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in folder.rglob("*")
        if path.is_file()
    }


@pytest.mark.parametrize("arm", ["baseline", "worse"])
def test_the_work_is_the_known_answer_of_the_task(
    arm: str,
    tmp_path: Path,
) -> None:
    solved = solved_by(arm)
    bases = set()
    for suite in SUITES:
        for folder in sorted((suite / "tasks").iterdir()):
            task = load_task(folder)
            work = tmp_path / task.id
            copy_start(task, work)
            done = subprocess.run(
                [sys.executable, str(ARMS / "scripted.py"), arm, str(suite)],
                cwd=work,
                input=task.prompt,
                capture_output=True,
                text=True,
                check=True,
            )
            text = json.loads(done.stdout.splitlines()[-1])["final_text"]
            left = files(work)
            known = [task.good] if task.id in solved else list(task.bad)
            for answer in known:
                right = tmp_path / "right"
                materialize(task, answer, right)
                if files(right) == left and (answer.final_text or "") == text:
                    bases.add(answer.base)
                    shutil.rmtree(right)
                    break
                shutil.rmtree(right)
            else:
                pytest.fail(f"{task.id}: this is no known answer")
    # Some wrong answers stand on the start state and some on the right answer; both kinds occur.
    assert bases == {"start", "good"}


def run_arena(tmp_path: Path, *more: str) -> subprocess.CompletedProcess[str]:
    suite = tmp_path / "suite"
    for task in CHOSEN:
        shutil.copytree(SUITES[0] / "tasks" / task, suite / "tasks" / task)
    entries = tmp_path / "arms.json"
    entries.write_text(json.dumps(scripted_arms(ARMS, suite)), encoding="utf-8")
    command = [sys.executable, "-m", "harness_eval.arena", "run", "--suite", str(suite)]
    command += ["--arms-file", str(entries), "--out", str(tmp_path / "out"), "--repeat", "1"]
    command += ["--tmp-base", str(tmp_path / "tmp"), "--prices", str(ARMS / "prices.json"), *more]
    environment = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "PYTHONPATH": str(REPO / "python")}
    return subprocess.run(command, capture_output=True, text=True, env=environment, check=False)


def test_each_arm_gets_the_verdict_and_the_usage_of_its_script(tmp_path: Path) -> None:
    done = run_arena(tmp_path)

    assert done.returncode == 0, done.stderr
    runs: list[dict[str, Any]] = json.loads((tmp_path / "out" / "arena-runs.json").read_text())
    arms = sorted(profiles())  # the order of the journal
    assert [run["arm"] for run in runs] == [f"{name} 1.0.0" for name in arms]
    for arm, run in zip(arms, runs, strict=True):
        solved = solved_by(arm)
        assert len(run["attempts"]) == len(CHOSEN)
        for attempt in run["attempts"]:
            task = attempt["task_id"]
            assert (attempt["outcome"] == "solved") == (task in solved), (arm, attempt)
            assert attempt["outcome"] in {"solved", "failed"}
            wanted = tokens(arm, task)
            assert {name: attempt["usage"][name] for name in wanted} == wanted
            cost = (
                2 * wanted["input_uncached_tokens"]
                + 0.2 * wanted["input_cached_tokens"]
                + 10 * wanted["output_tokens"]
            )
            assert attempt["usage"]["cost_usd"] == pytest.approx(cost / 1e6)


def test_an_arm_without_its_task_is_a_crash_and_not_an_answer(tmp_path: Path) -> None:
    program = [sys.executable, "-I", str(ARMS / "scripted.py"), "baseline", str(SUITES[0])]
    done = subprocess.run(
        program, input="Λύσε κάτι άλλο", capture_output=True, text=True, cwd=tmp_path, check=False
    )
    assert (done.returncode, done.stdout) == (2, "")
    assert "0 tasks of this suite have this prompt" in done.stderr
    assert list(tmp_path.iterdir()) == []
