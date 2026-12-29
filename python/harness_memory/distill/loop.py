"""Write, run, compare, correct: at most three rounds (plan §9.4).

The skill counts only when the student does every example every time with it, and does not do that
without it. The author knows one of the examples. The others show whether the text teaches the work
or only that one answer.

Everything is kept in one folder, step by step, so a run that was stopped goes on where it was: what
the author wrote is not asked for again, and what a student has done is not done again. Only one
process at a time works in a folder, so the same question gives one proposal and is paid once.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import LOCK, locked
from harness_eval.arena.task import Suite, load_suite
from harness_protocol.canonical import canonical_sha256

from harness_memory.curator import alike
from harness_memory.curator import skill as skills
from harness_memory.curator.shelf import Shelf
from harness_memory.curator.words import Words
from harness_memory.distill import rules
from harness_memory.distill.author import NOT_STARTED, Author, Request, Written
from harness_memory.distill.clean import private_in
from harness_memory.distill.lesson import Lesson
from harness_memory.distill.place import keep
from harness_memory.distill.purse import Need, Purse
from harness_memory.distill.trial import (
    Student,
    Tally,
    Trial,
    check_places,
    digest_of,
    run_trial,
)
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json

# H9: at least three examples, and three runs of each. One success is luck.
EXAMPLES: Final = 3
RUNS: Final = 3
ROUNDS: Final = 3
# From here on a skill that is there already says nearly the same.
ALIKE: Final = 0.4
QUESTION: Final = "question.json"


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
    # Where the text comes from: the run, its lesson, and what came into that run from outside of
    # this computer. Whoever judges the proposal sees that nobody vouches for those words.
    origin: Json = field(default_factory=dict)
    # Skills that say nearly the same. One of them should be changed in place of a new one. None
    # when nobody looked.
    like: list[str] | None = None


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
        _check_examples(suite, lesson)
        _check_folder(folder)
        with locked(folder):
            name = _open(folder, lesson, suite, student, limits)
            student.check(folder)
            work = _Work(
                folder, name, lesson, suite, student, author, purse, limits, tuple(private_words)
            )
            return work.run(lambda skill: _like(skill, shelf, words))
    except ArenaError as problem:
        said = "another process works in this folder" if problem.code == "ERR_RUN_BUSY" else (
            f"the examples or the student cannot be used: {problem.message}"
        )  # fmt: skip
        raise MemoryFailure("ERR_DISTILL", said) from None


@dataclass(frozen=True, slots=True)
class _Work:
    folder: Path
    # Names the question, and with it what is set aside for it.
    name: str
    lesson: Lesson
    suite: Suite
    student: Student
    author: Author
    purse: Purse
    limits: Limits
    private: tuple[str, ...]

    def run(self, like: Callable[[Path], list[str] | None]) -> Distilled | NotReached:
        spent = Spent()
        without: tuple[Tally, ...] = ()
        faults: tuple[str, ...] = ()
        before = ""
        for number in range(1, self.limits.rounds + 1):
            place = self.folder / f"round-{number}"
            place.mkdir(exist_ok=True)
            check_places(self.suite, place)
            done = self._round(place, number, Request(self.lesson, number, before, faults), without)
            if isinstance(done, str):
                return NotReached(f"there is not enough for round {number}: {done}",
                                  number - 1, spent)  # fmt: skip
            used = _spent_in(done)
            spent = spent.and_also(used.attempts, used.tokens, used.cost_usd)
            if done.trial is not None:
                if done.trial.cannot_work:
                    return NotReached(
                        "the student cannot work here: every attempt ended with an error, also"
                        f" without the skill. It said: {done.trial.cannot_work[:300]}."
                        " When that is put right, take a new folder for --out: this one keeps"
                        " the answer",
                        number, spent,
                    )  # fmt: skip
                without = without or done.trial.without
                if all(tally.solved == tally.runs for tally in without):
                    return NotReached(
                        "the student does every example without the skill, so it would add nothing",
                        number, spent,
                    )  # fmt: skip
                if done.trial.is_reached:
                    skill = place / "skill"
                    return self._proposal(skill, number, done.trial, without, spent, like(skill))
            before = (place / "skill" / skills.FILE).read_text(encoding="utf-8")
            faults = done.faults
        return NotReached(
            f"after {self.limits.rounds} rounds the student still fails:"
            f" {'; '.join(faults)[:600]}",
            self.limits.rounds, spent,
        )  # fmt: skip

    def _round(
        self, place: Path, number: int, request: Request, without: tuple[Tally, ...]
    ) -> _Round | str:
        """What came of a round, or why there is not enough for it."""
        kept, settled = place / "result.json", place / "settled.json"
        name = f"{self.name}-{number}"
        if kept.is_file() and settled.is_file():
            return _Round.of(json.loads(kept.read_text(encoding="utf-8")))
        # After a crash this is asked again with the same name, and nothing is set aside twice.
        wall = self.purse.set_aside(
            name, self._need((1 if without else 2) * len(self.suite.tasks), texts=1)
        )
        if wall:
            return wall
        if not kept.is_file():
            written = self._text(place, name, request)
            if isinstance(written, str):
                return written
            keep(kept, asdict(self._tried(place, number, written, not without)))
        done = _Round.of(json.loads(kept.read_text(encoding="utf-8")))
        used = _spent_in(done)
        self.purse.settle(name, used.tokens, used.cost_usd)
        keep(settled, asdict(used))
        return done

    def _need(self, cells: int, *, texts: int) -> Need:
        limits, attempts, cost = self.limits, cells * self.limits.runs, None
        if limits.cost_per_attempt is not None and limits.cost_per_text is not None:
            cost = attempts * limits.cost_per_attempt + texts * limits.cost_per_text
        return Need(attempts * limits.tokens_per_attempt + texts * limits.tokens_per_text, cost)

    def _text(self, place: Path, name: str, request: Request) -> Written | str:
        """What the author wrote for this round, or why there is not enough to ask. What is there
        is not asked for again. A request that was stopped may have been paid, so one more text is
        set aside, and what the author used is unknown then."""
        kept, asked = place / "written.json", place / "asked.json"
        if not kept.is_file():
            times = json.loads(asked.read_text(encoding="utf-8")) if asked.is_file() else 0
            if times:
                again = f"{name}-text-{times}"
                wall = self.purse.set_aside(again, self._need(0, texts=1))
                if wall:
                    return wall
                self.purse.settle(again, None, None)
            keep(asked, times + 1)
            try:
                written = self.author.write(request)
            except MemoryFailure as problem:
                if problem.code == NOT_STARTED:
                    keep(asked, times)
                raise
            keep(kept, asdict(written if times == 0 else Written(written.text)))
        written = Written(**json.loads(kept.read_text(encoding="utf-8")))
        skill = place / "skill"
        skill.mkdir(exist_ok=True)
        (skill / skills.FILE).write_text(written.text, encoding="utf-8")
        return written

    def _tried(self, place: Path, number: int, written: Written, with_bare: bool) -> _Round:
        skill, known = place / "skill", self.lesson.task_id
        start = _known_to_the_student(self.suite, known)
        wrong = rules.faults_of(skill, self.lesson, start, self.private)
        if wrong:
            return _Round(tuple(wrong), None, written)
        changed = MemoryFailure("ERR_DISTILL", "the examples were changed meanwhile")
        try:
            trial = run_trial(
                place, self.suite, self.student, skill, repeat=self.limits.runs,
                seed=self.limits.seed + number, with_bare=with_bare,
                tokens=self.limits.tokens_per_attempt,
            )  # fmt: skip
        except MemoryFailure:
            # The arena sees it first while it works, and speaks of its folder and not of them.
            if load_suite(self.suite.root).digest != self.suite.digest:
                raise changed from None
            raise
        if trial.suite_sha256 != self.suite.digest:
            raise changed
        return _Round(_faults(trial, known, self.private), trial, written)

    def _proposal(
        self, skill: Path, number: int, trial: Trial, without: tuple[Tally, ...],
        spent: Spent, like: list[str] | None,
    ) -> Distilled:  # fmt: skip
        if digest_of(skill) != trial.skill_sha256:
            raise MemoryFailure(
                "ERR_DISTILL", "the skill was changed after its runs, so they prove nothing of it"
            )
        # The person can have named another private word since the round was made.
        private = private_in((skill / skills.FILE).read_text(encoding="utf-8"), self.private)
        if private:
            raise MemoryFailure("ERR_DISTILL", f"the skill has {', '.join(private)} in it")
        lesson, arm = self.lesson, self.student.arm
        done = Distilled(
            skill=skill,
            name=skills.read(skill.parent, skill.name, skill_id="skill.new", source="new").name,
            sha256=trial.skill_sha256,
            rounds=number,
            with_skill=trial.with_skill,
            without=without,
            spent=spent,
            level=self.student.level,
            origin={
                "kind": "harness",
                "run_id": lesson.run_id,
                "lesson_sha256": lesson.sha256,
                "from_outside": list(lesson.from_outside),
            },
            like=like,
        )
        report = asdict(done) | {
            "question": self.name,
            "skill": str(skill.relative_to(self.folder)),
            "teacher": lesson.model_id,
            "student": {name: arm.get(name) for name in ("adapter", "version", "model_id")}
            | {"sha256": canonical_sha256(arm)},
            "suite_sha256": trial.suite_sha256,
            "journal_sha256": trial.journal_sha256,
        }
        keep(self.folder / "proposal.json", report)
        return done


def _check_examples(suite: Suite, lesson: Lesson) -> None:
    ids = [task.spec.id for task in suite.tasks]
    if lesson.task_id not in ids:
        raise MemoryFailure("ERR_DISTILL", "the example of the lesson is not among the examples")
    # The same task under another name is no other example: the author knows it too.
    different = {(task.spec.prompt, digest_of(task.repo_dir)) for task in suite.tasks}
    if len(different) < len(ids):
        raise MemoryFailure("ERR_DISTILL", "two of the examples are the same task")
    if len(ids) < EXAMPLES:
        raise MemoryFailure(
            "ERR_DISTILL",
            f"{len(ids)} examples are not enough: one that the author knows and"
            f" {EXAMPLES - 1} that it does not",
        )


def _check_folder(folder: Path) -> None:
    """Nothing is written into a folder of somebody else. A kill can leave the beginning of the
    question in ours."""
    if folder.is_dir() and not (folder / QUESTION).is_file():
        if {path.name for path in folder.iterdir()} - {LOCK, "question.new"}:
            raise MemoryFailure("ERR_DISTILL", "the folder is not empty")


def _open(folder: Path, lesson: Lesson, suite: Suite, student: Student, limits: Limits) -> str:
    """A folder belongs to one question, and gets its name. With other inputs its results would
    answer another one."""
    question = {
        "lesson": lesson.sha256,
        "suite": suite.digest,
        "student": canonical_sha256(student.arm),
        "allow_live": student.allow_live,
        "limits": asdict(limits),
    }
    place = folder / QUESTION
    if not place.is_file():
        folder.chmod(0o700)
        keep(place, question)
    elif json.loads(place.read_text(encoding="utf-8")) != question:
        raise MemoryFailure("ERR_DISTILL", "this folder holds the runs of another question")
    return canonical_sha256(question)[:32]


def _known_to_the_student(suite: Suite, task_id: str) -> list[str]:
    """The task itself and the files of its start state, as far as they are text."""
    task = next(task for task in suite.tasks if task.spec.id == task_id)
    texts = [task.spec.prompt]
    for path in sorted((task.folder / "repo").rglob("*")):
        if path.is_file() and not path.is_symlink():
            texts.append(path.read_bytes().decode("utf-8", "replace"))
    return texts


def _faults(trial: Trial, known: str, private: Sequence[str]) -> tuple[str, ...]:
    """What the author hears. Of an example that it does not know, only how many runs failed. The
    author can be a program far away, so what a student said is held to the rules of a lesson."""
    faults = []
    for tally in trial.with_skill:
        if tally.solved == tally.runs:
            continue
        failed = f"{tally.runs - tally.solved} of {tally.runs} runs failed"
        if tally.task == known:
            faults.append(f"at the example that you know {failed}")
            for said in trial.faults.get(known, []):
                found = private_in(said, private)
                faults.append(f"(left out: it has {', '.join(found)} in it)" if found else said)
        else:
            faults.append(f"at an example that you do not know {failed}")
    return tuple(faults)


def _spent_in(done: _Round) -> Spent:
    spent = Spent(0, done.author.tokens, done.author.cost_usd)
    if done.trial is None:
        return spent
    return spent.and_also(done.trial.attempts, done.trial.tokens, done.trial.cost_usd)


def _like(skill: Path, shelf: Shelf | None, words: Words | None) -> list[str] | None:
    if shelf is None or words is None:
        return None
    new = skills.read(skill.parent, skill.name, skill_id="skill.new", source="new")
    texts = [f"{one.description}\n{one.body}" for one in [new, *shelf.skills]]
    pairs = alike.pairs([alike.marks(read) for read in words.of(texts)], ALIKE)
    return [shelf.skills[pair.other - 1].id for pair in pairs if pair.one == 0]
