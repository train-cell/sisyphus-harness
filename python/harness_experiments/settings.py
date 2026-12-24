"""The settings of one experiment: all that is decided before anything runs (plan §11.4, H11).

A field that is missing, unknown or contradicts another one is an error. Nothing has a silent
default, because a default that somebody changes later would change an experiment that was already
registered.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, get_args

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.limits import with_limits
from harness_eval.arena.task import Suite, load_suite
from harness_eval.stats import Claim, Metric
from harness_eval.stats.plan import MAX_LIMIT, RATIOS
from harness_protocol.canonical import canonical_sha256
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError

FORMAT = "experiment/1"
SETTINGS_FILE = "experiment.json"
SUITE_FOLDER = "suite"
PLAYED_FOLDER = "played"

Role = Literal["baseline", "noise", "candidate"]
ROLES: tuple[str, ...] = get_args(Role)
# Numbers beside the ones that every experiment has. `measures.py` says what each of them means.
SPECIALS = frozenset(
    {
        "false_blocks",
        "missed_blocks",
        "needless_calls",
        "wrong_choices",
        "missed_choices",
        "leaks",
        "found_first_five",
        "search_ms",
        "embedded",
        "memory_mb",
        "line_p95_ms",
        "join_problems",
        "warm_ms",
        "small_chosen",
    }
)
TEXTS = ("title", "question", "hypothesis", "change", "same", "stop_rule", "win")
FIELDS = frozenset(
    {
        *TEXTS,
        *("format", "id", "arms", "tasks", "played", "suite_sha256", "measure", "specials"),
        *("repetitions", "earlier_repetitions", "order_seed", "excluded", "cannot_say"),
        *("quick_task", "limits", "prepare"),
    }
)
ID = re.compile(r"e[1-9][0-9]?")


@dataclass(frozen=True)
class ArmText:
    name: str
    role: Role
    what: str
    setup: Mapping[str, Any]


@dataclass(frozen=True)
class Measure:
    """The main measure and what it needs. `target` belongs to tokens, cost and time; `allowed` says
    for a claim about success how much more the solved tasks may take."""

    primary: Metric
    target: float
    allowed: Mapping[Metric, float]
    limit: float
    margin: float


@dataclass(frozen=True)
class Experiment:
    folder: Path
    values: Mapping[str, Any]
    arms: tuple[ArmText, ...]
    measure: Measure
    suite: Suite

    @property
    def id(self) -> str:
        return str(self.values["id"])

    @property
    def repetitions(self) -> int:
        return int(self.values["repetitions"])

    @property
    def tasks(self) -> Mapping[str, Mapping[str, Any]]:
        tasks: Mapping[str, Mapping[str, Any]] = self.values["tasks"]
        return tasks

    @property
    def baseline(self) -> str:
        return next(arm.name for arm in self.arms if arm.role == "baseline")

    @property
    def again(self) -> str:
        return next(arm.name for arm in self.arms if arm.role == "noise")

    @property
    def candidates(self) -> tuple[str, ...]:
        return tuple(arm.name for arm in self.arms if arm.role == "candidate")

    def digest(self) -> str:
        """Of the settings as values, so that another layout of the file is not another one."""
        return canonical_sha256(dict(self.values))


def experiments_in(root: Path) -> list[str]:
    """The IDs of all experiments of a folder, in order."""
    found = [item.parent.name for item in root.glob(f"e*/{SETTINGS_FILE}")]
    return sorted((name for name in found if ID.fullmatch(name)), key=lambda name: int(name[1:]))


def load_experiment(root: Path, name: str) -> Experiment:
    """Read and check one experiment. Its tasks have to be the ones that its settings name."""
    folder = root / name
    if not ID.fullmatch(name) or not (folder / SETTINGS_FILE).is_file():
        there = ", ".join(experiments_in(root)) or "none"
        raise ExperimentError(
            "ERR_EXPERIMENT_UNKNOWN", f"there is no experiment {name!r}. There are: {there}"
        )
    try:
        values = parse_strict((folder / SETTINGS_FILE).read_text(encoding="utf-8"))
    except (ContractError, UnicodeDecodeError) as error:
        raise _wrong(name, "the settings are no JSON, or a name stands there twice") from error
    if not isinstance(values, dict):
        raise _wrong(name, "the settings are no object")
    _check_fields(name, values)
    arms = _arms(name, values["arms"])
    measure = _measure(name, values["measure"])
    suite = load_suite(folder / SUITE_FOLDER)
    if suite.digest != values["suite_sha256"]:
        raise _wrong(name, f"its tasks have the digest {suite.digest}, and it names another one")
    ids = {task.spec.id for task in suite.tasks}
    tasks = values["tasks"]
    if not isinstance(tasks, dict) or set(tasks) != ids:
        raise _wrong(name, "it does not describe exactly the tasks that it has")
    if values["quick_task"] not in ids:
        raise _wrong(name, "quick_task is none of its tasks")
    return Experiment(folder, values, arms, measure, limited(name, suite, values["limits"]))


def limited(name: str, suite: Suite, limits: Any) -> Suite:
    """The tasks with the limits of the experiment: each attempt gets so much time and no more, and
    one that used more tokens is no success. The Arena holds both."""
    fields = {"time_limit_s", "token_limit"}
    if isinstance(limits, dict) and set(limits) == fields:
        if all(_is_count(value, 2**31) for value in limits.values()):
            try:
                return with_limits(suite, {task.spec.id: limits for task in suite.tasks})
            except ArenaError as error:
                raise _wrong(name, f"limits are too wide: {error}") from error
    raise _wrong(name, "limits are time_limit_s and token_limit, whole numbers from 1")


def _wrong(name: str, why: str) -> ExperimentError:
    return ExperimentError("ERR_EXPERIMENT_SETTINGS", f"{name}: {why}")


def _check_fields(name: str, values: Mapping[str, Any]) -> None:
    missing, unknown = sorted(FIELDS - set(values)), sorted(set(values) - FIELDS)
    if missing or unknown:
        what = f"it has no {missing[0]}" if missing else f"nobody knows {unknown[0]}"
        raise _wrong(name, what)
    if values["format"] != FORMAT or values["id"] != name:
        raise _wrong(name, f"it is not {FORMAT} with the ID of its folder")
    for field in TEXTS:
        if not isinstance(values[field], str) or not values[field].strip():
            raise _wrong(name, f"{field} is no text")
    for field, most in (("repetitions", 100), ("earlier_repetitions", 100)):
        if not _is_count(values[field], most):
            raise _wrong(name, f"{field} is a whole number from 1 to {most}")
    if not _is_count(values["order_seed"], 2**31):
        raise _wrong(name, "order_seed is a whole number from 1")
    for field in ("excluded", "cannot_say", "specials"):
        value = values[field]
        if not isinstance(value, list) or not all(isinstance(one, str) and one for one in value):
            raise _wrong(name, f"{field} is no list of texts")
    if not set(values["specials"]) <= SPECIALS:
        raise _wrong(name, f"specials are some of {', '.join(sorted(SPECIALS))}")
    if not isinstance(values["played"], dict):
        raise _wrong(name, "played is no object")
    wanted = values["prepare"]
    is_said = isinstance(wanted, dict) and set(wanted) == {"what"}
    if wanted is not None and not (is_said and isinstance(wanted["what"], str) and wanted["what"]):
        raise _wrong(name, "prepare is null, or it says what is made before the first attempt")


def _is_count(value: object, most: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= most


def _arms(name: str, value: object) -> tuple[ArmText, ...]:
    if not isinstance(value, dict):
        raise _wrong(name, "arms is no object")
    arms = []
    for arm, about in value.items():
        if not isinstance(about, dict) or set(about) != {"role", "what", "setup"}:
            raise _wrong(name, f"the arm {arm} has role, what and setup")
        if about["role"] not in ROLES or not isinstance(about["setup"], dict):
            raise _wrong(name, f"the role of {arm} is one of {', '.join(ROLES)}")
        arms.append(ArmText(arm, about["role"], str(about["what"]), about["setup"]))
    roles = [arm.role for arm in arms]
    if roles.count("baseline") != 1 or roles.count("noise") != 1 or "candidate" not in roles:
        raise _wrong(
            name, "it needs one baseline, the same once more for the noise, and candidates"
        )
    baseline = next(arm for arm in arms if arm.role == "baseline")
    again = next(arm for arm in arms if arm.role == "noise")
    if baseline.setup != again.setup:
        # Else the noise band would hold a real difference, and hide one.
        raise _wrong(name, f"{again.name} has to be set up exactly as {baseline.name}")
    return tuple(arms)


def _measure(name: str, value: object) -> Measure:
    if not isinstance(value, dict) or set(value) != {
        *("primary", "target", "allowed", "limit", "margin")
    }:
        raise _wrong(name, "measure has primary, target, allowed, limit and margin")
    try:
        primary = Metric(value["primary"])
        allowed = {Metric(metric): float(factor) for metric, factor in value["allowed"].items()}
        target, limit, margin = (float(value[key]) for key in ("target", "limit", "margin"))
    except (AttributeError, TypeError, ValueError) as error:
        raise _wrong(name, "measure has a value that is no measure or no number") from error
    if margin != Claim.PROMOTION.margin:
        raise _wrong(name, f"the margin is fixed by the plan: {Claim.PROMOTION.margin}")
    if not 0 < target <= 1 or not 1 < limit <= MAX_LIMIT or not set(allowed) <= set(RATIOS):
        raise _wrong(name, "target, limit or allowed is outside of what the statistics take")
    if (primary is Metric.SUCCESS) != bool(allowed):
        raise _wrong(name, "allowed belongs to a claim about success, and it needs one")
    return Measure(primary, target, allowed, limit, margin)
