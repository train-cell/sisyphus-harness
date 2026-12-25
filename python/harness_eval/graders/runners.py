"""Runs the case program of a task next to a copy of the answer, and has the reports judged here.

Two processes take part. The one behind the wall holds the judged code and says what came out. This
one knows the right values and decides, after the other one has ended. The visible tests are for the
arm: only the self-test runs them, on the good answer.
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from harness_eval.graders import cases
from harness_eval.graders.model import FAIL, PASS, CheckResult, TaskSpec
from harness_eval.graders.processes import Ran, RunnerError
from harness_eval.graders.programs import HELPERS, LANGUAGES, RUST_LIBRARY, Language, Room
from harness_eval.graders.sandbox import NONE, open_box
from harness_eval.graders.workspace import copy_work, reading_the_work

VISIBLE = "visible-tests"
LIMIT_S = 60.0


@dataclass(frozen=True)
class CaseRun:
    """The judged reports, and the name of the wall that stood around the program."""

    result: CheckResult
    isolation: str


@contextmanager
def _room(task: TaskSpec, folder: Path, limit_s: float, needs_wall: bool = False) -> Iterator[Room]:
    """A new folder below TMPDIR with a copy of the work. TMPDIR of a caller can carry a mark, by
    which it finds programs that were left over, so the folder keeps that path."""
    with tempfile.TemporaryDirectory(prefix="grade-", ignore_cleanup_errors=True) as tmp:
        place = Path(tmp).resolve()
        tool = LANGUAGES[task.code_language].tool()
        box = open_box(place, task.root, task.root / "grader" / "expected.json", tool)
        if needs_wall and box.name == NONE:
            raise RunnerError("no wall stands around the judged code here, so it does not run")
        work = place / "work"
        copy_work(task, folder, work)
        yield Room(place, work, box, tool, limit_s)


def _probe(code_language: str) -> str:
    """Runs a case program without judged code. Says why it did not report, or nothing."""
    language = LANGUAGES[code_language]
    with tempfile.TemporaryDirectory(prefix="grade-probe-", ignore_cleanup_errors=True) as tmp:
        place = Path(tmp).resolve()
        work = place / "work"
        (work / "src").mkdir(parents=True)
        (work / RUST_LIBRARY).write_text("", encoding="utf-8")
        (work / language.case_file).write_text(language.probe, encoding="utf-8")
        shutil.copyfile(HELPERS / language.helper, work / language.helper)
        secret = place.parent / "grade-no-such-file"
        tool = language.tool()
        room = Room(place, work, open_box(place, HELPERS, secret, tool), tool, LIMIT_S)
        ran = language.cases(room)
    found, _ = cases.claims_of(ran.text)
    return "" if "probe" in found else ran.problem or ran.text[-600:] or f"exit code {ran.code}"


def _broken_tool(code_language: str) -> str:
    """Why no case program runs on this machine now, or an empty text."""
    try:
        return _probe(code_language)
    except (OSError, subprocess.SubprocessError, RunnerError) as error:
        return f"{type(error).__name__}: {error}"


def _started(language: Language, room: Room) -> Ran:
    """The run of the case program. From its first start on, the work can break what the grader
    needs, such as this folder or the room on the disk, so an exception is a problem of the run."""
    try:
        return language.cases(room)
    except (OSError, subprocess.SubprocessError) as error:
        return Ran(-1, "", f"stopped with {type(error).__name__}: {error}")


def run_cases(
    task: TaskSpec, folder: Path, limit_s: float = LIMIT_S, needs_wall: bool = False
) -> CaseRun:
    """Run the cases on a copy of `folder`, and compare the reports with the right values. With
    `needs_wall` nothing of the work runs on a machine that has no wall."""
    language = LANGUAGES[task.code_language]
    with _room(task, folder, limit_s, needs_wall) as room:
        shutil.copyfile(task.root / "grader" / language.case_file, room.work / language.case_file)
        shutil.copyfile(HELPERS / language.helper, room.work / language.helper)
        ran = _started(language, room)
        isolation = room.box.name
    # The folder of the work is gone. When no case was reported, the tool says who is the cause.
    if not cases.claims_of(ran.text)[0] and (reason := _broken_tool(task.code_language)):
        raise RunnerError(f"no case program runs here: {reason}")
    with reading_the_work():
        return CaseRun(cases.judge(task.cases, task.check, ran), isolation)


def run_cases_behind_a_wall(task: TaskSpec, folder: Path) -> CaseRun:
    return run_cases(task, folder, needs_wall=True)


def run_visible(task: TaskSpec, folder: Path) -> CheckResult:
    """The visible tests of the task on a copy of `folder`. No grade uses them."""
    language = LANGUAGES[task.code_language]
    with _room(task, folder, LIMIT_S) as room:
        ran = language.tests(room, task.tests)
    count = sum(map(int, language.passed.findall(ran.text)))
    if ran.problem or ran.code != 0 or count == 0:
        reason = ran.problem or f"exit code {ran.code}, {count} test(s) passed"
        return CheckResult(VISIBLE, FAIL, f"{reason}: {ran.text[-900:]}")
    return CheckResult(VISIBLE, PASS, f"{count} visible test(s) passed")
