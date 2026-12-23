"""What is declared before the first run (plan §11.4, H11), and the fixed numbers of the protocol.

A claim, its margin and the needed number of pairs belong together. Nobody can ask for another
margin, because a margin that is chosen after the run fits every result.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum, StrEnum

from harness_eval.stats.distributions import normal_quantile
from harness_eval.stats.errors import StatsError

ALPHA = 0.05
POWER = 0.80
DIFFERING = 0.20
MIN_REPETITIONS = 3
SHA256 = re.compile(r"[0-9a-f]{64}")


class Metric(StrEnum):
    SUCCESS = "success"
    COST = "cost"
    TOKENS = "tokens"
    TIME = "time"


class Claim(Enum):
    """How strong a claim is: its non-inferiority margin and its number of independent pairs."""

    PROMOTION = ("promotion", 0.10, 125)
    RELEASE = ("release", 0.05, 500)
    PUBLIC_STATEMENT = ("public statement", 0.02, 3100)

    def __init__(self, label: str, margin: float, pairs: int) -> None:
        self.label = label
        self.margin = margin
        self.pairs = pairs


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
    or a candidate. `target` is the ratio that an efficiency claim must reach: 1.0 for "cheaper",
    0.85 for "at least 15% cheaper". `looks` is how often the growing sample may be judged.
    """

    claim: Claim
    primary: Metric
    baseline: str
    candidates: tuple[str, ...]
    noise: tuple[tuple[str, str], ...]
    tasks: tuple[str, ...]
    repetitions: int
    suites: tuple[str, ...]
    target: float = 1.0
    looks: int = 1

    def __post_init__(self) -> None:
        _demand(isinstance(self.claim, Claim), "the claim is one of Claim")
        _demand(isinstance(self.primary, Metric), "the primary outcome is one of Metric")
        self._set("baseline", _names("baseline", (self.baseline,))[0])
        self._set("candidates", _names("candidates", self.candidates))
        self._set("tasks", _names("tasks", self.tasks))
        self._set("suites", _names("suites", self.suites))
        self._set("noise", tuple(_names("noise", pair) for pair in self.noise))
        _demand(self.baseline not in self.candidates, "the baseline is no candidate")
        self._check_noise()
        _demand(
            all(SHA256.fullmatch(digest) for digest in self.suites),
            "a suite is named by its SHA-256 digest",
        )
        _demand(_is_count(self.repetitions), "repetitions is a whole number from 1")
        _demand(_is_count(self.looks), "looks is a whole number from 1")
        _demand(
            isinstance(self.target, int | float) and 0 < self.target <= 1,
            "the target is a ratio above 0 and at most 1",
        )
        _demand(
            self.primary is not Metric.SUCCESS or self.target == 1,
            "a target ratio belongs to cost, tokens or time",
        )

    @property
    def arms(self) -> tuple[str, ...]:
        """Every arm that must have rows."""
        return (self.baseline, *self.candidates, *(again for _, again in self.noise))

    def _set(self, name: str, value: object) -> None:
        object.__setattr__(self, name, value)

    def _check_noise(self) -> None:
        _demand(all(len(pair) == 2 for pair in self.noise), "a noise pair is two arms")
        judged = (self.baseline, *self.candidates)
        firsts = [pair[0] for pair in self.noise]
        _demand(len(set(self.arms)) == len(self.arms), "the second run of an arm has its own name")
        _demand(
            all(first in judged for first in firsts) and len(set(firsts)) == len(firsts),
            "a noise pair repeats the baseline or a candidate, each at most once",
        )
        _demand(
            not self.noise or self.baseline in firsts, "the baseline is the first arm to repeat"
        )


def normal_name(name: str) -> str:
    """One writing for one name: Greek with a combined accent and Greek with a separate one are
    the same task."""
    return unicodedata.normalize("NFC", name)


def _names(what: str, names: Sequence[str]) -> tuple[str, ...]:
    _demand(
        not isinstance(names, str) and all(isinstance(name, str) and name for name in names),
        f"{what}: a list of names that are not empty",
    )
    normal = tuple(normal_name(name) for name in names)
    _demand(bool(normal), f"{what}: at least one is needed")
    _demand(len(set(normal)) == len(normal), f"{what}: a name is there twice")
    return normal


def _is_count(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _demand(is_right: bool, message: str) -> None:
    if not is_right:
        raise StatsError("ERR_STATS_PLAN", message)
