"""§1.2 point by point and §1.3 (plan). Each target gets one word, and the word is worked out from
the stored results, never typed:

- `reached on replay`: proven by the statistics of §11.4, and only as far as replay shows anything;
- `not reached on replay`: it is proven that the wanted size is missed;
- `undecided`: it was measured, and the numbers prove neither. Few pairs are no proof;
- `not measured`: no stored result compares what the target compares;
- `pending`: it needs a real model, a reference harness, a second computer or the owner.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from harness_eval.report import markdown as md
from harness_eval.stats import Claim, Metric

from harness_experiments.final.greek import Gap, gap, twins
from harness_experiments.final.inputs import Inputs
from harness_experiments.result import Result

REACHED = "reached on replay"
NOT_REACHED = "not reached on replay"
UNDECIDED = "undecided"
NOT_MEASURED = "not measured"
PENDING = "pending"
# The first step of §1.2 is at least 15% lower, and the time target is at least 25% lower.
TOKEN_CUT = 0.85
TIME_CUT = 0.75
# The mildest claim of §11.4. A guardrail that does not even reach this one is not shown.
CLAIM = Claim.PROMOTION
REFERENCE_NOTE = "the reference harness is not run (see Live runs)"


@dataclass(frozen=True)
class Target:
    text: str
    kind: str
    status: str
    source: str


def flags_of(result: Result, arm: str) -> tuple[str, ...]:
    """The features that an arm switches on. Without one it is the program with everything off."""
    return tuple(result.settings["arms"][arm]["setup"].get("flags", ()))


def is_plain(result: Result) -> bool:
    """Whether the baseline has every feature off (§4 rule 6)."""
    return not any(flags_of(result, arm) for arm in result.role("baseline"))


@dataclass(frozen=True)
class Tried:
    """One candidate for a target about a ratio, with its registered verdict: the judge corrects
    for the number of declared candidates (§11.4)."""

    experiment: str
    candidate: str
    verdict: str
    lower: float | None
    upper: float | None
    pairs: int
    families: int

    def word(self, cut: float) -> str:
        if self.verdict == "win" and self.upper is not None and self.upper <= cut:
            return REACHED
        if self.lower is not None and self.lower > cut:
            return NOT_REACHED
        return UNDECIDED


def tried(inputs: Inputs, metric: Metric) -> tuple[list[Tried], list[str]]:
    """The candidates of the experiments that were registered for this measure and that compare
    with everything off, and the experiments about it that compare with something else."""
    found: list[Tried] = []
    others: list[str] = []
    for name, result in inputs.experiments():
        if result.settings["measure"]["primary"] != metric.value:
            continue
        if not is_plain(result):
            others.append(name.upper())
            continue
        for candidate in result.role("candidate"):
            comparison = None if result.evaluation is None else result.evaluation.of(candidate)
            effect = None if comparison is None else comparison.ratios[metric].per_solved
            found.append(
                Tried(
                    name.upper(),
                    candidate,
                    result.verdict(candidate)[0],
                    None if effect is None else effect.lower,
                    None if effect is None else effect.upper,
                    0 if comparison is None else comparison.pairs,
                    0 if comparison is None else comparison.families,
                )
            )
    return found, others


def _ratio(inputs: Inputs, metric: Metric, cut: float) -> tuple[str, str]:
    """The word and where it comes from. The best of many is no result: a target is reached only by
    a candidate that has won, and missed only when every one is proven to miss it."""
    found, others = tried(inputs, metric)
    if not found:
        about = (
            f"; {', '.join(others)} compares ways of working that all have a feature switched on"
            if others
            else ""
        )
        return NOT_MEASURED, (
            f"no stored experiment judges {metric.value} against the program with every feature "
            f"off{about}"
        )
    words = {one.word(cut) for one in found}
    word = next(iter(words)) if len(words) == 1 else UNDECIDED
    if REACHED in words:
        word = REACHED
    each = "; ".join(
        f"{one.experiment} `{one.candidate}`: {one.verdict}, at most {md.ratio(one.upper)} times"
        for one in found
    )
    source = f"{each}. Wanted: a win with at most {cut} times"
    if word == UNDECIDED:
        source += _short(max(one.pairs for one in found), max(one.families for one in found))
    return word, source


def _short(pairs: int, families: int) -> str:
    """What is missing before anything can be said, as counts."""
    needed, kinds = CLAIM.pairs, CLAIM.families_at_least()
    parts = []
    if pairs < needed:
        parts.append(f"{pairs} of at least {needed} pairs, so {needed - pairs} are missing")
    if families < kinds:
        parts.append(f"{families} of at least {kinds} families, so {kinds - families} are missing")
    return f". The most that one of them has: {'; '.join(parts)}" if parts else ""


def _greek(inputs: Inputs) -> tuple[str, str]:
    """The guardrail for our harness as it is delivered: the baseline of every experiment, each
    Greek task against its English twin. The scripted arms of the Arena are not our harness."""
    groups = []
    for _, result in inputs.experiments():
        marks = [
            (item.task, item.outcome == "solved")
            for arm in result.role("baseline")
            for item in result.of(arm)
        ]
        groups.append((twins(result.protocol["tasks"]), marks))
    return greek_word(gap(groups))


def greek_word(found: Gap | None) -> tuple[str, str]:
    if found is None:
        return NOT_MEASURED, "no Greek task of the experiments has an English twin"
    needed, kinds = CLAIM.pairs, CLAIM.families_at_least()
    seen = (
        f"{found.families} Greek tasks with an English twin, {found.pairs} pairs of runs: "
        f"{abs(100 * found.estimate):.1f} points {'more' if found.estimate < 0 else 'fewer'} "
        "solved in Greek"
    )
    is_enough = found.pairs >= needed and found.families >= kinds
    margin = f"{100 * CLAIM.margin:.0f} points"
    if is_enough and found.at_most <= CLAIM.margin:
        return REACHED, f"{seen}, and at most {100 * found.at_most:.1f} with {margin} allowed"
    if found.at_least > 0:
        return NOT_REACHED, f"{seen}, and at least {100 * found.at_least:.1f} are proven"
    missing = [
        f"{count - have} more {name}"
        for have, count, name in (
            (found.pairs, needed, "pairs"),
            (found.families, kinds, "twins"),
        )
        if have < count
    ]
    needs = " and ".join(missing) if missing else f"a bound within {margin}"
    return UNDECIDED, f"{seen}. That proves nothing yet: it needs {needs} (§11.4)"


def targets(inputs: Inputs) -> tuple[Target, ...]:
    """§1.2, in the order of the plan."""
    tokens, times = (
        _ratio(inputs, Metric.TOKENS, TOKEN_CUT),
        _ratio(inputs, Metric.TIME, TIME_CUT),
    )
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
            *tokens,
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
            times[0],
            f"{times[1]}; {REFERENCE_NOTE}",
        ),
        Target(
            "User interventions per task: lower release over release",
            "goal",
            PENDING,
            "no release history and no live use exists yet",
        ),
        Target(
            "Greek and mixed-language tasks: no gap against the English version of the same task",
            "guardrail",
            *_greek(inputs),
        ),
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


def table(rows: Sequence[Target]) -> str:
    columns = ("Target", "Kind", "Status", "Source")
    return md.table(columns, [(item.text, item.kind, item.status, item.source) for item in rows])
