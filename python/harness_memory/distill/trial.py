"""The students. Each of them does a task alone in the arena (plan §11.3): a fresh copy of the start
state, the real grader, no word about other runs. One arm gets the skill, and the other one an empty
folder in its place, so the only difference between them is the skill.

What the arena measured is read from its report. Nothing is counted here a second time.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

from harness_eval.arena.adapters import load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.gate import check_gate
from harness_eval.arena.isolate import check_layout, clean_path
from harness_eval.arena.journal import locked
from harness_eval.arena.limits import limits_of
from harness_eval.arena.task import Suite
from harness_eval.usage import sum_counts, total_usage
from harness_protocol.decode import decode
from harness_protocol.run_generated import Usage

from harness_memory.distill.place import Places, keep
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json

# The names say nothing about which of them has the skill.
WITH: Final = "a"
WITHOUT: Final = "b"
PLACE: Final = "{skill}"
# The arena goes on where it was stopped. A machine that fails again and again is not the student.
STARTS: Final = 3
# So much of what a student said last goes to the author.
WORDS: Final = 1500


@dataclass(frozen=True, slots=True)
class Student:
    """An arm of the arena (docs/guides/ARENA.md). `{skill}` in its command is the folder of the
    skill; the other arm gets an empty folder."""

    arm: Json
    allow_live: bool = False
    prices: Path | None = None

    def __post_init__(self) -> None:
        command = self.arm.get("command")
        if not isinstance(command, list) or not any(PLACE in str(part) for part in command):
            raise MemoryFailure("ERR_STUDENT", f"the command of the student has no {PLACE}")

    @property
    def level(self) -> str:
        """`tested-isolated` for a script: it shows how the loop decides and nothing about a model.
        A real model needs the word of the person twice, here and in its permitted route."""
        is_live = self.allow_live and self.arm.get("permitted_route") is not None
        return "live" if is_live else "tested-isolated"

    def entry(self, name: str, skill: str) -> Json:
        command = [str(part).replace(PLACE, skill) for part in self.arm["command"]]
        return {**self.arm, "name": name, "command": command}

    def check(self, folder: Path) -> None:
        """What the arena would refuse later is refused now, before anybody is paid."""
        place = folder / "student.json"
        keep(place, [self.entry(WITH, str(folder))])
        arms = load_arms(place)
        check_gate(
            arms,
            frozenset({WITH} if self.allow_live else ()),
            clean_path(os.environ.get("PATH", "")),
        )


@dataclass(frozen=True, slots=True)
class Tally:
    """What became of the attempts of one arm at one task."""

    task: str
    solved: int
    runs: int


@dataclass(frozen=True, slots=True)
class Trial:
    with_skill: tuple[Tally, ...]
    without: tuple[Tally, ...]
    attempts: int
    # None when an attempt did not say it. It is never zero then.
    tokens: int | None
    cost_usd: float | None
    suite_sha256: str
    # The text that the students had, and the last line of the journal of their runs.
    skill_sha256: str
    journal_sha256: str
    # The last words and incidents of the failed attempts, by task. For the example that the author
    # knows.
    faults: dict[str, list[str]] = field(default_factory=dict)
    # What a student said that cannot work here at all, and "" for every other one.
    cannot_work: str = ""

    @property
    def is_reached(self) -> bool:
        """Every run at every task. Two of three is luck."""
        return all(tally.runs > 0 and tally.solved == tally.runs for tally in self.with_skill)

    @property
    def is_needed(self) -> bool:
        """Whether the student fails anywhere without the skill."""
        return any(tally.solved < tally.runs for tally in self.without)


def digest_of(folder: Path) -> str:
    """The names and contents of all files below a folder."""
    total = hashlib.sha256()
    for path in sorted(folder.rglob("*")):
        kind = b"l" if path.is_symlink() else b"f" if path.is_file() else b"d"
        data = path.read_bytes() if kind == b"f" else b""
        for part in (kind, str(path.relative_to(folder)).encode(), data):
            total.update(len(part).to_bytes(8, "big") + part)
    return total.hexdigest()


def check_places(suite: Suite, folder: Path) -> None:
    """Whether the examples, the results and the attempts can lie apart from each other."""
    check_layout(suite.root, folder.resolve(), Path(Places.of(folder).root))


def run_trial(
    folder: Path, suite: Suite, student: Student, skill: Path, *,
    repeat: int, seed: int, with_bare: bool, tokens: int,
) -> Trial:  # fmt: skip
    """Runs every task of the suite with the skill, and also without it when `with_bare`. No attempt
    with more than `tokens` counts as a success. Called again after a crash it goes on."""
    out, places, before = folder / "arena", Places.of(folder), digest_of(skill)
    try:
        with locked(out):
            places.open(skill)
    except ArenaError as problem:
        # When it is busy its attempts are kept, so nothing is lost and nothing is paid twice.
        is_busy = problem.code == "ERR_RUN_BUSY"
        said = "the students of an earlier start are still at work" if is_busy else problem.message
        raise MemoryFailure("ERR_TRIAL", said) from None
    _is_untouched(places, before)
    given = {WITH: places.with_skill, WITHOUT: places.without}
    names = [WITH, WITHOUT] if with_bare else [WITH]
    keep(folder / "arms.json", [student.entry(name, given[name]) for name in names])
    keep(folder / "limits.json", _limits(suite, tokens))
    command = [
        *(sys.executable, "-m", "harness_eval.arena", "run", "--suite", str(suite.root)),
        *("--arms-file", str(folder / "arms.json"), "--limits", str(folder / "limits.json")),
        *("--out", str(out), "--tmp-base", places.attempts, "--suite-id", "distill"),
        *("--repeat", str(repeat), "--seed", str(seed), "--purpose", "candidate"),
    ]
    if student.prices is not None:
        command += ["--prices", str(student.prices)]
    if student.allow_live:
        command += [word for name in names for word in ("--allow-live", name)]
    for _ in range(STARTS):
        ended, said = in_the_arena(command)
        if ended != 1:
            break
    if ended != 0:
        raise MemoryFailure("ERR_TRIAL", f"the arena did not finish: {said.strip()[-600:]}")
    _is_untouched(places, before)
    found = _read(out, suite, repeat, names, before)
    places.close()
    return found


def _is_untouched(places: Places, skill: str) -> None:
    """A student that writes into the skill writes for the ones after it."""
    if digest_of(Path(places.with_skill)) != skill or any(Path(places.without).iterdir()):
        raise MemoryFailure("ERR_TRIAL", "a student changed the skill, so these runs prove nothing")


def _limits(suite: Suite, tokens: int) -> Mapping[str, Mapping[str, int]]:
    """The limits of the tasks, and for no attempt more tokens than were set aside for it."""
    return {
        task: {**limits, "token_limit": min(limits["token_limit"], tokens)}
        for task, limits in limits_of(suite).items()
    }


def in_the_arena(command: list[str]) -> tuple[int, str]:
    """The arena in a session of its own. When we are stopped, it is asked to end: it stops its
    student and closes its journal. It does the same when we are killed, because then the pipe
    closes that only we hold. A student can be a model that costs money."""
    theirs, ours = os.pipe()
    try:
        arena = subprocess.Popen(
            [*command, "--stop-when-stdin-closes"],
            stdin=theirs, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
            text=True, errors="replace", start_new_session=True,
        )  # fmt: skip
    except BaseException:
        os.close(ours)
        raise
    finally:
        os.close(theirs)
    with arena:
        try:
            _, said = arena.communicate()
        except BaseException:
            arena.terminate()
            arena.communicate()
            raise
        finally:
            os.close(ours)
        return arena.returncode, said


def _read(out: Path, suite: Suite, repeat: int, names: list[str], skill: str) -> Trial:
    report = json.loads((out / "report.json").read_text(encoding="utf-8"))
    if report.get("valid") is not True:
        raise MemoryFailure("ERR_TRIAL", "the report of the arena is not valid")
    # An arm is named with its version there.
    listed = json.loads((out / "arena-runs.json").read_text(encoding="utf-8"))
    runs = {str(run["arm"]).split(" ")[0]: run for run in listed}
    if set(runs) != set(names):
        raise MemoryFailure("ERR_TRIAL", "the arena did not run these arms")
    groups = [report["groups"][name] for name in names]
    if any("none" in group["isolation"] for group in groups):
        # Code that was judged without a wall can have read the right answers.
        raise MemoryFailure("ERR_TRIAL", "the work of the students was judged without a wall")
    tasks = tuple(task.spec.id for task in suite.tasks)
    tallies = {name: _tallies(run["attempts"], tasks, repeat) for name, run in runs.items()}
    used = total_usage(decode(Usage, group["usage_total"]) for group in groups)
    return Trial(
        with_skill=tallies[WITH],
        without=tallies.get(WITHOUT, ()),
        attempts=sum(group["attempts"] for group in groups),
        tokens=sum_counts(
            (used.input_uncached_tokens, used.input_cached_tokens, used.output_tokens)
        ),
        cost_usd=used.cost_usd,
        suite_sha256=str(runs[WITH]["suite_sha256"]),
        skill_sha256=skill,
        journal_sha256=str(report["journal"]["sha256"]),
        faults=_faults(out, runs[WITH]["attempts"]),
        cannot_work=_cannot_work(out, list(runs.values())) if len(runs) > 1 else "",
    )


def _cannot_work(out: Path, runs: list[Json]) -> str:
    """What a student said last that ended with an error in every attempt, with the skill and
    without it, and never gave a word as its answer. No other skill helps there. Of a student that
    failed alone with the skill nobody could say so."""
    attempts = [attempt for run in runs for attempt in run["attempts"]]
    places = [out / "evidence" / str(attempt["attempt"]) for attempt in attempts]
    if any(attempt["outcome"] != "crashed" for attempt in attempts) or any(
        _read_text(place / "stdout").strip() for place in places
    ):
        return ""
    incidents = json.loads(_read_text(places[0] / "incidents.json") or "[]")
    said = [*incidents[:1], *_read_text(places[0] / "stderr").splitlines()]
    return next((line.strip() for line in reversed(said) if line.strip()), "nothing")


def _tallies(attempts: list[Json], tasks: tuple[str, ...], repeat: int) -> tuple[Tally, ...]:
    found = []
    for task in tasks:
        # An attempt that the machine interrupted was made again under a new number.
        last: dict[int, str] = {}
        for attempt in sorted(attempts, key=lambda it: int(it["attempt"])):
            if attempt["task_id"] == task:
                last[attempt["repetition"]] = attempt["outcome"]
        if len(last) != repeat:
            raise MemoryFailure("ERR_TRIAL", f"{task} has {len(last)} of {repeat} runs")
        found.append(Tally(task, sum(outcome == "solved" for outcome in last.values()), repeat))
    return tuple(found)


def _faults(out: Path, attempts: list[Json]) -> dict[str, list[str]]:
    """The last words of each failed attempt, and what the arena says about it."""
    faults: dict[str, list[str]] = {}
    for attempt in attempts:
        if attempt["outcome"] == "solved":
            continue
        evidence = out / "evidence" / str(attempt["attempt"])
        words = _read_text(evidence / "transcript.txt")[-WORDS:]
        incidents = "; ".join(json.loads(_read_text(evidence / "incidents.json") or "[]"))[:WORDS]
        faults.setdefault(attempt["task_id"], []).append(
            f"run {attempt['repetition'] + 1}: {attempt['outcome']}"
            + (f"; {incidents}" if incidents else "")
            + f"; last words: {words.strip() or 'none'}"
        )
    return faults


def _read_text(place: Path) -> str:
    return place.read_text(encoding="utf-8", errors="replace") if place.is_file() else ""
