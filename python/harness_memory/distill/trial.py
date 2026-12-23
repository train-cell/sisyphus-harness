"""The students. Each of them does a task alone in the arena (plan §11.3): a fresh copy of the start
state, the real grader, no word about other runs. One arm gets the skill, and the other one an empty
folder in its place, so the only difference between them is the skill.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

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
    skill; the empty folder of the other arm stands at the same place."""

    arm: Json
    allow_live: bool = False
    prices: Path | None = None

    def __post_init__(self) -> None:
        command = self.arm.get("command")
        if not isinstance(command, list) or not any(PLACE in str(part) for part in command):
            raise MemoryFailure("ERR_STUDENT", f"the command of the student has no {PLACE}")

    def entry(self, name: str, skill: Path) -> Json:
        command = [str(part).replace(PLACE, str(skill)) for part in self.arm["command"]]
        return {**self.arm, "name": name, "command": command}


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
    # The last words and incidents of the failed attempts, by task. For the example that the author
    # knows.
    faults: dict[str, list[str]] = field(default_factory=dict)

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


def run_trial(
    folder: Path, suite: Path, tasks: tuple[str, ...], student: Student, skill: Path, *,
    repeat: int, seed: int, with_bare: bool,
) -> Trial:  # fmt: skip
    """Runs every task of the suite with the skill, and also without it when `with_bare`. Called
    again after a crash it goes on."""
    given = folder / "given"
    places = {WITH: given / "1", WITHOUT: given / "2"}
    if not given.exists():
        beside = folder / "given.new"
        shutil.rmtree(beside, ignore_errors=True)
        shutil.copytree(skill, beside / "1")
        (beside / "2").mkdir()
        beside.rename(given)
    before = digest_of(given)
    if digest_of(places[WITH]) != digest_of(skill) or any(places[WITHOUT].iterdir()):
        raise MemoryFailure(
            "ERR_TRIAL", "the skill that the students got is not the one of this round"
        )
    arms = folder / "arms.json"
    names = [WITH, WITHOUT] if with_bare else [WITH]
    entries = [student.entry(name, places[name]) for name in names]
    arms.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    out = folder / "arena"
    command = [
        *(sys.executable, "-m", "harness_eval.arena", "run", "--suite", str(suite)),
        *("--arms-file", str(arms), "--out", str(out), "--tmp-base", str(folder / "tmp")),
        *("--repeat", str(repeat), "--seed", str(seed), "--purpose", "candidate"),
    ]
    if student.prices is not None:
        command += ["--prices", str(student.prices)]
    if student.allow_live:
        command += [word for name in names for word in ("--allow-live", name)]
    for _ in range(STARTS):
        done = subprocess.run(
            command, capture_output=True, text=True, errors="replace", check=False
        )
        if done.returncode != 1:
            break
    if done.returncode != 0:
        raise MemoryFailure("ERR_TRIAL", f"the arena did not finish: {done.stderr.strip()[-600:]}")
    if digest_of(given) != before:
        # A student that writes into the skill writes for the ones after it.
        raise MemoryFailure("ERR_TRIAL", "a student changed the skill, so these runs prove nothing")
    return _read(out, tasks, repeat, names)


def _read(out: Path, tasks: tuple[str, ...], repeat: int, names: list[str]) -> Trial:
    report = json.loads((out / "report.json").read_text(encoding="utf-8"))
    if report.get("valid") is not True:
        raise MemoryFailure("ERR_TRIAL", "the report of the arena is not valid")
    # An arm is named with its version there.
    listed = json.loads((out / "arena-runs.json").read_text(encoding="utf-8"))
    runs = {str(run["arm"]).split(" ")[0]: run for run in listed}
    if set(runs) != set(names):
        raise MemoryFailure("ERR_TRIAL", "the arena did not run these arms")
    attempts = [attempt for run in runs.values() for attempt in run["attempts"]]
    if any(attempt.get("isolation") == "none" for attempt in attempts):
        # Code that was judged without a wall can have read the right answers.
        raise MemoryFailure("ERR_TRIAL", "the work of the students was judged without a wall")
    tallies = {name: _tallies(run["attempts"], tasks, repeat) for name, run in runs.items()}
    return Trial(
        with_skill=tallies[WITH],
        without=tallies.get(WITHOUT, ()),
        attempts=len(attempts),
        tokens=_sum([_tokens(attempt) for attempt in attempts]),
        cost_usd=_sum([(attempt.get("usage") or {}).get("cost_usd") for attempt in attempts]),
        suite_sha256=str(runs[WITH]["suite_sha256"]),
        faults=_faults(out, runs[WITH]["attempts"]),
    )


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


def _tokens(attempt: Json) -> int | None:
    usage = attempt.get("usage") or {}
    names = ("input_uncached_tokens", "input_cached_tokens", "output_tokens")
    counts = [int(usage[name]) for name in names if usage.get(name) is not None]
    return sum(counts) if len(counts) == len(names) else None


def _sum[Number: (int, float)](values: list[Number | None]) -> Number | None:
    known = [value for value in values if value is not None]
    return sum(known) if len(known) == len(values) else None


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
