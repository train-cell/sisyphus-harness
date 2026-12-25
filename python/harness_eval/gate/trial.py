"""What is declared before the first run of a trial (plan §11.4, H11 points 1 and 2).

The name of the experiment is the digest of this declaration, and the kernel registers that name
before the first run. So nobody can choose tasks, arms, limits or the primary outcome afterwards.
A run belongs to the trial only when it carries that name and has exactly what stands here.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

from harness_protocol.canonical import canonical_json, canonical_sha256

from harness_eval.arena.limits import FIELDS, Limits
from harness_eval.arena.plan import Purpose
from harness_eval.gate.errors import GateError
from harness_eval.gate.policy import Policy
from harness_eval.stats import (
    AttemptRow,
    Claim,
    ComparisonPlan,
    Metric,
    StatsError,
    Suite,
    TaskFacts,
    Typical,
    typical_values,
)

FORMAT: Final = "gate_trial/1"
WRONG: Final = "ERR_TRIAL"
LABEL: Final = "plan-"
FILE: Final = "trial.json"
BASELINE, AGAIN, CANDIDATE = "baseline", "baseline-again", "candidate"
ARMS: Final = (BASELINE, AGAIN, CANDIDATE)
# `usual` is the run of the baseline from before, which shows what each task usually needs.
USUAL, REGRESSION, REPAIR, PRIVATE, SEALED = "usual", "regression", "repair", "private", "sealed"
# The second look at protected tasks of the open suites. It is declared with all of them, and only
# those have a run that were solved less often in the first look.
PROTECTED: Final = "protected_again"
STAGES: Final = (REGRESSION, PROTECTED, REPAIR, PRIVATE, SEALED)
# The stages whose numbers are ratios to what a task usually needs.
MEASURED: Final = (REGRESSION, PRIVATE)
# What a change is good for: a saving, or a weakness that is gone.
SAVINGS: Final = (Metric.TOKENS, Metric.COST, Metric.TIME)
FIX: Final = "repair"
# No change is tried: all live parts together have to be as good as in the last good state (§10.4).
STEADY: Final = "steady"
# What stands for the part in such a trial. Its versions are the digests of the two lists of parts.
EVERY_PART: Final = "every-part"
# The folder with the files of one version, in the command of its arm. Its name says nothing.
PLACE: Final = re.compile(r"(?<=/)[0-9a-f]{32}(?![0-9a-f])")
# What goes wrong in a text that has another shape than ours.
UNREADABLE: Final = (ValueError, KeyError, TypeError, AttributeError, RecursionError)


@dataclass(frozen=True)
class Stage:
    """One comparison. Each suite has one run, in the order of `suites`."""

    suites: tuple[Suite, ...]
    limits: tuple[Limits, ...]
    repetitions: int
    seed: int

    @property
    def tasks(self) -> tuple[TaskFacts, ...]:
        return tuple(task for suite in self.suites for task in suite.tasks)

    def only(self, wanted: Callable[[TaskFacts], bool]) -> Stage:
        """The same with fewer tasks. A suite that has none of them is not there any more."""
        parts = [
            (replace(suite, tasks=tasks), {task.task: limits[task.task] for task in tasks})
            for suite, limits in zip(self.suites, self.limits, strict=True)
            if (tasks := tuple(filter(wanted, suite.tasks)))
        ]
        return replace(
            self, suites=tuple(one for one, _ in parts), limits=tuple(one for _, one in parts)
        )

    def to_json(self) -> dict[str, Any]:
        return {
            "suites": [
                {
                    "sha256": suite.sha256,
                    "tasks": [
                        {"task": task.task, "family": task.family, "protected": task.protected}
                        for task in suite.tasks
                    ],
                }
                for suite in self.suites
            ],
            "limits": [{task: dict(one) for task, one in each.items()} for each in self.limits],
            "repetitions": self.repetitions,
            "seed": self.seed,
        }


@dataclass(frozen=True)
class Trial:
    candidate_id: str
    artifact_id: str
    candidate_sha256: str
    baseline_sha256: str | None
    # One of SAVINGS, FIX, or STEADY.
    benefit: str
    # No attempt of any arm has a price, as with a local model.
    money_unknown: bool
    policy_sha256: str
    judge_sha256: str
    python_sha256: str
    # What the journal of a run says about each arm, its command and its version included.
    arms: Mapping[str, Mapping[str, Any]]
    # The journals of the runs from before, one for each suite of the measured stages.
    usual: Mapping[str, tuple[str, ...]]
    stages: Mapping[str, Stage]

    @property
    def experiment_id(self) -> str:
        return LABEL + canonical_sha256(self.to_json())

    @property
    def primary(self) -> Metric:
        """What the open suites are judged by. A repair must not make a task dearer, and that is
        looked at in tokens, which every model has."""
        return Metric.TOKENS if self.benefit in (FIX, STEADY) else Metric(self.benefit)

    @property
    def purpose(self) -> Purpose:
        """What the runs in which the versions take turns are for."""
        return "drift" if self.benefit == STEADY else "candidate"

    def plan(self, stage: str, usual: Sequence[AttemptRow], policy: Policy) -> ComparisonPlan:
        """The plan of a measured stage. The usual values are made again from their runs, because a
        value that is too high hides a dear task."""
        declared = self.stages[stage]
        rows = [row for row in usual if row.run in self.usual[stage]]
        return ComparisonPlan(
            claim=Claim.RELEASE if self.benefit == STEADY else Claim.PROMOTION,
            primary=self.primary,
            baseline=BASELINE,
            candidates=(CANDIDATE,),
            noise=((BASELINE, AGAIN),),
            suites=declared.suites,
            repetitions=declared.repetitions,
            typical=self._usual_values(rows),
            limit=policy.regression.limit_factor,
            target=policy.benefit.target,
            money_unknown=self.money_unknown,
        )

    def _usual_values(self, rows: Sequence[AttemptRow]) -> dict[Metric, Typical]:
        """The primary one has to be there. Of the others, those that the runs can say."""
        found = {self.primary: typical_values(rows, BASELINE, self.primary)}
        for metric in SAVINGS:
            if metric is self.primary or (metric is Metric.COST and self.money_unknown):
                continue
            with suppress(StatsError):
                found[metric] = typical_values(rows, BASELINE, metric)
        return found

    def to_json(self) -> dict[str, Any]:
        return {
            "format": FORMAT,
            "candidate_id": self.candidate_id,
            "artifact_id": self.artifact_id,
            "candidate_sha256": self.candidate_sha256,
            "baseline_sha256": self.baseline_sha256,
            "benefit": self.benefit,
            "money_unknown": self.money_unknown,
            "policy_sha256": self.policy_sha256,
            "judge_sha256": self.judge_sha256,
            "python_sha256": self.python_sha256,
            "arms": {name: dict(self.arms[name]) for name in ARMS},
            "usual": {name: list(runs) for name, runs in sorted(self.usual.items())},
            "stages": {name: self.stages[name].to_json() for name in sorted(self.stages)},
        }

    def text(self) -> str:
        return canonical_json(self.to_json())


def version_of(harness: str, sha256: str | None) -> str:
    """What an arm calls itself: the harness that runs it, and the version of the part it has."""
    return f"{harness}+{(sha256 or 'none')[:12]}"


def more_than_the_part(trial: Trial) -> str | None:
    """What else the declaration changes between the two versions. They are the same program, asked
    in the same way, with the same model. Only the folder of the part is another one, and the name
    of the version. Whoever could compare two models would call a cheaper model a better part."""
    old, again, new = (dict(trial.arms[name]) for name in ARMS)
    if old != again:
        return "the two runs of the old version are not made in the same way"
    harness = old["version"].rpartition("+")[0]
    for arm, sha256 in ((old, trial.baseline_sha256), (new, trial.candidate_sha256)):
        if arm.pop("version") != version_of(harness, sha256):
            return "an arm calls itself another version than the one that it is there for"
    before, after = old.pop("command"), new.pop("command")
    names = sorted(name for name in old.keys() | new.keys() if old.get(name) != new.get(name))
    if names:
        return f"the versions do not have the same {', '.join(names)}"
    left, right = (
        {one for word in words for one in PLACE.findall(word)} for words in (before, after)
    )
    if len(left - right) != 1 or len(right - left) != 1:
        return "the commands of the versions do not differ in exactly one folder"
    [was], [now] = left - right, right - left
    if after != [before[0], *(word.replace(was, now) for word in before[1:])]:
        return "the versions are not started with the same command"
    return None


def arms_of(stage: str) -> tuple[str, ...]:
    """The second run of the old version shows the noise, and a second look has a rule for that."""
    return (BASELINE, CANDIDATE) if stage == PROTECTED else ARMS


def folder_of(stage: str, suite: int, *, usual: bool = False) -> str:
    """The folder of one run, beside the declaration."""
    return f"{USUAL}-{stage}-{suite}" if usual else f"{stage}-{suite}"


def read(place: Path) -> Trial:
    try:
        text = place.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise GateError(WRONG, "the declaration of the trial cannot be read") from error
    return parse(text)


def parse(text: str) -> Trial:
    """Only the text that `Trial.text` writes: any other one has another meaning or another name."""
    try:
        data = json.loads(text)
        found = _trial(data)
    except (*UNREADABLE, StatsError) as error:
        raise GateError(WRONG, f"the declaration of the trial does not fit: {error}") from error
    check(found)
    if found.text() != text:
        raise GateError(WRONG, "the declaration of the trial has something that nobody knows")
    return found


def check(trial: Trial) -> None:
    """What holds for every trial, whatever the rules say about its numbers."""
    wrong = None
    if trial.benefit not in (*SAVINGS, FIX, STEADY):
        wrong = f"the benefit is one of {', '.join((*SAVINGS, FIX, STEADY))}"
    elif set(trial.arms) != set(ARMS):
        wrong = f"the arms are {', '.join(ARMS)}"
    elif REGRESSION not in trial.stages or not set(trial.stages) <= set(STAGES):
        wrong = "a trial has the open suites, and no stage that nobody knows"
    elif trial.benefit == STEADY and set(trial.stages) != {REGRESSION}:
        wrong = "two states are compared in one stage, with all suites in it"
    elif (REPAIR in trial.stages) != (trial.benefit == FIX):
        wrong = "examples of the weakness belong to a repair"
    elif not _protected_again(trial):
        wrong = "the protected tasks of the open suites have a second look, and no others do"
    elif set(trial.usual) != set(trial.stages) & set(MEASURED):
        wrong = "each measured stage names the runs that show what is usual"
    elif not _suites_apart(trial):
        wrong = "no task and no family of an unseen stage is in another one"
    elif trial.candidate_sha256 == trial.baseline_sha256:
        wrong = "both versions are the same"
    if wrong is not None:
        raise GateError(WRONG, wrong)


def _protected_again(trial: Trial) -> bool:
    """Exactly the protected tasks of the first look, with the same limits. Two states are compared
    in one stage, and its number of repetitions is enough for the protected ones too."""
    again = trial.stages.get(PROTECTED)
    if trial.benefit == STEADY:
        return again is None
    first = trial.stages[REGRESSION].only(lambda task: task.protected)
    if again is None:
        return not first.suites
    return (again.suites, again.limits) == (first.suites, first.limits) and bool(first.suites)


def _suites_apart(trial: Trial) -> bool:
    """What a change was made with is not what it is judged by. An open task can be an example of
    the weakness too, and then it answers two questions."""
    names = [[task.task for task in stage.tasks] for stage in trial.stages.values()]
    if any(len(set(one)) != len(one) for one in names):
        return False
    families = {name: {task.family for task in stage.tasks} for name, stage in trial.stages.items()}
    return all(
        not families[unseen] & others
        for unseen in (PRIVATE, SEALED)
        if unseen in families
        for name, others in families.items()
        if name != unseen
    )


def _trial(data: Mapping[str, Any]) -> Trial:
    if data["format"] != FORMAT:
        raise ValueError(f"the format is not {FORMAT}")
    texts = ("candidate_id", "artifact_id", "candidate_sha256", "policy_sha256", "judge_sha256")
    if not all(isinstance(data[name], str) for name in (*texts, "python_sha256", "benefit")):
        raise TypeError("names and digests are texts")
    if not isinstance(data["baseline_sha256"], str | None):
        raise TypeError("the base is a digest or null")
    if not isinstance(data["money_unknown"], bool):
        raise TypeError("money_unknown is true or false")
    for arm in data["arms"].values():
        words = (arm["version"], *arm["command"])
        if not arm["command"] or not all(isinstance(word, str) for word in words):
            raise TypeError("an arm has a version, and a command of texts")
    return Trial(
        **{name: data[name] for name in (*texts, "python_sha256", "benefit")},
        baseline_sha256=data["baseline_sha256"],
        money_unknown=data["money_unknown"],
        arms=data["arms"],
        usual={name: tuple(runs) for name, runs in data["usual"].items()},
        stages={name: _stage(one) for name, one in data["stages"].items()},
    )


def _stage(data: Mapping[str, Any]) -> Stage:
    suites = tuple(
        Suite(one["sha256"], tuple(TaskFacts(**task) for task in one["tasks"]))
        for one in data["suites"]
    )
    limits = tuple(data["limits"])
    fit = len(suites) == len(limits) > 0 and all(
        set(limit) == {task.task for task in suite.tasks}
        and all(set(one) == set(FIELDS) for one in limit.values())
        for suite, limit in zip(suites, limits, strict=True)
    )
    counts = (data["repetitions"], data["seed"])
    if not fit or not all(type(count) is int and count >= 0 for count in counts):
        raise ValueError("a stage has suites, limits for each of their tasks, and whole numbers")
    return Stage(suites, limits, *counts)
