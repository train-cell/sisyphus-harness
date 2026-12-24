"""§1.2 point by point and §1.3 (plan). Each target gets one status, and the status says where it
comes from:

- `reached on replay`: the stored results show it, and only as far as replay can show anything;
- `not reached on replay`: the stored results do not show it;
- `pending`: it needs a real model, a reference harness, a second computer or the owner.

A target is never typed as reached. Its status comes from the numbers of the stored results.
"""

from __future__ import annotations

from dataclasses import dataclass

from harness_eval.report import markdown as md
from harness_eval.stats import Metric

from harness_experiments.final.greek import shares, twins
from harness_experiments.final.inputs import Inputs

REACHED = "reached on replay"
NOT_REACHED = "not reached on replay"
PENDING = "pending"
# The first step of §1.2 is at least 15% lower, and the time target is at least 25% lower.
TOKEN_CUT = 0.85
TIME_CUT = 0.75
BASELINE_NOTE = (
    "against the baseline as delivered; the all-off baseline of §4 rule 6 is not in the stored "
    "results"
)
REFERENCE_NOTE = "the reference harness is not run (see Live runs)"


@dataclass(frozen=True)
class Target:
    text: str
    kind: str
    status: str
    source: str


def _best(inputs: Inputs, metric: Metric) -> float | None:
    """The smallest upper bound of the ratio per solved task over all candidates of the stored
    experiments. None when no candidate has a bound."""
    bounds: list[float] = []
    for result in inputs.results.values():
        if result.evaluation is None:
            continue
        for candidate in result.role("candidate"):
            effect = result.evaluation.of(candidate).ratios[metric].per_solved
            if effect is not None and effect.upper is not None:
                bounds.append(effect.upper)
    return min(bounds) if bounds else None


def _ratio_status(best: float | None, cut: float) -> str:
    return REACHED if best is not None and best <= cut else NOT_REACHED


def _ratio_source(best: float | None, cut: float, what: str) -> str:
    if best is None:
        return f"no candidate of the stored experiments has a bound for {what}; {BASELINE_NOTE}"
    return (
        f"smallest upper bound over the candidates of the stored experiments: {best:.3f}, "
        f"and {cut} is needed; {BASELINE_NOTE}"
    )


def _greek(inputs: Inputs) -> Target:
    """The Greek guardrail, for our harness only: every arm of the stored experiments, each Greek
    task against its English twin. The Arena's scripted arms are not used (not our harness)."""
    text = "Greek and mixed-language tasks: no gap against the English version of the same task"
    pairs: set[tuple[str, str]] = set()
    gaps: list[float] = []
    for result in inputs.results.values():
        for pair in twins(result.protocol["tasks"]):
            for arm in result.arms:
                share = shares(
                    [pair], [(item.task, item.outcome == "solved") for item in result.of(arm)]
                )
                if share is not None:
                    pairs.add(pair)
                    gaps.append(share[0] - share[1])
    if not gaps:
        return Target(
            text, "guardrail", PENDING, "no Greek task has an English twin in the experiments"
        )
    worst = max(abs(gap) for gap in gaps)
    status = REACHED if worst == 0 else NOT_REACHED
    source = (
        f"{len(pairs)} pairs of a Greek task and its English twin in the experiments, each arm of "
        f"each experiment; the largest gap in solved tasks is {100 * worst:.1f} points. Played "
        "answers only."
    )
    return Target(text, "guardrail", status, source)


def targets(inputs: Inputs) -> tuple[Target, ...]:
    """§1.2, in the order of the plan."""
    tokens = _best(inputs, Metric.TOKENS)
    times = _best(inputs, Metric.TIME)
    return (
        Target(
            "Success rate: not worse than the reference harness (non-inferiority)",
            "guardrail",
            PENDING,
            REFERENCE_NOTE,
        ),
        Target(
            "Tokens per solved task against our own plain baseline: first step at least 15% lower",
            "goal",
            _ratio_status(tokens, TOKEN_CUT),
            _ratio_source(tokens, TOKEN_CUT, "tokens"),
        ),
        Target(
            "Cost per solved task against the reference harness: at least 30% lower",
            "goal",
            PENDING,
            REFERENCE_NOTE,
        ),
        Target(
            "Median wall-clock time per solved task: at least 25% lower",
            "goal",
            _ratio_status(times, TIME_CUT),
            _ratio_source(times, TIME_CUT, "time") + "; the reference harness is pending",
        ),
        Target(
            "User interventions per task: lower release over release",
            "goal",
            PENDING,
            "no release history and no live use exists yet",
        ),
        _greek(inputs),
    )


def release_tests() -> tuple[Target, ...]:
    """§1.3: both tests need the owner's machines or a real model."""
    return (
        Target(
            "Portable: a new contributor repeats the demo on their own machine",
            "release test",
            PENDING,
            "needs a clean second machine (M8 live gate)",
        ),
        Target(
            "Useful: a user with a real model finishes more tasks correctly per hour and per euro",
            "release test",
            PENDING,
            "needs a real model and the owner's measurements",
        ),
    )


def table(rows: tuple[Target, ...] | list[Target]) -> str:
    columns = ("Target", "Kind", "Status", "Source")
    return md.table(columns, [(item.text, item.kind, item.status, item.source) for item in rows])
