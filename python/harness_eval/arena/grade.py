"""Calls the grader on what an arm left (decisions D13, D15 and D16).

The grader is a program of its own: this Python with `-I`, so that it reads no `PYTHON*` variable,
no user folder and nothing from its current folder. Its compiled files come from a new empty folder
and not from the `__pycache__` folders next to the code, where an arm could put its own. It gets a
new empty current folder, HOME and TMPDIR. Nothing that an arm could write is on a path from which
the grader loads code or settings.

The kept work is only read: the grader makes the copy that it judges below its TMPDIR. The name of
that folder holds our mark, and so does the environment of every program that the grader starts.

Only a verdict counts: exit code 0 or 1 together with the receipt that says the same. Everything
else means that the grader could not run, and that is no result of the arm. There is one exception
(decision D16): when the grader had to be stopped, or broke down, after it had said that it begins
with the work, then the work did that, and the answer is failed.
"""

from __future__ import annotations

import json
import os
import signal
import sys
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import build_env, make_folders
from harness_eval.arena.processes import Identity
from harness_eval.arena.rights import unlock
from harness_eval.arena.task import Task
from harness_eval.graders.grading import WORK_BEGINS
from harness_eval.graders.model import ERROR, FAIL, PASS
from harness_eval.graders.receipt import GradeReceipt

Verdict = Literal["solved", "failed"]
GRADER = ["-m", "harness_eval.arena.judge"]
# More than all limits of the grader together: two builds, two starts, and the same for its tool.
GRADER_LIMIT_S = 900.0
GRADER_OUTPUT_LIMIT = 4 << 20
# No right answer writes so much while it is judged.
JUDGED_LIMIT_BYTES = 256 << 20
# How a program ends that breaks down by itself. SIGKILL is not here: that comes from outside.
BROKE_DOWN = frozenset(
    {signal.SIGSEGV, signal.SIGBUS, signal.SIGABRT, signal.SIGILL, signal.SIGFPE, signal.SIGTRAP}
)
VERDICTS: Mapping[int, tuple[str, Verdict | None]] = {
    0: (PASS, "solved"),
    1: (FAIL, "failed"),
    2: (ERROR, None),
}


@dataclass(frozen=True)
class Grade:
    """The verdict, or None when the grader could not run, with the reason in the incidents.
    `isolation` is the wall around the judged code; None means that no judged code ran."""

    verdict: Verdict | None
    incidents: tuple[str, ...]
    stdout: bytes = b""
    stderr: bytes = b""
    isolation: str | None = None


def grader_command(cache: Path) -> list[str]:
    return [sys.executable, "-I", "-X", f"pycache_prefix={cache}", *GRADER]


def grader_input(task: Path, workspace: Path, transcript: Path) -> str:
    """What to judge, for the standard input of the grader (`judge.py` says why)."""
    paths = ["--task", str(task), "--workspace", str(workspace), "--transcript", str(transcript)]
    return json.dumps(paths)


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
    """Grade a kept work folder. `transcript` is what the arm said at its end; None means that its
    output has no place for that, which is no fault of the arm."""
    if task.spec.needs_answer and transcript is None:
        return Grade(
            None,
            ("ERR_GRADER: the task asks for an answer, and the output of this arm never has one",),
        )
    folders = make_folders(run_folder, mark)
    text = folders.root / "transcript.txt"
    text.write_text(transcript or "", encoding="utf-8", errors="backslashreplace")
    try:
        # The output needs no copy: an attempt that ends in the middle of this is judged anew.
        result = run_bounded(
            grader_command(folders.root / "compiled"),
            cwd=folders.work,
            env=build_env(host_env, root=folders.root),
            deadline_s=GRADER_LIMIT_S,
            grace_s=grace_s,
            output_limit=GRADER_OUTPUT_LIMIT,
            copy_dir=None,
            stdin_text=grader_input(task.folder, workspace, text),
            mark=mark,
            on_start=on_start,
        )
    except ArenaError as error:
        return Grade(None, (f"ERR_GRADER: {error}",))
    notes: list[str] = []
    if result.leftovers or result.not_proven or result.output_held:
        # Only judged code can leave something behind, so this is not the doing of the grader.
        notes.append("ERR_LEFTOVER_PROCESSES: the judged code left processes behind")
    if filled_the_disk(result, folders.tmp):
        notes.append("ERR_JUDGED_DISK: the judged code filled the disk, so the answer is failed")
        return Grade("failed", tuple(notes), result.stdout, result.stderr)
    if doing := _doing_of_the_work(result):
        notes.append(f"ERR_JUDGED_WORK: {doing} while it judged the work, so the answer is failed")
        return Grade("failed", tuple(notes), result.stdout, result.stderr)
    verdict, reason, isolation = _read(task, result)
    if verdict is None:
        notes.insert(0, f"ERR_GRADER: {reason}")
    return Grade(verdict, tuple(notes), result.stdout, result.stderr, isolation)


def _doing_of_the_work(result: RunResult) -> str:
    """What the work did to the grader, or an empty text. Before the grader says that it begins with
    the work, nothing of the arm has reached it, so then the cause lies with us."""
    if WORK_BEGINS.encode() not in result.stderr:
        return ""
    if result.timed_out:
        return f"the grader did not finish in {GRADER_LIMIT_S:.0f} seconds"
    if result.output_exceeded:
        return "the grader said too much"
    if result.too_many:
        return "the judged code left no room for another process"
    if result.exit_code is not None and -result.exit_code in BROKE_DOWN:
        return f"the grader broke down with signal {-result.exit_code}"
    return ""


def filled_the_disk(result: RunResult, folder: Path) -> bool:
    """Whether the program that was stopped on a full disk is the one that filled it. `folder` is
    where it could write; its rights are not kept."""
    return result.disk_low and bytes_below(folder) + result.disk_freed > JUDGED_LIMIT_BYTES


def bytes_below(folder: Path) -> int:
    """What the files below a folder take on the disk. What is shut is opened, so that nobody can
    hide there what fills the disk."""
    if folder.is_symlink():
        return 0
    total = 0
    with suppress(OSError):
        unlock(str(folder))
    for place, folders, names in os.walk(folder):
        for name in (*folders, *names):
            with suppress(OSError):
                total += unlock(str(Path(place, name))).st_blocks * 512
    return total


def _read(task: Task, result: RunResult) -> tuple[Verdict | None, str, str | None]:
    """The verdict and the wall, or None and the reason why there is no verdict."""
    if result.timed_out:
        return None, f"the grader did not finish in {GRADER_LIMIT_S:.0f} seconds", None
    if result.output_exceeded or result.disk_low or result.too_many:
        return None, "the grader was stopped: too much output, a full disk or no process left", None
    ended = f"the grader ended with exit code {result.exit_code}"
    if result.exit_code is None or result.exit_code not in VERDICTS:
        return None, ended, None
    word, verdict = VERDICTS[result.exit_code]
    # Python itself ends with 1 when a program breaks, so the number alone is no verdict.
    try:
        receipt = GradeReceipt.model_validate_json(result.stdout)
    except ValueError:
        return None, f"{ended} and without a receipt", None
    if (receipt.task_id, receipt.verdict) != (task.spec.id, word):
        return None, f"{ended}, and the receipt does not fit that", None
    causes = [f"{item.name}: {item.detail}" for item in receipt.checks if item.status == ERROR]
    return verdict, "; ".join(causes), receipt.isolation
