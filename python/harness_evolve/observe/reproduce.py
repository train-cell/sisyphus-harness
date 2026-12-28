"""Shows a case once more with a made-up example, before anybody thinks about a change (plan §10.1
step 3, H10 "Reproduce"). The arm does each example a few times in the arena, with the real grader,
and an example counts when it goes wrong more often than right. A case that nobody can show again is
only watched: no candidate comes from it.

A file that was missing is looked at in the same way. What shows there is whether the harness says
so, or guesses.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import sys
import tempfile
from collections import Counter
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.adapters import load_arms
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.gate import check_gate
from harness_eval.arena.isolate import clean_path
from harness_eval.arena.journal import JOURNAL, locked
from harness_eval.arena.limits import limits_of
from harness_eval.arena.task import Suite, load_suite
from harness_eval.graders.authoring import write_task
from harness_memory.distill.place import keep
from harness_memory.distill.trial import STARTS, in_the_arena
from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import CHANGE, CHECK_INPUT, GROW, Case
from harness_evolve.observe.diagnose import unread_in
from harness_evolve.observe.examples import About, drafts_for, tasks_for
from harness_evolve.observe.record import Json
from harness_evolve.suites import OPEN_SUITE
from harness_evolve.switches import PROPOSE, is_on

REPEAT: Final = 3
ABOUT: Final = "case.json"
CASE_ID: Final = re.compile(r"case-[0-9a-f]{32}")
# The arena goes on only with the same arm, judge and computer. Otherwise a try begins anew.
OTHER_RUN: Final = ("ERR_RUN_MISMATCH", "ERR_RUN_INVALID")


@dataclass(frozen=True, slots=True)
class Tries:
    """What became of the attempts at one example."""

    task: str
    solved: int
    # Too late counts as wrong too.
    failed: int
    crashed: int

    @property
    def goes_wrong(self) -> bool:
        return self.failed * 2 > self.solved + self.failed + self.crashed


@dataclass(frozen=True, slots=True)
class Reproduction:
    case_id: str
    is_reproduced: bool
    # Why the case is only watched. None when it was shown again.
    why_not: str | None
    tries: tuple[Tries, ...] = ()
    # `tested-isolated` for a script, `live` for a real model.
    level: str = "tested-isolated"
    # The folder with the examples, and what proves the runs.
    suite: Path | None = None
    suite_sha256: str | None = None
    journal_sha256: str | None = None

    @property
    def shown_by(self) -> tuple[str, ...]:
        """The examples that go wrong now. Whoever repairs the weakness has to turn these."""
        return tuple(one.task for one in self.tries if one.goes_wrong)


def reproduce(
    system: KernelClient, app_home: Path, case: Case, arm: Mapping[str, Any], *,
    allow_live: bool = False, prices: Path | None = None, open_suite: Path = OPEN_SUITE,
) -> Reproduction:  # fmt: skip
    """`arm` is one entry of an arms file (docs/guides/ARENA.md). A real model needs the word of the
    person twice: here and in its permitted route. Called again after a stop it goes on."""
    if not is_on(system, PROPOSE):
        raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is tried")
    is_new = case.next_step == GROW and unread_in(case.at) is not None and bool(drafts_for(case))
    if case.next_step not in (CHANGE, CHECK_INPUT) and not is_new:
        raise EvolveFailure("ERR_CASE_NOT_FOR_TRIAL", f"what follows this case: {case.next_step}")
    if CASE_ID.fullmatch(case.case_id) is None:
        raise EvolveFailure("ERR_CASE", "this is no ID of a case")
    folder = app_home / "evals" / "cases" / case.case_id
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    about = About(case.case_id, case.cause, case.language, case.project_type, case.at)
    try:
        with locked(folder):
            # The case can be gone when its change is tried.
            keep(folder / ABOUT, asdict(about))
            suite = _examples(case, folder, open_suite)
    except ArenaError as problem:
        why = f"the examples cannot be read ({open_suite}): {problem.message}"
        raise EvolveFailure(problem.code, why) from None
    if suite is None:
        return Reproduction(case.case_id, False, "there is no example for this kind of project")
    entry = {**arm, "name": "now"}
    is_live = allow_live and arm.get("permitted_route") is not None
    words = ["--allow-live", "now"] if allow_live else []
    words += [] if prices is None else ["--prices", str(prices)]
    given = json.dumps([entry, words], sort_keys=True).encode()
    name = f"try-{hashlib.sha256(given).hexdigest()[:16]}"
    # The last try with this arm. What an older one has shown stays where it is.
    number = max(0, len(list(folder.glob(f"{name}-*"))) - 1)
    while True:
        one = folder / f"{name}-{number}"
        has_begun = (one / "arena" / JOURNAL).exists()
        try:
            with locked(one / "arena"):
                keep(one / "arms.json", [entry])
                keep(one / "limits.json", limits_of(suite))
                check_gate(
                    load_arms(one / "arms.json"),
                    frozenset({"now"} if allow_live else ()),
                    clean_path(os.environ.get("PATH", "")),
                )
                place = _place(one)
        except ArenaError as problem:
            raise EvolveFailure(problem.code, problem.message) from None
        level = "live" if is_live else "tested-isolated"
        done = _run(case, one, suite, place, words, level)
        if isinstance(done, Reproduction):
            return done
        # A try that was begun just now and cannot go on would not do better in another folder.
        if not has_begun or not any(line.startswith(OTHER_RUN) for line in done.splitlines()):
            raise EvolveFailure("ERR_ARENA", f"the arena did not finish: {done.strip()[-600:]}")
        number += 1


def about_in(app_home: Path, case_id: str) -> About:
    """What was kept of a case when it was shown again."""
    if CASE_ID.fullmatch(case_id) is None:
        raise EvolveFailure("ERR_CASE", "nobody has shown this case again")
    place = app_home / "evals" / "cases" / case_id / ABOUT
    try:
        return About(**json.loads(place.read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError):
        raise EvolveFailure("ERR_CASE", "nobody has shown this case again") from None


def _examples(case: Case, folder: Path, open_suite: Path) -> Suite | None:
    """The examples stand in the home of the program, and never in a checkout. They are made again
    each time: an arm of an earlier try could have changed what it is judged by."""
    root, beside = folder / "suite", folder / "suite.new"
    remove_tree(beside)
    tasks = beside / "tasks"
    tasks.mkdir(mode=0o700, parents=True)
    drafts = drafts_for(case)
    for draft in drafts:
        write_task(tasks / draft["id"], draft)
    found = [] if drafts else tasks_for(case, open_suite)
    for task in found:
        shutil.copytree(task.folder, tasks / task.spec.id)
    if not (drafts or found):
        remove_tree(beside)
        return None
    if not _is_same(root, load_suite(beside).digest):
        # There whole or not at all, also after a kill.
        remove_tree(root)
        beside.rename(root)
    remove_tree(beside)
    return load_suite(root)


def _is_same(root: Path, digest: str) -> bool:
    try:
        return load_suite(root).digest == digest
    except ArenaError:
        # intentionally ignored: what cannot be read is replaced
        return False


def _place(folder: Path) -> Path:
    """Where the attempts work: far from the examples and the results, below a name that nobody can
    guess. After a stop it is the same one, because the arena goes on only with the same command."""
    kept = folder / "place.json"
    if not kept.is_file():
        root = Path(tempfile.gettempdir()).resolve() / f"harness-{secrets.token_hex(16)}"
        keep(kept, str(root))
    place = Path(json.loads(kept.read_text(encoding="utf-8")))
    place.mkdir(mode=0o700, exist_ok=True)
    return place


def _run(
    case: Case, folder: Path, suite: Suite, place: Path, words: list[str], level: str
) -> Reproduction | str:
    """What the examples show, or what the arena said when it did not finish."""
    out = folder / "arena"
    command = [
        *(sys.executable, "-m", "harness_eval.arena", "run", "--suite", str(suite.root)),
        *("--arms-file", str(folder / "arms.json"), "--limits", str(folder / "limits.json")),
        *("--out", str(out), "--tmp-base", str(place), "--suite-id", "case"),
        # The same example in the same order, whenever it is tried.
        *("--repeat", str(REPEAT), "--seed", str(int(case.case_id[-7:], 16))),
        *("--purpose", "candidate", *words),
    ]
    for _ in range(STARTS):
        ended, said = in_the_arena(command)
        if ended != 1:
            break
    if ended != 0:
        return said
    report = _read(out / "report.json")
    [run] = _read(out / "arena-runs.json")
    if report.get("valid") is not True:
        raise EvolveFailure("ERR_ARENA", "the report of the arena is not valid")
    if any("none" in group["isolation"] for group in report["groups"].values()):
        # Code that was judged without a wall can have read the right answers.
        raise EvolveFailure("ERR_ARENA", "the work was judged without a wall")
    tries = tuple(_tries(run["attempts"], task.spec.id) for task in suite.tasks)
    remove_tree(place)
    why_not = None
    if not any(one.goes_wrong for one in tries):
        # A program that breaks says nothing about how it would have done the task.
        is_broken = any(one.crashed for one in tries)
        why_not = "the program crashed" if is_broken else "the examples go right now"
    return Reproduction(
        case_id=case.case_id,
        is_reproduced=why_not is None,
        why_not=why_not,
        tries=tries,
        level=level,
        suite=suite.root,
        suite_sha256=suite.digest,
        journal_sha256=str(report["journal"]["sha256"]),
    )


def _tries(attempts: list[Json], task: str) -> Tries:
    # An attempt that the machine interrupted was made again under a new number.
    last: dict[int, str] = {}
    for attempt in sorted(attempts, key=lambda one: int(one["attempt"])):
        if attempt["task_id"] == task:
            last[attempt["repetition"]] = attempt["outcome"]
    if len(last) != REPEAT:
        raise EvolveFailure("ERR_ARENA", f"{task} has {len(last)} of {REPEAT} attempts")
    ends = Counter(last.values())
    return Tries(task, ends["solved"], ends["failed"] + ends["timeout"], ends["crashed"])


def _read(place: Path) -> Any:
    return json.loads(place.read_text(encoding="utf-8"))
