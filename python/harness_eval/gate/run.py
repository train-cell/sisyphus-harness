"""Declares a trial and makes its runs with the arena, stage by stage (plan §11.3, §11.4, H11).

First the old version runs alone: that shows what each task usually needs. The limits of the trial
come from there, the declaration is written, and only then the versions take turns. Every run lies
in the folder of the trial and goes on after an interruption where it stopped.
"""

from __future__ import annotations

import json
import math
import os
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.adapters import Arm
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.finished import NOT_FINISHED, Finished, read_finished
from harness_eval.arena.guard import code_digest
from harness_eval.arena.limits import Limits, limits_of, with_limits
from harness_eval.arena.plan import Purpose, RunLabels, RunSettings
from harness_eval.arena.record import arm_json
from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import RunSummary, run_suite
from harness_eval.arena.task import Suite, load_suite
from harness_eval.gate.again import second_look
from harness_eval.gate.errors import GateError
from harness_eval.gate.evidence import rows_of
from harness_eval.gate.policy import Policy
from harness_eval.gate.size import Size
from harness_eval.gate.trial import (
    ARMS,
    BASELINE,
    FILE,
    MEASURED,
    PROTECTED,
    REGRESSION,
    WRONG,
    Stage,
    Trial,
    arms_of,
    check,
    folder_of,
    read,
)
from harness_eval.stats import AttemptRow, Metric, StatsError, from_suites, typical_values
from harness_eval.usage import PriceTable

# Below this the load of the computer decides whether an attempt is in time, and not the version.
LEAST_TIME_S: Final = 30
TOO_DEAR: Final = "ERR_TRIAL_TOO_DEAR"
# How often a run gets another chance at once when we or the computer have failed it.
MORE_TRIES: Final = 2

type Began = Callable[[Mapping[str, Any]], None]


@dataclass(frozen=True)
class Ground:
    """Where the tasks of each stage lie, and how a run is made on this computer."""

    folder: Path
    roots: Mapping[str, tuple[Path, ...]]
    tmp_base: Path
    host_env: Mapping[str, str]
    prices: PriceTable | None = None
    grace_s: float = 5.0
    # The owner has said that these versions may ask a real model.
    is_live: bool = False
    # Asked before each attempt: why nobody goes on, for example because the owner has said no.
    stops: Callable[[], str | None] | None = None

    def suites(self, stage: str, tokens_each: int | None = None) -> tuple[Suite, ...]:
        """No attempt gets more tokens than were set aside for it."""
        found = tuple(load_suite(root) for root in self.roots[stage])
        if tokens_each is None:
            return found
        return tuple(with_limits(suite, _capped(suite, tokens_each)) for suite in found)


def _capped(suite: Suite, tokens: int) -> Limits:
    return {
        task: {**limit, "token_limit": min(limit["token_limit"], tokens)}
        for task, limit in limits_of(suite).items()
    }


@dataclass(frozen=True)
class Subject:
    """What is tried, and what it is good for."""

    candidate_id: str
    artifact_id: str
    candidate_sha256: str
    baseline_sha256: str | None
    benefit: str
    money_unknown: bool


def run_usual(ground: Ground, arms: Sequence[Arm], size: Size, stage: str) -> tuple[Finished, ...]:
    """The old version alone, once for each suite of a measured stage."""
    baseline = [arm for arm in arms if arm.name == BASELINE]
    found = []
    for index, suite in enumerate(ground.suites(stage, size.tokens_each)):
        out = ground.folder / folder_of(stage, index, usual=True)
        settings = RunSettings(size.seed, size.usual, ground.grace_s)
        _run(ground, suite, baseline, out, settings, "baseline", None, None)
        found.append(read_finished(out, [task.spec.id for task in suite.tasks]))
    return tuple(found)


def declare(
    ground: Ground,
    arms: Sequence[Arm],
    size: Size,
    subject: Subject,
    policy: Policy,
) -> Trial:
    """Write the declaration, or read the one that is there. A second one for the same folder would
    be a choice after the fact, so it is refused when it differs."""
    if {arm.name for arm in arms} != set(ARMS):
        raise GateError(WRONG, f"the arms are {', '.join(ARMS)}")
    stages: dict[str, Stage] = {}
    usual: dict[str, tuple[str, ...]] = {}
    seen: Finished | None = None
    for name in size.repetitions:
        if name == PROTECTED:
            continue
        suites = ground.suites(name, size.tokens_each)
        limits = tuple(limits_of(suite) for suite in suites)
        if name in MEASURED:
            runs = run_usual(ground, arms, size, name)
            seen = runs[-1]
            usual[name] = tuple(run.journal_sha256 for run in runs)
            rows = [
                row
                for run, facts in zip(runs, from_suites(suites), strict=True)
                for row in rows_of(run, facts)
            ]
            _check_room(ground, name, size.tokens_each, rows)
            limits = tuple(limits_from(rows, own, policy) for own in limits)
        stages[name] = Stage(from_suites(suites), limits, size.repetitions[name], size.seed)
    if seen is None:
        raise GateError(WRONG, "a trial has the open suites")
    again = size.repetitions.get(PROTECTED)
    protected = stages[REGRESSION].only(lambda task: task.protected)
    if protected.suites and again is not None:
        stages[PROTECTED] = replace(protected, repetitions=again)
    trial = Trial(
        candidate_id=subject.candidate_id,
        artifact_id=subject.artifact_id,
        candidate_sha256=subject.candidate_sha256,
        baseline_sha256=subject.baseline_sha256,
        benefit=subject.benefit,
        money_unknown=subject.money_unknown,
        policy_sha256=policy.sha256,
        judge_sha256=code_digest(),
        python_sha256=str(seen.same["python_sha256"]),
        arms={arm.name: arm_json(arm) for arm in arms},
        usual=usual,
        stages=stages,
    )
    check(trial)
    place = ground.folder / FILE
    if place.exists():
        if read(place).experiment_id != trial.experiment_id:
            raise GateError(WRONG, "this folder has another trial already")
        return trial
    _write_once(place, trial.text())
    return trial


