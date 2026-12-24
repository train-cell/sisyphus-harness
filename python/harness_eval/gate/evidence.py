"""Reads the runs of a trial from their journals and compares them with what was declared and with
what the kernel has written down (plan §11.3, H11 points 1, 2 and 4).

No number of a report is believed: the statistics start again from every single attempt. A run that
does not fit is a fault with its place. Such a trial proves nothing, whatever its numbers say.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any, Final, Protocol

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.finished import NOT_FINISHED, Finished, read_finished
from harness_eval.arena.guard import code_digest
from harness_eval.arena.record import Attempt
from harness_eval.gate.facts import Facts, KnownRun, Registration
from harness_eval.gate.trial import BASELINE, FILE, Trial, folder_of, read
from harness_eval.stats import AttemptRow, Suite

# A run is not at its end yet. That speaks neither for the candidate nor against it.
WAITS: Final = "DEFER_RUNS_MISSING"
NOT_DECLARED: Final = "REJECT_NOT_DECLARED"
CHANGED: Final = "REJECT_EVIDENCE_CHANGED"
KEPT_BACK: Final = "REJECT_RUN_KEPT_BACK"
TOO_LATE: Final = "REJECT_REGISTERED_LATE"
SCORER: Final = "REJECT_SCORER_CHANGED"
NO_WALL: Final = "REJECT_NO_WALL"
OPEN: Final = "none"


@dataclass(frozen=True, slots=True)
class Fault:
    """Something that keeps the runs of a stage from proving anything. Without a stage it is about
    all of them."""

    stage: str
    code: str
    text: str


class Register(Protocol):
    """What the kernel has written down about the runs of a trial."""

    @property
    def registration(self) -> Registration | None: ...

    @property
    def runs(self) -> tuple[KnownRun, ...]: ...


@dataclass(frozen=True)
class Runs:
    """What the journals of a trial say, compared with the declaration and with the kernel."""

    trial: Trial
    # The attempts of each stage, and those of the runs from before for each measured stage.
    rows: Mapping[str, tuple[AttemptRow, ...]] = field(default_factory=dict)
    usual: Mapping[str, tuple[AttemptRow, ...]] = field(default_factory=dict)
    faults: tuple[Fault, ...] = ()
    # The digests of all journals, in the order of the declaration.
    journals: tuple[str, ...] = ()


@dataclass(frozen=True)
class Evidence(Runs):
    """Everything that a decision is made from. The same evidence gives the same decision."""

    facts: Facts = field(kw_only=True)


def gather(facts: Facts, folder: Path) -> Evidence:
    found = read_runs(facts, folder)
    given = {one.name: getattr(found, one.name) for one in fields(Runs)}
    return Evidence(**given, facts=facts)


def read_runs(register: Register, folder: Path) -> Runs:
    """`folder` has the declaration and one folder for each run."""
    trial = read(folder / FILE)
    reader = _Reader(register, trial, folder)
    usual = {name: tuple(reader.stage(name, usual=True)) for name in sorted(trial.usual)}
    rows = {name: tuple(reader.stage(name, usual=False)) for name in sorted(trial.stages)}
    reader.compare_with_register()
    return Runs(trial, rows, usual, tuple(reader.faults), tuple(reader.journals))


class _Reader:
    def __init__(self, register: Register, trial: Trial, folder: Path) -> None:
        self.register = register
        self.trial = trial
        self.folder = folder
        self.faults: list[Fault] = []
        self.journals: list[str] = []
        self._seen: dict[str, tuple[str, str]] = {}
        if trial.judge_sha256 != code_digest():
            text = "the programs that judge have changed since the trial was declared"
            self.faults.append(Fault("", SCORER, text))

    def stage(self, name: str, *, usual: bool) -> Iterator[AttemptRow]:
        for index, suite in enumerate(self.trial.stages[name].suites):
            place = folder_of(name, index, usual=usual)
            try:
                run = read_finished(self.folder / place, [task.task for task in suite.tasks])
            except (ArenaError, OSError) as error:
                code = error.code if isinstance(error, ArenaError) else type(error).__name__
                is_open = code == NOT_FINISHED
                text = f"{place}: {'the run has not come to its end' if is_open else code}"
                self.faults.append(Fault(name, WAITS if is_open else CHANGED, text))
                continue
            self.journals.append(run.journal_sha256)
            self._check(place, name, index, run, usual=usual)
            yield from rows_of(run, suite)

    def _check(self, place: str, name: str, index: int, run: Finished, *, usual: bool) -> None:
        trial, stage = self.trial, self.trial.stages[name]
        same = run.same
        settings, labels = same["settings"], same["labels"]
        arms = {BASELINE: trial.arms[BASELINE]} if usual else trial.arms
        wanted: list[tuple[str, object, object]] = [
            ("the tasks", same["suite_sha256"], stage.suites[index].sha256),
            ("the judge", same["judge_sha256"], trial.judge_sha256),
            ("the Python", same["python_sha256"], trial.python_sha256),
            ("the arms", same["arms"], arms),
            ("the label", labels["experiment_id"], None if usual else trial.experiment_id),
            ("the purpose", labels["purpose"], "baseline" if usual else trial.purpose),
        ]
        if usual:
            named = run.journal_sha256 in trial.usual[name]
            wanted.append(("the run that shows what is usual", named, True))
        else:
            wanted += [
                ("the limits", same["limits"], stage.limits[index]),
                ("the repetitions", settings["repeat"], stage.repetitions),
                ("the order", settings["seed"], stage.seed),
            ]
        for what, is_there, declared in wanted:
            if is_there != declared:
                text = f"{place}: {what} is not what was declared"
                self.faults.append(Fault(name, NOT_DECLARED, text))
        self._check_time(place, name, run, usual=usual)
        if any(item.record.isolation == OPEN for item in run.attempts):
            text = f"{place}: code was judged without a wall, so it could read the answers"
            self.faults.append(Fault(name, NO_WALL, text))
        if not usual:
            for run_id in run.run["arena_run_ids"].values():
                self._seen[run_id] = (name, run.journal_sha256)

    def _check_time(self, place: str, name: str, run: Finished, *, usual: bool) -> None:
        registration = self.register.registration
        if registration is None:
            return
        registered = registration.registered_utc
        if not usual and run.run["started_utc"] < registered:
            text = f"{place}: the run began before the trial was registered"
            self.faults.append(Fault(name, TOO_LATE, text))

    def compare_with_register(self) -> None:
        """The kernel knows every run that has begun for this trial. One that nobody shows was kept
        back, and one that it does not know was made somewhere else."""
        known = {run.arena_run_id: run for run in self.register.runs}
        for run_id in sorted(known.keys() - self._seen.keys()):
            waits = known[run_id].finished_utc is None
            text = f"the run {run_id} has begun for this trial, and nobody shows it"
            if not waits or not any(fault.code == WAITS for fault in self.faults):
                self.faults.append(Fault("", KEPT_BACK, text))
        for run_id in sorted(self._seen.keys() - known.keys()):
            text = f"the kernel does not know the run {run_id}"
            self.faults.append(Fault("", KEPT_BACK, text))
        for run_id in sorted(self._seen.keys() & known.keys()):
            stage, digest = self._seen[run_id]
            if known[run_id].journal_sha256 is None:
                text = f"the end of the run {run_id} was not written down yet"
                self.faults.append(Fault(stage, WAITS, text))
            elif known[run_id].journal_sha256 != digest:
                text = f"the journal of the run {run_id} is not the one that was written down"
                self.faults.append(Fault(stage, CHANGED, text))


def rows_of(run: Finished, suite: Suite) -> Iterator[AttemptRow]:
    """The attempts of a run as the statistics read them."""
    facts = {task.task: task for task in suite.tasks}
    for item in run.attempts:
        task = facts[item.record.task_id]
        yield AttemptRow(
            task=task.task,
            family=task.family,
            protected=task.protected,
            repetition=item.record.repetition,
            run=run.journal_sha256,
            attempt=item.record.attempt,
            arm=item.arm,
            outcome=item.record.outcome,
            incident=item.interrupted or item.ungraded,
            cost_usd=item.record.usage.cost_usd,
            tokens=tokens_of(item),
            time_ms=item.record.wall_ms,
            suite_sha256=str(run.same["suite_sha256"]),
            isolation=item.record.isolation,
        )


def tokens_of(item: Attempt) -> int | None:
    """Fresh input, cached input and output together. One unknown part leaves the sum unknown."""
    usage: Any = item.record.usage
    parts = (usage.input_uncached_tokens, usage.input_cached_tokens, usage.output_tokens)
    return None if None in parts else sum(parts)
