"""Runs the case program of a task next to a copy of the answer, and has the reports judged here.

Two processes take part. The one behind the wall holds the judged code and says what came out. This
one knows the right values and decides, after the other one has ended. The visible tests are for the
arm: only the self-test runs them, on the good answer.
"""

from __future__ import annotations

import shutil
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from harness_eval.graders import cases
from harness_eval.graders.model import FAIL, PASS, CheckResult, TaskSpec
from harness_eval.graders.processes import Ran, RunnerError
from harness_eval.graders.programs import HELPERS, LANGUAGES, RUST_LIBRARY, Room
from harness_eval.graders.sandbox import open_box
from harness_eval.graders.workspace import BUILD_PRODUCTS, restore_test_folders

VISIBLE = "visible-tests"
LIMIT_S = 60.0


@dataclass(frozen=True)
class CaseRun:
    """The judged reports, and the name of the wall that stood around the program."""

    result: CheckResult
    isolation: str


@contextmanager
def _room(task: TaskSpec, folder: Path, limit_s: float) -> Iterator[Room]:
    """A new folder below TMPDIR with a copy of the work. TMPDIR of a caller can carry a mark, by
    which it finds programs that were left over, so the folder keeps that path."""
    with tempfile.TemporaryDirectory(prefix="grade-", ignore_cleanup_errors=True) as tmp:
        place = Path(tmp).resolve()
        tool = LANGUAGES[task.code_language].tool()
        box = open_box(place, task.root, task.root / "grader" / "expected.json", tool)
        work = place / "work"
        shutil.copytree(
            folder,
            work,
            symlinks=True,
            ignore=shutil.ignore_patterns(*BUILD_PRODUCTS, "*.pyc"),
        )
        restore_test_folders(task, work)
        yield Room(place, work, box, tool, limit_s)


@lru_cache(maxsize=len(LANGUAGES))
def _broken_tool(code_language: str) -> str:
    """Why no case program runs on this machine, or an empty text. Asked only after a run that
    reported nothing: then the answer or the tool can be the reason."""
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


def _says_nothing(task: TaskSpec, ran: Ran) -> None:
    if not cases.claims_of(ran.text)[0] and (reason := _broken_tool(task.code_language)):
        raise RunnerError(f"no case program runs here: {reason}")


def run_cases(task: TaskSpec, folder: Path, limit_s: float = LIMIT_S) -> CaseRun:
    """Run the cases on a copy of `folder`, and compare the reports with the right values."""
    language = LANGUAGES[task.code_language]
    with _room(task, folder, limit_s) as room:
        shutil.copyfile(task.root / "grader" / language.case_file, room.work / language.case_file)
        shutil.copyfile(HELPERS / language.helper, room.work / language.helper)
        ran = language.cases(room)
        isolation = room.box.name
    _says_nothing(task, ran)
    return CaseRun(cases.judge(task.cases, task.check, ran), isolation)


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
