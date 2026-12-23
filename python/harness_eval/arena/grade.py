"""Calls the grader on what an arm left (decision D13).

The grader is a program of its own: this Python with `-I`, so that it reads no `PYTHON*` variable,
no user folder and nothing from its current folder. Its compiled files come from a new empty folder
and not from the `__pycache__` folders next to the code, where an arm could put its own. It gets a
new empty current folder, a new HOME and TMPDIR, and a copy of the work folder. Nothing that an arm
could write is on a path from which the grader loads code or settings.

Only a verdict counts: exit code 0 or 1 together with the receipt that says the same. Everything
else means that the grader could not run, and that is no result of the arm.
"""

from __future__ import annotations

import json
import shutil
import sys
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import build_env, make_folders
from harness_eval.arena.processes import Identity
from harness_eval.arena.task import Task

Verdict = Literal["solved", "failed"]
GRADER = ["-m", "harness_eval.graders", "grade"]
GRADER_LIMIT_S = 900.0
GRADER_OUTPUT_LIMIT = 4 << 20
VERDICTS: Mapping[int, tuple[str, Verdict]] = {
    0: ("pass", "solved"),
    1: ("fail", "failed"),
}


@dataclass(frozen=True)
class Grade:
    """The verdict, or None when the grader could not run, with the reason in the incidents."""

    verdict: Verdict | None
    incidents: tuple[str, ...]
    stdout: bytes = b""
    stderr: bytes = b""


def grader_command(task: Path, workspace: Path, transcript: Path, cache: Path) -> list[str]:
    python = [sys.executable, "-I", "-X", f"pycache_prefix={cache}"]
    paths = ["--task", str(task), "--workspace", str(workspace), "--transcript", str(transcript)]
    return [*python, *GRADER, *paths]


def grade(
    task: Task,
    workspace: Path,
    transcript: str | None,
    *,
    run_folder: Path,
    mark: str,
    host_env: Mapping[str, str],
    grace_s: float,
    on_start: Callable[[Identity], None] | None = None,
) -> Grade:
    """Grade a kept work folder. It is copied first, so that the evidence stays what it was."""
    if task.spec.facts is not None and transcript is None:
        return Grade(
            None,
            ("ERR_GRADER: the task asks for an answer in words, and the output does not say it",),
        )
    folders = make_folders(run_folder, mark)
    folders.work.rmdir()
    shutil.copytree(workspace, folders.work, symlinks=True)
    text = folders.root / "transcript.txt"
    text.write_text(transcript or "", encoding="utf-8", errors="backslashreplace")
    empty = folders.root / "empty"
    empty.mkdir()
    try:
        result = run_bounded(
            grader_command(task.folder, folders.work, text, folders.root / "compiled"),
            cwd=empty,
            env=build_env(host_env, root=folders.root),
            deadline_s=GRADER_LIMIT_S,
            grace_s=grace_s,
            output_limit=GRADER_OUTPUT_LIMIT,
            log_dir=folders.log,
            stdin_text=None,
            mark=mark,
            on_start=on_start,
        )
    except ArenaError as error:
        return Grade(None, (f"ERR_GRADER: {error}",))
    return _read(task, result)


def _read(task: Task, result: RunResult) -> Grade:
    notes: list[str] = []
    if result.leftovers or result.not_proven:
        # The tests run the code of the arm, so this is its doing and not the grader's.
        notes.append("ERR_LEFTOVER_PROCESSES: the judged code left processes behind the tests")
    verdict, reason = _verdict(task, result)
    if verdict is None:
        notes.insert(0, f"ERR_GRADER: {reason}")
    return Grade(verdict, tuple(notes), result.stdout, result.stderr)


def _verdict(task: Task, result: RunResult) -> tuple[Verdict | None, str]:
    """The verdict, or None and the reason why there is none."""
    if result.timed_out:
        return None, f"the grader did not finish in {GRADER_LIMIT_S:.0f} seconds"
    if result.output_exceeded or result.disk_low:
        return None, "the grader was stopped: too much output or too little free disk space"
    if result.exit_code is None or result.exit_code not in VERDICTS:
        return None, f"the grader ended with exit code {result.exit_code}"
    word, verdict = VERDICTS[result.exit_code]
    # Python itself ends with 1 when a program breaks, so the number alone is no verdict.
    try:
        receipt = json.loads(result.stdout)
        said = (receipt["task_id"], receipt["verdict"])
    except (ValueError, KeyError, TypeError, RecursionError):
        return None, f"exit code {result.exit_code} without a receipt"
    if said != (task.spec.id, word):
        return None, f"the receipt does not fit exit code {result.exit_code}"
    return verdict, ""
