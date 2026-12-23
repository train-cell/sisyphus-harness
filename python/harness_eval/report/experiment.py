"""What the first report compares. All of it is fixed before the first attempt of the comparison
(plan §11.4, H11, decision D17).

The arms are scripts, so the truth is known: `equal` is the baseline once more, `cheaper` needs
fewer tokens for the same quality, and `worse` solves fewer tasks. A tool that calls `equal` or
`worse` better is broken.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping

from harness_eval.arena.limits import Limits
from harness_eval.stats import (
    AttemptRow,
    Claim,
    ComparisonPlan,
    Metric,
    Suite,
    Typical,
    typical_values,
)

SUITES = ("dev", "frozen")
BASELINE, AGAIN = "baseline", "baseline-again"
EQUAL, CHEAPER, WORSE = "equal", "cheaper", "worse"
CANDIDATES = (EQUAL, CHEAPER, WORSE)
ARMS = (BASELINE, AGAIN, *CANDIDATES)

# The earlier run shows what the baseline usually needs, and the main run is the comparison.
EARLIER_REPETITIONS = 3
REPETITIONS = 4
# An attempt may use twice the usual tokens. The scripts vary by a few percent, so that is wide,
# and a tighter limit makes the bounds tighter.
LIMIT = 2.0
# The least that a task file may allow. Below it the load of the computer decides, not the arm.
LEAST_TIME_S = 30


def declare(
    suites: tuple[Suite, ...], earlier: Iterable[AttemptRow], repetitions: int
) -> ComparisonPlan:
    """The plan of the main run. `earlier` are the attempts of the earlier run."""
    rows = list(earlier)
    return ComparisonPlan(
        claim=Claim.PROMOTION,
        primary=Metric.TOKENS,
        baseline=BASELINE,
        candidates=CANDIDATES,
        noise=((BASELINE, AGAIN),),
        suites=suites,
        repetitions=repetitions,
        typical={
            metric: typical_values(rows, BASELINE, metric)
            for metric in (Metric.TOKENS, Metric.COST)
        },
        limit=LIMIT,
    )


def limits_for(tokens: Typical, time_ms: Typical, own: Limits) -> dict[str, dict[str, int]]:
    """The limits of the main run for the tasks of one suite. `own` are those of the task files,
    and nothing goes above them."""
    return {
        task: {
            "time_limit_s": min(limit["time_limit_s"], _seconds(time_ms.values, task)),
            "token_limit": min(limit["token_limit"], math.floor(LIMIT * tokens.values[task])),
        }
        for task, limit in own.items()
    }


def _seconds(time_ms: Mapping[str, float], task: str) -> int:
    return max(LEAST_TIME_S, math.ceil(LIMIT * time_ms[task] / 1000))