def _check_room(
    ground: Ground, stage: str, tokens_each: int | None, rows: Sequence[AttemptRow]
) -> None:
    """When the money ends an attempt of the old version, and not the task, nothing after it says
    anything about the two versions."""
    if tokens_each is None:
        return
    allowed = {
        task: limit["token_limit"]
        for suite in ground.suites(stage)
        for task, limit in limits_of(suite).items()
    }
    cut = {row.task for row in rows if tokens_each < min(row.tokens or 0, allowed[row.task])}
    if cut:
        text = f"{tokens_each} tokens for each attempt are too few for {len(cut)} of the tasks"
        raise GateError(TOO_DEAR, text)


def run_stage(
    ground: Ground, trial: Trial, arms: Sequence[Arm], stage: str, began: Began | None = None
) -> tuple[RunSummary, ...]:
    """The versions take turns on every task that the stage has to do, exactly as declared."""
    declared = to_do(ground.folder, trial, stage)
    # A second look goes to the same tasks as the first one.
    lies = {
        suite.digest: suite for suite in ground.suites(REGRESSION if stage == PROTECTED else stage)
    }
    settings = RunSettings(declared.seed, declared.repetitions, ground.grace_s)
    turns = [arm for arm in arms if arm.name in arms_of(stage)]
    found = []
    for index, (facts, limits) in enumerate(zip(declared.suites, declared.limits, strict=True)):
        out = ground.folder / folder_of(stage, index)
        if facts.sha256 not in lies:
            raise GateError(WRONG, "other tasks lie there than those that were declared")
        suite = lies[facts.sha256]
        limited = with_limits(
            replace(suite, tasks=tuple(task for task in suite.tasks if task.spec.id in limits)),
            limits,
        )
        name = trial.experiment_id
        found.append(_run(ground, limited, turns, out, settings, trial.purpose, name, began))
    return tuple(found)


def to_do(folder: Path, trial: Trial, stage: str) -> Stage:
    """The suites and tasks that have a run. Of the protected tasks only those have a second one
    that the first look has made suspects."""
    if stage != PROTECTED:
        return trial.stages[stage]
    first = [
        row
        for index, suite in enumerate(trial.stages[REGRESSION].suites)
        for row in rows_of(
            read_finished(folder / folder_of(REGRESSION, index), [one.task for one in suite.tasks]),
            suite,
        )
    ]
    return second_look(trial, first)


def limits_from(rows: Iterable[AttemptRow], own: Limits, policy: Policy) -> dict[str, Any]:
    """An attempt may need a few times what its task usually takes, and never more than the task
    file allows. Without that a rare loop would stay unseen in the numbers."""
    factor, kept = policy.regression.limit_factor, list(rows)
    try:
        tokens = typical_values(kept, BASELINE, Metric.TOKENS).values
        time_ms = typical_values(kept, BASELINE, Metric.TIME).values
        return {
            task: {
                "time_limit_s": min(limit["time_limit_s"], _seconds(factor * time_ms[task])),
                "token_limit": min(limit["token_limit"], math.floor(factor * tokens[task])),
            }
            for task, limit in own.items()
        }
    except (StatsError, KeyError) as error:
        raise GateError(WRONG, "the old version does not say how many tokens it needs") from error


def _seconds(milliseconds: float) -> int:
    return max(LEAST_TIME_S, math.ceil(milliseconds / 1000))


def _run(
    ground: Ground,
    suite: Suite,
    arms: Sequence[Arm],
    out: Path,
    settings: RunSettings,
    purpose: Purpose,
    experiment_id: str | None,
    began: Began | None,
) -> RunSummary:
    """On a busy computer an attempt may not start, or its work gets no verdict in time. That says
    nothing about a version, so the empty places are filled and the kept work is graded again."""

    def go_on() -> RunSummary:
        return run_suite(
            suite,
            arms,
            out=out,
            settings=settings,
            labels=RunLabels(suite.root.name, purpose, experiment_id),
            prices=ground.prices,
            allow_live=frozenset(arm.name for arm in arms) if ground.is_live else frozenset(),
            tmp_base=ground.tmp_base,
            host_env=ground.host_env,
            began=began,
            stops=ground.stops,
        )

    summary = go_on()
    for _ in range(MORE_TRIES):
        if summary.valid:
            break
        regrade(suite, out, ground.host_env)
        summary = go_on()
    if not summary.valid:
        why = json.loads(summary.report.read_text(encoding="utf-8"))["invalid_reasons"][0]
        raise ArenaError(NOT_FINISHED, f"{why}. The same command goes on with it")
    return summary


def _write_once(place: Path, text: str) -> None:
    """Whole or not at all, and only for the owner."""
    part = place.with_name(f".{place.name}.{os.getpid()}")
    with os.fdopen(os.open(part, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())
    part.replace(place)
