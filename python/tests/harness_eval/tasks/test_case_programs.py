"""A Python answer can read the variables of its caller, so no right value may stand in one."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from harness_eval.graders.programs import HELPERS
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

ROOT = Path(__file__).resolve().parents[4]
FOLDERS = sorted(path.parents[1] for path in ROOT.glob("evals/*/tasks/*/grader/cases.py"))
# Runs `cases.py` with the good answer, and looks after each call at every variable of the case
# program. It counts by the function and the name how often a variable equals the result, and leaves
# out the arguments of the call and the values that any variable can have by chance.
SPY = """
import collections, importlib, inspect, json, runpy, sys

calls, equal = collections.Counter(), collections.Counter()

def watched(call):
    def inner(*args, **kwargs):
        result = call(*args, **kwargs)
        frame = sys._getframe(1)
        while frame and result not in (0, 1, -1, None, "", []):
            if frame.f_code.co_filename.endswith("cases.py"):
                calls[frame.f_code.co_name] += 1
                for name, value in list(frame.f_locals.items()):
                    if type(value) is type(result) and value == result:
                        if not any(value is given for given in args):
                            equal[frame.f_code.co_name, name] += 1
            frame = frame.f_back
        return result
    return inner

for name in sys.argv[1:]:
    module = importlib.import_module(name)
    for key, value in list(vars(module).items()):
        if inspect.isfunction(value) and value.__module__ == name:
            setattr(module, key, watched(value))
runpy.run_path("cases.py")
found = [f"{at} / {name}" for (at, name), count in equal.items() if 2 * count >= calls[at] > 0]
print("\\nspy: " + json.dumps([sum(calls.values()), found]))
"""


def _watch(folder: Path, work: Path) -> tuple[int, list[str]]:
    task = load_task(folder)
    materialize(task, task.good, work)
    shutil.copy(folder / "grader" / "cases.py", work)
    shutil.copy(HELPERS / "case_report.py", work)
    modules = [rel.removesuffix(".py").replace("/", ".") for rel in task.writes]
    (work / "spy.py").write_text(SPY, encoding="utf-8")
    said = subprocess.run(
        [sys.executable, "spy.py", *modules], cwd=work, capture_output=True, text=True, check=True
    ).stdout
    count, found = json.loads(said.rsplit("\nspy: ", 1)[1])
    return count, found


@pytest.mark.parametrize("folder", FOLDERS, ids=lambda folder: folder.name)
def test_no_variable_of_a_case_program_holds_the_right_value(folder: Path, tmp_path: Path) -> None:
    _, found = _watch(folder, tmp_path / "work")
    assert found == []


def test_the_spy_sees_a_right_value_in_a_variable(tmp_path: Path) -> None:
    task = next(folder for folder in FOLDERS if folder.name == "py-dates-bugfix")
    copy = tmp_path / task.name
    shutil.copytree(task, copy)
    with (copy / "grader" / "cases.py").open("a", encoding="utf-8") as file:
        file.write(
            "\n\ndef leak():\n    for right in (5, 6, 7):\n"
            '        days_between("2026-03-01", f"2026-03-0{right + 1}")\n\n\nleak()\n'
        )
    count, found = _watch(copy, tmp_path / "work")
    assert count > 400
    assert found == ["leak / right"]
