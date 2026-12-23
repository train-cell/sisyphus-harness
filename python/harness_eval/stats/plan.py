"""What is declared before the first run (plan §11.4, H11), and the fixed numbers of the protocol.

A claim, its margin and the needed number of pairs belong together. Nobody can ask for another
margin, because a margin that is chosen after the run fits every result. For the same reason the
plan holds the tasks with their families, what may be left out, and the limits; `digest` names all
of it, so that a result can be compared with the registration from before the run.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import Enum, StrEnum
from functools import cached_property

from harness_protocol.canonical import canonical_sha256

from harness_eval.stats.distributions import normal_quantile
from harness_eval.stats.facts import Suite, TaskFacts, Typical, demand, is_number, names_of

ALPHA = 0.05
POWER = 0.80
DIFFERING = 0.20
MIN_REPETITIONS = 3
# One attempt may cost at most this many times the typical value of its task (D17).
MAX_LIMIT = 4.0
WEIGHTING = "every family counts once"


class Metric(StrEnum):
    SUCCESS = "success"
    COST = "cost"
    TOKENS = "tokens"
    TIME = "time"


RATIOS = (Metric.COST, Metric.TOKENS, Metric.TIME)
# What a gain in success has to pay for. The plan says how much more is allowed. Without a price in
# money the time stands in its place: a local model costs the hours of the machine.
PRICES = (Metric.COST, Metric.TOKENS)
PRICES_WITHOUT_MONEY = (Metric.TOKENS, Metric.TIME)


class Claim(Enum):
    """How strong a claim is: its non-inferiority margin and its number of pairs. A pair is one
    run of a task with both arms. Whether the pairs come from enough families is not counted here:
    the bound that is clustered by family decides it (D17)."""

    PROMOTION = ("promotion", 0.10, 125)
    RELEASE = ("release", 0.05, 500)
    PUBLIC_STATEMENT = ("public statement", 0.02, 3100)

    def __init__(self, label: str, margin: float, pairs: int) -> None:
        self.label = label
        self.margin = margin
        self.pairs = pairs

    def families_at_least(self, level: float = ALPHA) -> int:
        """With fewer families the margin cannot be excluded, even when none shows a loss: a loss
        in that share of the families would stay unseen too often."""
        return math.ceil(math.log(level) / math.log(1 - self.margin))


def pairs_needed(
    margin: float, *, differing: float = DIFFERING, alpha: float = ALPHA, power: float = POWER
) -> int:
    """Independent pairs that a non-inferiority test needs when both arms are equally good.

    A pair is -1, 0 or +1, so its variance is the share of pairs that differ. The table in §11.4
    rounds these numbers.
    """
    if not (0 < margin <= 1 and 0 < differing <= 1):
        raise ValueError("the margin and the share of pairs that differ are above 0, at most 1")
    reach = normal_quantile(1 - alpha) + normal_quantile(power)
    return math.ceil(reach**2 * differing / margin**2)


@dataclass(frozen=True)
class ComparisonPlan:
    """One evaluation, declared before it runs.

    `noise` holds pairs of arms that are the same arm twice; the first of each pair is the baseline
    or a candidate. `suites` are whole suites, and a task in `left_out` has a reason there.
    `typical` has the usual value of each task for each metric that is judged, and `limit` says how
    many times that value one attempt may cost. `target` is the ratio that an efficiency claim must
    reach: 1.0 for "cheaper", 0.85 for "at least 15% cheaper". `allowed` says for a claim about
    success how much more cost and tokens a solved task may take. `looks` is how often the growing
    sample may be judged.

    `money_unknown` says that no attempt of any arm has a price, as with a local model. Then tokens
    and time are both in `allowed`, and nothing is said about cost. A row with a price refutes it.
    Without this word an unknown price leaves a claim about success undecided.
    """

    claim: Claim
    primary: Metric
    baseline: str
    candidates: tuple[str, ...]
    noise: tuple[tuple[str, str], ...]
    suites: tuple[Suite, ...]
    repetitions: int
    typical: Mapping[Metric, Typical]
    limit: float
    target: float = 1.0
    allowed: Mapping[Metric, float] = field(default_factory=dict)
    left_out: Mapping[str, str] = field(default_factory=dict)
    looks: int = 1
    money_unknown: bool = False

    def __post_init__(self) -> None:
        demand(isinstance(self.claim, Claim), "the claim is one of Claim")
        demand(isinstance(self.primary, Metric), "the primary outcome is one of Metric")
        self._set("baseline", names_of("baseline", (self.baseline,))[0])
        self._set("candidates", names_of("candidates", self.candidates))
        self._set("noise", tuple(names_of("noise", pair) for pair in self.noise))
        self._check_noise()
        demand(_is_count(self.repetitions), "repetitions is a whole number from 1")
        demand(_is_count(self.looks), "looks is a whole number from 1")
        self._check_tasks()
        self._check_judged()

    @property
    def arms(self) -> tuple[str, ...]:
        """Every arm that must have rows."""
        return (self.baseline, *self.candidates, *(again for _, again in self.noise))

    @cached_property
    def facts(self) -> dict[str, TaskFacts]:
        """The tasks that are judged, sorted by name."""
        found = {task.task: task for suite in self.suites for task in suite.tasks}
        return {name: found[name] for name in sorted(found) if name not in self.left_out}

    @property
    def tasks(self) -> tuple[str, ...]:
        return tuple(self.facts)

    @cached_property
    def suite_of(self) -> dict[str, str]:
        return {task.task: suite.sha256 for suite in self.suites for task in suite.tasks}

    @property
    def is_complete(self) -> bool:
        """False when only a part of the suites is judged."""
        return not self.left_out

    @property
    def judged(self) -> dict[Metric, float]:
        """The ratio per solved task that must not be exceeded, for each metric of the claim."""
        if self.primary is Metric.SUCCESS:
            return dict(self.allowed)
        return {self.primary: self.target}

    def to_json(self) -> dict[str, object]:
        claim = self.claim
        return {
            "claim": {"label": claim.label, "margin": claim.margin, "pairs": claim.pairs},
            "primary": self.primary.value,
            "baseline": self.baseline,
            "candidates": list(self.candidates),
            "noise": [list(pair) for pair in self.noise],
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
            "left_out": dict(self.left_out),
            "repetitions": self.repetitions,
            "weighting": WEIGHTING,
            "typical": {
                metric.value: {"runs_sha256": list(item.runs), "values": dict(item.values)}
                for metric, item in self.typical.items()
            },
            "limit": self.limit,
            "target": self.target,
            "allowed": {metric.value: factor for metric, factor in self.allowed.items()},
            "looks": self.looks,
            "money_unknown": self.money_unknown,
        }

    def digest(self) -> str:
        """SHA-256 of the canonical JSON of everything that was declared."""
        return canonical_sha256(self.to_json())

    def _set(self, name: str, value: object) -> None:
        object.__setattr__(self, name, value)

    def _check_noise(self) -> None:
        demand(self.baseline not in self.candidates, "the baseline is no candidate")
        demand(all(len(pair) == 2 for pair in self.noise), "a noise pair is two arms")
        judged = (self.baseline, *self.candidates)
        firsts = [pair[0] for pair in self.noise]
        demand(len(set(self.arms)) == len(self.arms), "the second run of an arm has its own name")
        demand(
            all(first in judged for first in firsts) and len(set(firsts)) == len(firsts),
            "a noise pair repeats the baseline or a candidate, each at most once",
        )
        demand(not self.noise or self.baseline in firsts, "the baseline is the first arm to repeat")

    def _check_tasks(self) -> None:
        self._set("suites", tuple(sorted(self.suites)))
        names_of("suites", [suite.sha256 for suite in self.suites])
        everything = names_of("tasks", [task.task for s in self.suites for task in s.tasks])
        if self.left_out:
            left = names_of("tasks that are left out", tuple(self.left_out))
            reasons = tuple(self.left_out.values())
            demand(set(left) <= set(everything), "only a task of a suite can be left out")
            demand(len(left) < len(everything), "at least one task is judged")
            demand(
                all(isinstance(reason, str) and reason.strip() for reason in reasons),
                "each task that is left out has a reason",
            )
            self._set("left_out", dict(sorted(zip(left, reasons, strict=True))))

    def _check_judged(self) -> None:
        is_success = self.primary is Metric.SUCCESS
        demand(
            is_number(self.target) and 0 < self.target <= 1,
            "the target is a ratio above 0 and at most 1",
        )
        demand(not is_success or self.target == 1, "a target belongs to cost, tokens or time")
        demand(
            is_number(self.limit) and 1 < self.limit <= MAX_LIMIT,
            f"the limit of one attempt is above 1 and at most {MAX_LIMIT:g} typical values",
        )
        demand(isinstance(self.money_unknown, bool), "money_unknown is true or false")
        demand(
            not self.money_unknown
            or (self.primary is not Metric.COST and Metric.COST not in self.typical),
            "where money is unknown nothing is claimed about cost, and it has no typical value",
        )
        if is_success:
            needed = set(PRICES_WITHOUT_MONEY if self.money_unknown else PRICES)
            most = needed if self.money_unknown else set(RATIOS)
            demand(
                needed <= set(self.allowed) <= most
                and all(is_number(factor) and factor >= 1 for factor in self.allowed.values()),
                f"a claim about success says how much {' and '.join(sorted(needed))} may grow, "
                "as factors from 1",
            )
        else:
            demand(not self.allowed, "allowed factors belong to a claim about success")
        demand(set(self.typical) <= set(RATIOS), "typical values are for cost, tokens or time")
        demand(
            set(self.judged) <= set(self.typical), "each metric that is judged has typical values"
        )
        for item in self.typical.values():
            demand(
                set(self.tasks) <= set(item.values) <= set(self.suite_of),
                "typical values are given for every judged task and for no other",
            )
        order = [metric for metric in RATIOS if metric in self.typical]
        self._set("typical", {metric: self.typical[metric] for metric in order})
        self._set("allowed", {m: self.allowed[m] for m in RATIOS if m in self.allowed})


def _is_count(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1
