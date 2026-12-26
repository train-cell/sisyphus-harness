"""Before the first attempt: do the tools of the runner and the grader work here, and does a wall
stand around the judged code? After an hour a missing `node` would look like a fault of the arms,
and a run without a wall could not be used for a promotion.

The answer comes from the real grader, in the environment that it will have in the run: it grades
the untouched start state of one task of each language.
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from collections.abc import Mapping, Sequence
from pathlib import Path

from harness_eval.arena.adapters import Arm
from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.grade import grade
from harness_eval.arena.isolate import RunPlace, build_env, make_folders, new_mark, write_home
from harness_eval.arena.leftovers import stop_left_in
from harness_eval.arena.processes import process_table
from harness_eval.arena.task import Suite
from harness_eval.graders.sandbox import NONE

TOOL_LIMIT_S = 60
# A program that has to start a kernel, on a computer that has other work too.
ARM_LIMIT_S = 180
ARM_OUTPUT = 1 << 20
DIGEST = re.compile(r"[0-9a-f]{64}")
MAX_REASON = 1000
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


def check_arms(
    arms: Sequence[Arm], out: Path, tmp_base: Path, host_env: Mapping[str, str], grace_s: float
) -> dict[str, str]:
    """Ask each arm that can say it whether it can work here, in the folders and with the
    environment of an attempt. Returns the digest of the program of each of them. Refuses the run
    with what is missing: after the first attempt a missing key would look like a fault of the arm.
    """
    place = _place_for(out, tmp_base, "arms")
    stop_left_in(place, grace_s)
    programs: dict[str, str] = {}
    try:
        for arm in arms:
            command = arm.adapter.check_command()
            if command is not None:
                programs[arm.name] = _program_of(arm, command, place, host_env, grace_s)
    finally:
        place.close()
    return programs


def changed_program(
    arms: Sequence[Arm],
    programs: Mapping[str, str],
    out: Path,
    tmp_base: Path,
    host_env: Mapping[str, str],
    grace_s: float,
) -> str | None:
    """Why the program of an arm is not the one with which the run began (`programs`), or None. The
    attempts of such an arm would be of two versions. Raises when a program cannot say it."""
    place = _place_for(out, tmp_base, "arms")
    now: dict[tuple[str, ...], str] = {}
    try:
        for arm in arms:
            command = arm.adapter.program_command()
            if command is None:
                continue
            asked = tuple(command)
            if asked not in now:
                now[asked] = _program_of(arm, command, place, host_env, grace_s)
            if now[asked] != programs.get(arm.name):
                return (
                    f"ERR_ARM_CHANGED: the program of arm {arm.name} is not the one that this run "
                    "began with"
                )
    finally:
        place.close()
    return None


def _program_of(
    arm: Arm, command: list[str], place: RunPlace, host_env: Mapping[str, str], grace_s: float
) -> str:
    mark = new_mark()
    folders = make_folders(place.open(), mark)
    write_home(folders, arm.adapter.home_files)
    done = run_bounded(
        command,
        cwd=folders.work,
        env=build_env(host_env, root=folders.root),
        deadline_s=ARM_LIMIT_S,
        grace_s=grace_s,
        output_limit=ARM_OUTPUT,
        copy_dir=None,
        stdin_text=None,
        mark=mark,
    )
    why = _why_not(done)
    if why is None:
        try:
            said = json.loads(done.stdout)["program_sha256"]
        except (ValueError, KeyError, TypeError, RecursionError):
            said = None
        if isinstance(said, str) and DIGEST.fullmatch(said):
            return said
        why = "its check did not say which program would work"
    raise ArenaError("ERR_ARM_NOT_READY", f"arm {arm.name}: {why}")


def _why_not(done: RunResult) -> str | None:
    if done.timed_out:
        return f"its check did not end in {ARM_LIMIT_S} seconds"
    if done.exit_code == 0:
        return None
    lines = done.stderr.decode("utf-8", errors="replace").strip().splitlines()
    last = lines[-1] if lines else f"its check ended with {done.exit_code} and said nothing"
    return "".join(one if one.isprintable() else " " for one in last)[:MAX_REASON]


def _place_for(out: Path, tmp_base: Path, what: str = "") -> RunPlace:
    """The folder has a name that follows from `out`, so that the next start finds what a runner
    left that was killed right here."""
    named = f"{what}{out}".encode("utf-8", "surrogateescape")
    return RunPlace(tmp_base, hashlib.sha256(named).hexdigest()[:32])


def check_judge(
    suite: Suite, out: Path, tmp_base: Path, host_env: Mapping[str, str], grace_s: float
) -> list[str]:
    """What the user should know about the judge before the run. Refuses when it cannot judge."""
    place = _place_for(out, tmp_base)
    stop_left_in(place, grace_s)
    folder = place.open()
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
        place.close()
    said = [f"judged code in {name} runs behind {wall}" for name, wall in sorted(walls.items())]
    return [*said, NO_WALL] if NONE in walls.values() else said
