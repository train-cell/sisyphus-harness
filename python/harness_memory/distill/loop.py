"""Write, run, compare, correct: at most three rounds (plan §9.4).

The skill counts only when the student does every example every time with it, and does not do that
without it. The author knows one of the examples. The others show whether the text teaches the work
or only that one answer.

Everything is kept in one folder, step by step, so a run that was stopped goes on where it was: what
the author wrote is not asked for again, and what a student has done is not done again.
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.task import Suite, load_suite
from harness_protocol.canonical import canonical_sha256

from harness_memory.curator import alike
from harness_memory.curator import skill as skills
from harness_memory.curator.shelf import Shelf
from harness_memory.curator.words import Words
from harness_memory.distill import rules
from harness_memory.distill.author import Author, Request, Written
from harness_memory.distill.lesson import Lesson
from harness_memory.distill.purse import Need, Purse
from harness_memory.distill.trial import Student, Tally, Trial, digest_of, run_trial
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json

# H9: at least three examples, and three runs of each. One success is luck.
EXAMPLES: Final = 3
RUNS: Final = 3
ROUNDS: Final = 3
# From here on a skill that is there already says nearly the same.
ALIKE: Final = 0.4


@dataclass(frozen=True, slots=True)
class Limits:
    # The most that one attempt and one text of the author can use. A round is paid from them.
    tokens_per_attempt: int
    tokens_per_text: int
    cost_per_attempt: float | None = None
    cost_per_text: float | None = None
    runs: int = RUNS
    rounds: int = ROUNDS
    seed: int = 1

    def __post_init__(self) -> None:
        if not (RUNS <= self.runs <= 20 and 1 <= self.rounds <= ROUNDS):
            raise MemoryFailure("ERR_DISTILL", f"{RUNS} to 20 runs, and 1 to {ROUNDS} rounds")
        if self.tokens_per_attempt < 1 or self.tokens_per_text < 0:
            raise MemoryFailure("ERR_DISTILL", "a limit of tokens is a number above zero")


@dataclass(frozen=True, slots=True)
class Spent:
    """What all rounds used. None is unknown, and never zero."""

    attempts: int = 0
    tokens: int | None = 0
    cost_usd: float | None = 0.0

    def and_also(self, attempts: int, tokens: int | None, cost_usd: float | None) -> Spent:
        def total[Number: (int, float)](one: Number | None, other: Number | None) -> Number | None:
            return None if one is None or other is None else one + other

        return Spent(
            self.attempts + attempts, total(self.tokens, tokens), total(self.cost_usd, cost_usd)
        )


@dataclass(frozen=True, slots=True)
class Distilled:
    """A proposal. It becomes a skill only through the gate of its ring, like any other change."""

    skill: Path
    name: str
    sha256: str
    rounds: int
    with_skill: tuple[Tally, ...]
    without: tuple[Tally, ...]
    spent: Spent
    # `tested-isolated` for students that are no real models: it says nothing about any model then.
    level: str
    # Skills that say nearly the same. One of them should be changed in place of a new one.
    like: list[str] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class NotReached:
    reason: str
    rounds: int
    spent: Spent


@dataclass(frozen=True, slots=True)
class _Round:
    """What `result.json` of a round keeps."""

    faults: tuple[str, ...]
    trial: Trial | None
    author: Written

    def as_json(self) -> Json:
        return asdict(self)

    @staticmethod
    def of(value: Json) -> _Round:
        trial = value["trial"]
        if trial is not None:
            for name in ("with_skill", "without"):
                trial[name] = tuple(Tally(**tally) for tally in trial[name])
            trial = Trial(**trial)
        return _Round(tuple(value["faults"]), trial, Written(**value["author"]))


def distill(
    folder: Path,
    lesson: Lesson,
    suite_folder: Path,
    student: Student,
    author: Author,
    purse: Purse,
    limits: Limits,
    *,
    private_words: Iterable[str] = (),
    shelf: Shelf | None = None,
    words: Words | None = None,
) -> Distilled | NotReached:
    """Runs until a skill is found, the rounds are used up or the money does not suffice."""
    try:
        suite = load_suite(suite_folder)
    except ArenaError as problem:
        raise MemoryFailure("ERR_DISTILL", f"the examples cannot be used: {problem}") from None
    tasks = _examples(suite, lesson)
    _open(folder, lesson, suite, student, limits)
    start = _known_to_the_student(suite, lesson.task_id)
    spent = Spent()
    without: tuple[Tally, ...] = ()
    faults: tuple[str, ...] = ()
    before = ""
    for number in range(1, limits.rounds + 1):
        place = folder / f"round-{number}"
        place.mkdir(exist_ok=True)
        kept = place / "result.json"
        if kept.is_file():
            done = _Round.of(json.loads(kept.read_text(encoding="utf-8")))
        else:
            arms = 1 if without else 2
            wall = purse.set_aside(
                f"{lesson.sha256[:16]}-{number}", number, _need(limits, arms * len(tasks))
            )
            if wall:
                return NotReached(
                    f"there is not enough for round {number}: {wall}", number - 1, spent
                )
            written = _text_of_round(place, author, Request(lesson, number, before, faults))
            skill = place / "skill"
            wrong = rules.faults_of(skill, lesson, start, private_words)
            trial = None
            if not wrong:
                trial = run_trial(
                    place, suite_folder, tasks, student, skill,
                    repeat=limits.runs, seed=limits.seed + number, with_bare=not without,
                )  # fmt: skip
                if trial.suite_sha256 != suite.digest:
                    raise MemoryFailure("ERR_DISTILL", "the examples were changed meanwhile")
            done = _Round(
                tuple(wrong) if trial is None else _faults(trial, lesson.task_id), trial, written
            )
            _keep(kept, done.as_json())
            used = _spent_in(done)
            purse.settle(f"{lesson.sha256[:16]}-{number}", used.tokens, used.cost_usd)
        used = _spent_in(done)
        spent = spent.and_also(used.attempts, used.tokens, used.cost_usd)
        if done.trial is not None:
            without = without or done.trial.without
            if all(tally.solved == tally.runs for tally in without):
                return NotReached(
                    "the student does every example without the skill, so it would add nothing",
                    number, spent,
                )  # fmt: skip
            if done.trial.is_reached:
                return _proposal(folder, place / "skill", number, done.trial, without, spent,
                                 lesson, student, _like(place / "skill", shelf, words))  # fmt: skip
        faults, before = done.faults, (place / "skill" / skills.FILE).read_text(encoding="utf-8")
    return NotReached(
        f"after {limits.rounds} rounds the student still fails: {'; '.join(faults)[:600]}",
        limits.rounds, spent,
    )  # fmt: skip


def _examples(suite: Suite, lesson: Lesson) -> tuple[str, ...]:
    tasks = tuple(task.spec.id for task in suite.tasks)
    if lesson.task_id not in tasks:
        raise MemoryFailure("ERR_DISTILL", "the example of the lesson is not among the examples")
    if len(tasks) < EXAMPLES:
        raise MemoryFailure(
            "ERR_DISTILL",
            f"{len(tasks)} examples are not enough: one that the author knows and"
            f" {EXAMPLES - 1} that it does not",
        )
    return tasks


def _open(folder: Path, lesson: Lesson, suite: Suite, student: Student, limits: Limits) -> None:
    """A folder belongs to one question. With other inputs its results would answer another one."""
    question = {
        "lesson": lesson.sha256,
        "suite": suite.digest,
        "student": canonical_sha256(student.arm),
        "allow_live": student.allow_live,
        "limits": asdict(limits),
    }
    place = folder / "question.json"
    if place.is_file():
        if json.loads(place.read_text(encoding="utf-8")) != question:
            raise MemoryFailure("ERR_DISTILL", "this folder holds the runs of another question")
        return
    folder.mkdir(parents=True, exist_ok=True)
    if any(folder.iterdir()):
        raise MemoryFailure("ERR_DISTILL", "the folder is not empty")
    _keep(place, question)


def _keep(place: Path, value: Any) -> None:
    beside = place.with_suffix(".new")
    with beside.open("w", encoding="utf-8") as file:
        json.dump(value, file, ensure_ascii=False, indent=1)
        file.flush()
        os.fsync(file.fileno())
    beside.replace(place)


def _need(limits: Limits, cells: int) -> Need:
    attempts = cells * limits.runs
    cost = None
    if limits.cost_per_attempt is not None and limits.cost_per_text is not None:
        cost = attempts * limits.cost_per_attempt + limits.cost_per_text
    return Need(attempts * limits.tokens_per_attempt + limits.tokens_per_text, cost)


def _text_of_round(place: Path, author: Author, request: Request) -> Written:
    """What the author wrote for this round. After a crash it is not asked again."""
    kept = place / "written.json"
    if not kept.is_file():
        _keep(kept, asdict(author.write(request)))
    written = Written(**json.loads(kept.read_text(encoding="utf-8")))
    skill = place / "skill"
    skill.mkdir(exist_ok=True)
    (skill / skills.FILE).write_text(written.text, encoding="utf-8")
    return written


def _known_to_the_student(suite: Suite, task_id: str) -> list[str]:
    """The task itself and the files of its start state, as far as they are text."""
    task = next(task for task in suite.tasks if task.spec.id == task_id)
    texts = [task.spec.prompt]
    for path in sorted((task.folder / "repo").rglob("*")):
        if path.is_file() and not path.is_symlink():
            texts.append(path.read_bytes().decode("utf-8", "replace"))
    return texts


def _faults(trial: Trial, known: str) -> tuple[str, ...]:
    """What the author hears. Of an example that it does not know, only how many runs failed."""
    faults = []
    for tally in trial.with_skill:
        if tally.solved == tally.runs:
            continue
        failed = f"{tally.runs - tally.solved} of {tally.runs} runs failed"
        if tally.task == known:
            faults += [f"at the example that you know {failed}", *trial.faults.get(known, [])]
        else:
            faults.append(f"at an example that you do not know {failed}")
    return tuple(faults)


def _spent_in(done: _Round) -> Spent:
    spent = Spent(0, done.author.tokens, done.author.cost_usd)
    if done.trial is None:
        return spent
    return spent.and_also(done.trial.attempts, done.trial.tokens, done.trial.cost_usd)


def _like(skill: Path, shelf: Shelf | None, words: Words | None) -> list[str]:
    if shelf is None or words is None:
        return []
    new = skills.read(skill.parent, skill.name, skill_id="skill.new", source="new")
    texts = [f"{one.description}\n{one.body}" for one in [new, *shelf.skills]]
    pairs = alike.pairs([alike.marks(read) for read in words.of(texts)], ALIKE)
    return [shelf.skills[pair.other - 1].id for pair in pairs if pair.one == 0]


def _proposal(
    folder: Path, skill: Path, number: int, trial: Trial, without: tuple[Tally, ...],
    spent: Spent, lesson: Lesson, student: Student, like: list[str],
) -> Distilled:  # fmt: skip
    found = skills.read(skill.parent, skill.name, skill_id="skill.new", source="new")
    done = Distilled(
        skill=skill,
        name=found.name,
        sha256=digest_of(skill),
        rounds=number,
        with_skill=trial.with_skill,
        without=without,
        spent=spent,
        level="live" if student.allow_live else "tested-isolated",
        like=like,
    )
    report = asdict(done) | {
        "skill": str(skill.relative_to(folder)),
        "lesson": lesson.sha256,
        "teacher": lesson.model_id,
        "suite": trial.suite_sha256,
    }
    _keep(folder / "proposal.json", report)
    return done
