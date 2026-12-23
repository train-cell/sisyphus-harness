"""Before the first attempt: do the tools of the runner and the grader work here, and does a wall
stand around the judged code? After an hour a missing `node` would look like a fault of the arms,
and a run without a wall could not be used for a promotion.

The answer comes from the real grader, in the environment that it will have in the run: it grades
the untouched start state of one task of each language.
"""

from __future__ import annotations

import hashlib
import subprocess
from collections.abc import Mapping
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.grade import grade
from harness_eval.arena.isolate import close_run_folder, new_mark, open_run_folder, run_folder_of
from harness_eval.arena.processes import process_table, stop_left_in
from harness_eval.arena.task import Suite
from harness_eval.graders.sandbox import NONE

TOOL_LIMIT_S = 60
NO_WALL = (
    "ERR_ISOLATION_NONE: no sandbox works here, so judged code can read the right values of its "
    "task, and the report says so. A sandbox does not start inside another one on macOS: when the "
    "runner itself runs in one, start it outside"
)


def check_tools() -> None:
    """Refuse to begin when a tool of the runner itself is missing."""
    process_table()
    try:
        done = subprocess.run(
            ["git", "--version"], capture_output=True, timeout=TOOL_LIMIT_S, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ArenaError("ERR_TOOL_MISSING", "git does not run here") from error
    if done.returncode != 0:
        raise ArenaError("ERR_TOOL_MISSING", "git does not run here")


def check_judge(
    suite: Suite, out: Path, tmp_base: Path, host_env: Mapping[str, str], grace_s: float
) -> list[str]:
    """What the user should know about the judge before the run. Refuses when it cannot judge.

    The folder has a name that follows from `out`, so that the next start finds what a runner left
    that was killed right here."""
    token = hashlib.sha256(str(out).encode("utf-8", "surrogateescape")).hexdigest()[:32]
    folder = run_folder_of(tmp_base, token)
    stop_left_in(folder, grace_s)
    close_run_folder(folder)
    open_run_folder(folder)
    walls: dict[str, str] = {}
    try:
        for task in {task.spec.code_language: task for task in suite.tasks}.values():
            language = task.spec.code_language
            found = grade(
                task,
                task.repo_dir,
                "",
                run_folder=folder,
                mark=new_mark(),
                host_env=host_env,
                grace_s=grace_s,
            )
            if found.verdict is None:
                raise ArenaError(
                    "ERR_TOOL_MISSING",
                    f"a task with code_language {language} cannot be graded here: "
                    f"{'; '.join(found.incidents)}",
                )
            if found.isolation is not None:
                walls[language] = found.isolation
    finally:
        close_run_folder(folder)
    said = [f"judged code in {name} runs behind {wall}" for name, wall in sorted(walls.items())]
    return [*said, NO_WALL] if NONE in walls.values() else said
