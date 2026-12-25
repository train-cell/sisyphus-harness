"""Reads the runs of a trial from their journals and compares them with what was declared, with the
tasks as they lie there and with what the kernel has written down (plan §11.3, H11 points 1, 2, 4).

No number of a report is believed: the statistics start again from every single attempt. A run that
does not fit is a fault with its place. Such a trial proves nothing, whatever its numbers say.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field, fields
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Final, Protocol

from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.canonical import canonical_sha256
from harness_protocol.decode import encode_named

from harness_eval.arena.errors import ArenaError, of_the_machine
from harness_eval.arena.finished import NOT_FINISHED, Finished, read_finished, run_so_far
from harness_eval.arena.guard import code_digest
from harness_eval.arena.limits import with_limits
from harness_eval.arena.record import Attempt
from harness_eval.arena.task import Suite as Loaded
from harness_eval.arena.task import load_suite
from harness_eval.gate.again import second_look
from harness_eval.gate.facts import Facts, KnownRun, Look, Registration
from harness_eval.gate.tasks import OPEN_SUITES, one_as_two, places_of
from harness_eval.gate.trial import (
    BASELINE,
    FILE,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    SEALED,
    Stage,
    Trial,
    arms_of,
    folder_of,
    read,
)
from harness_eval.stats import AttemptRow, Suite, from_suites

# A run is not at its end yet. That speaks neither for the candidate nor against it.
WAITS: Final = "DEFER_RUNS_MISSING"
# Somebody works in the folder of the run, or this computer gave up. The same run can be read later.
NOT_NOW: Final = "DEFER_NOT_READABLE_NOW"
BUSY: Final = "ERR_RUN_BUSY"
NOT_DECLARED: Final = "REJECT_NOT_DECLARED"
CHANGED: Final = "REJECT_EVIDENCE_CHANGED"
KEPT_BACK: Final = "REJECT_RUN_KEPT_BACK"
TOO_LATE: Final = "REJECT_REGISTERED_LATE"
SCORER: Final = "REJECT_SCORER_CHANGED"
NO_WALL: Final = "REJECT_NO_WALL"
NOT_COUNTED: Final = "REJECT_LOOK_NOT_COUNTED"
OPEN: Final = "none"
# The times of a journal are those of its runner. Beside the clock of the kernel they may be off by
# so much and mean the same moment.
BESIDE: Final = timedelta(seconds=5)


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

    @property
    def looks(self) -> tuple[Look, ...]: ...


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


def gather(facts: Facts, folder: Path, open_suites: tuple[Path, ...] = OPEN_SUITES) -> Evidence:
    """`folder` lies in the home of the kernel, beside the batches. The open suites are those of
    this installation."""
    trial = read(folder / FILE)
    found = read_runs(facts, trial, folder, places_of(folder, trial, open_suites))
    given = {one.name: getattr(found, one.name) for one in fields(Runs)}
    return Evidence(**given, facts=facts)


def read_runs(
    register: Register, trial: Trial, folder: Path, places: Mapping[str, tuple[Path, ...]]
) -> Runs:
    """`folder` has the declaration and one folder for each run. In `places` lie the tasks of each
    stage."""
    reader = _Reader(register, trial, folder)
    for name, lie in places.items():
        if name in trial.stages:
            reader.compare_with_tasks(name, lie)
    usual = {
        name: tuple(reader.stage(name, trial.stages[name], usual=True))
        for name in sorted(trial.usual)
    }
    rows = {
        name: tuple(reader.stage(name, stage, usual=False))
        for name, stage in sorted(trial.stages.items())
        if name != PROTECTED
    }
    # Which tasks have a second look is known when the first one is whole.
    if PROTECTED in trial.stages and not any(one.stage == REGRESSION for one in reader.faults):
        again = second_look(trial, rows[REGRESSION])
        rows[PROTECTED] = tuple(reader.stage(PROTECTED, again, usual=False))
    reader.compare_with_register()
    return Runs(trial, rows, usual, tuple(reader.faults), tuple(reader.journals))


@dataclass(frozen=True, slots=True)
class _Shown:
    """One arm of a run, as its journal shows it."""

    stage: str
    journal_sha256: str
    results: int
    results_sha256: str


def results_of(attempts: Iterable[Attempt], arm: str) -> tuple[int, str]:
    """How many attempts there are of one arm, and the digest of all of them in their order. The
    ledger makes the same two out of what it was told."""
    found = [encode_named(ArenaAttempt.__name__, one.record) for one in attempts if one.arm == arm]
    return len(found), canonical_sha256(found)


class _Reader:
    def __init__(self, register: Register, trial: Trial, folder: Path) -> None:
        self.register = register
        self.trial = trial
        self.folder = folder
        self.faults: list[Fault] = []
        self.journals: list[str] = []
        self._seen: dict[str, _Shown] = {}
        self._tasks: dict[str, tuple[Loaded, ...]] = {}
        if trial.judge_sha256 != code_digest():
            text = "the programs that judge have changed since the trial was declared"
            self.faults.append(Fault("", SCORER, text))

    def compare_with_tasks(self, name: str, places: tuple[Path, ...]) -> None:
        """Whoever declares a trial could leave out that a task is protected, or call one family
        many. So every task has to be as it lies there, and none may use more than it allows."""
        stage = self.trial.stages[name]
        try:
            found = tuple(load_suite(place) for place in places)
            if from_suites(found) == stage.suites:
                for suite, limits in zip(found, stage.limits, strict=True):
                    with_limits(suite, limits)
                known = [suite for suites in self._tasks.values() for suite in suites]
                self._tasks[name] = found
                # An open task can be an example of the weakness too, but no unseen one can be both.
                before = known if name in (PRIVATE, SEALED) else ()
                if (twice := one_as_two(found, before)) is None:
                    return
                why = f"{' and '.join(twice)} are one task that is said to be of two families"
            else:
                why = "other tasks lie there than those that were declared"
            code = NOT_DECLARED
        except (ArenaError, OSError, MemoryError) as error:
            code, why = NOT_NOW if _is_for_now(error) else NOT_DECLARED, _named(error)
        self.faults.append(Fault(name, code, f"the tasks of the stage {name}: {why}"))

    def stage(self, name: str, stage: Stage, *, usual: bool) -> Iterator[AttemptRow]:
        for index, suite in enumerate(stage.suites):
            place = folder_of(name, index, usual=usual)
            try:
                run = read_finished(self.folder / place, [task.task for task in suite.tasks])
            except (ArenaError, OSError, MemoryError) as error:
                fault = _unread(name, place, error)
                is_cut = self._cut_off(name, place) if fault.code == WAITS else None
                self.faults.append(is_cut or fault)
                continue
            self.journals.append(run.journal_sha256)
            self._check(place, name, stage, index, run, usual=usual)
            yield from rows_of(run, suite)

    def _cut_off(self, name: str, place: str) -> Fault | None:
        """A run that goes on later shows every attempt that the kernel was told of. It can have one
        more, because the last one is told before the next begins, and one that has no verdict yet
        is told later. So only as many or fewer say something."""
        known = {run.arena_run_id: run for run in self.register.runs}
        try:
            header, attempts, _ = run_so_far(self.folder / place)
            of_arms = dict(header["run"]["arena_run_ids"])
        except (ArenaError, OSError, MemoryError, LookupError, TypeError, ValueError):
            return None
        for arm, run_id in of_arms.items():
            if (told := known.get(run_id)) is None:
                continue
            shown = results_of((one for one in attempts if not one.ungraded), arm)
            if told.results >= shown[0] and shown != (told.results, told.results_sha256):
                return Fault(name, CHANGED, _other_results(run_id, shown[0], told.results))
        return None

    def _check(
        self, place: str, name: str, stage: Stage, index: int, run: Finished, *, usual: bool
    ) -> None:
        trial, same = self.trial, run.same
        settings, labels = same["settings"], same["labels"]
        arms = {arm: trial.arms[arm] for arm in ((BASELINE,) if usual else arms_of(name))}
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
        if any(item.record.isolation == OPEN for item in run.attempts):
            text = f"{place}: code was judged without a wall, so it could read the answers"
            self.faults.append(Fault(name, NO_WALL, text))
        if not usual:
            self._check_time(place, name, run)
            for arm, run_id in run.run["arena_run_ids"].items():
                results = results_of(run.attempts, arm)
                self._seen[run_id] = _Shown(name, run.journal_sha256, *results)

    def _check_time(self, place: str, name: str, run: Finished) -> None:
        """First the kernel hears of a trial, then of a run or of a look at unseen tasks, and only
        then the first attempt begins. The kernel has written down when it heard."""
        first = min(run.began_utc, run.run["started_utc"])
        registration = self.register.registration
        if registration is not None and _is_before(first, registration.registered_utc):
            text = f"{place}: the run began before the trial was registered"
            self.faults.append(Fault(name, TOO_LATE, text))
        ours = set(run.run["arena_run_ids"].values())
        told = [one.told_utc for one in self.register.runs if one.arena_run_id in ours]
        if any(when is None or _is_before(run.began_utc, when) for when in told):
            text = f"{place}: the run was made before the kernel heard of it"
            self.faults.append(Fault(name, TOO_LATE, text))
        counted = [
            look.asked_utc
            for look in self.register.looks
            if look.experiment_id == self.trial.experiment_id
            and look.suite_sha256 == run.same["suite_sha256"]
        ]
        if name in (PRIVATE, SEALED) and counted and _is_before(run.began_utc, min(counted)):
            text = f"{place}: the run was made before its look was counted"
            self.faults.append(Fault(name, NOT_COUNTED, text))

    def compare_with_register(self) -> None:
        """The kernel knows every run that has begun for this trial. One that nobody shows was kept
        back, and one that it does not know was made somewhere else. It was told of each attempt
        while the run was going on. So a journal that was cut and made again shows other ones."""
        known = {run.arena_run_id: run for run in self.register.runs}
        # What cannot be read at this moment may be any of them.
        is_unread = any(fault.code == NOT_NOW for fault in self.faults)
        for run_id in sorted(known.keys() - self._seen.keys()) if not is_unread else ():
            waits = known[run_id].finished_utc is None
            text = f"the run {run_id} has begun for this trial, and nobody shows it"
            if not waits or not any(fault.code == WAITS for fault in self.faults):
                self.faults.append(Fault("", KEPT_BACK, text))
        for run_id in sorted(self._seen.keys() - known.keys()):
            text = f"the kernel does not know the run {run_id}"
            self.faults.append(Fault("", KEPT_BACK, text))
        for run_id in sorted(self._seen.keys() & known.keys()):
            told, shown = known[run_id], self._seen[run_id]
            if told.journal_sha256 is None:
                text = f"the end of the run {run_id} was not written down yet"
                self.faults.append(Fault(shown.stage, WAITS, text))
            elif told.journal_sha256 != shown.journal_sha256:
                text = f"the journal of the run {run_id} is not the one that was written down"
                self.faults.append(Fault(shown.stage, CHANGED, text))
            elif (told.results, told.results_sha256) != (shown.results, shown.results_sha256):
                text = _other_results(run_id, shown.results, told.results)
                self.faults.append(Fault(shown.stage, CHANGED, text))


def _other_results(run_id: str, shown: int, told: int) -> str:
    return (
        f"the journal of the run {run_id} has {shown} attempts, and they are not the {told} that "
        "the kernel was told of"
    )


def _unread(stage: str, place: str, error: BaseException) -> Fault:
    if _is_for_now(error):
        return Fault(stage, NOT_NOW, f"{place}: it cannot be read at this moment: {_named(error)}")
    if _named(error) == NOT_FINISHED:
        return Fault(stage, WAITS, f"{place}: the run has not come to its end")
    return Fault(stage, CHANGED, f"{place}: {_named(error)}")


def _is_for_now(error: BaseException) -> bool:
    """The runner works in the folder, or the machine gave up. The arena may have made an error of
    its own out of that, so what it came from counts too."""
    found: BaseException | None = error
    while found is not None:
        if of_the_machine(found) or (isinstance(found, ArenaError) and found.code == BUSY):
            return True
        found = found.__cause__ or found.__context__
    return False


def _named(error: BaseException) -> str:
    return error.code if isinstance(error, ArenaError) else type(error).__name__


def _is_before(moment: str, kept: str) -> bool:
    """A time that nobody can read is no proof that something came later."""
    try:
        return datetime.fromisoformat(moment) < datetime.fromisoformat(kept) - BESIDE
    except (TypeError, ValueError):
        return True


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
