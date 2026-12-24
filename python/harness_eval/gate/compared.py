"""What the numbers of a trial say, one check for each question of plan §10.3: is it not worse, is
there a benefit, does it cost more, and does all of that hold on tasks that nobody has seen."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from typing import Final

from harness_eval.gate.decision import Check, failed, left_open, passed, rounded
from harness_eval.gate.evidence import NOT_DECLARED, Evidence, Runs
from harness_eval.gate.paired import (
    Shares,
    chance_of_wins,
    mean_gain,
    mean_noise,
    shares_of,
    wins_and_losses,
)
from harness_eval.gate.policy import Policy, RingRules
from harness_eval.gate.trial import CANDIDATE, FIX, PRIVATE, REGRESSION, REPAIR, SEALED
from harness_eval.stats import Comparison, Metric, StatsError, evaluate

LOST: Final = "REJECT_PROTECTED_CASE"
WORSE: Final = "REJECT_REGRESSION"
DEARER: Final = "REJECT_DEARER"
UNDECIDED: Final = "DEFER_UNDECIDED"
SMALL: Final = "DEFER_SAMPLE_TOO_SMALL"
NO_NUMBERS: Final = "DEFER_NUMBERS_MISSING"
INCIDENTS: Final = "DEFER_INCIDENTS"
NO_GAIN: Final = "DEFER_GAIN_NOT_PROVEN"
# The attempts of the arms do not alternate, or do not come from one run.
_ORDER: Final = frozenset(
    f"ERR_STATS_{name}" for name in ("OTHER_RUN", "GAP", "CHOSEN_RUNS", "ROUND_SPLIT", "ORDER")
)
_PROVEN_DEARER: Final = frozenset({"cost-proven-higher", "other-cost-higher"})
# What speaks for a saving, what another check judges, and the proof.
_ELSEWHERE: Final = frozenset(
    {"not-worse-proven", "loss-not-excluded", "loss-proven", "gain-proven", "gain-not-proven"}
    | _PROVEN_DEARER
    | {"ERR_STATS_UNKNOWN_VALUE"}
)


@dataclass(frozen=True, slots=True)
class OnOpenTasks:
    not_worse: Check
    saving: Check
    cost: Check


@dataclass(frozen=True, slots=True)
class Needed:
    pairs: int
    families: int
    repetitions: int


def on_open_tasks(evidence: Evidence, policy: Policy) -> OnOpenTasks:
    rules = policy.regression
    needed = Needed(rules.pairs, rules.families, rules.repetitions)
    found = comparison(evidence, policy, REGRESSION)
    if isinstance(found, Check):
        return OnOpenTasks(found, replace(found, check="benefit"), replace(found, check="cost"))
    return OnOpenTasks(
        not_worse(evidence, REGRESSION, found, needed, rules.margin),
        _saving(found, policy.benefit.target),
        dearer(evidence, found, rules.most_growth),
    )


def on_private_tasks(evidence: Evidence, policy: Policy) -> Check:
    """All of it at once, and only one number of it: what a solved task needs for a saving, and for
    a repair how many more or fewer are solved. This is where a saving is proven: nobody could
    choose the change by these tasks, and there are enough families of them."""
    rules = policy.private
    needed = Needed(rules.pairs, rules.families, rules.repetitions)
    found = comparison(evidence, policy, PRIVATE)
    if isinstance(found, Check):
        return replace(found, check=PRIVATE, text="the run on unseen tasks cannot be compared")
    success = not_worse(evidence, PRIVATE, found, needed, policy.regression.margin)
    checks = [success, dearer(evidence, found, policy.regression.most_growth)]
    value = success.value
    if evidence.trial.benefit != FIX:
        effect = found.ratios[found.primary].per_solved
        value = None if effect is None else effect.estimate
        if value is not None and value > policy.benefit.target:
            checks.append(failed(PRIVATE, "REJECT_NO_GAIN_UNSEEN", ""))
        elif found.verdict != "better":
            checks.append(left_open(PRIVATE, NO_GAIN, ""))
    for state in ("failed", "open"):
        for check in checks:
            if check.state == state:
                text = "it did not pass on tasks that nobody has seen"
                return replace(check, check=PRIVATE, text=text, value=rounded(value), needed=None)
    return passed(PRIVATE, "it passed on tasks that nobody has seen", value)


def on_sealed_tasks(evidence: Evidence, policy: Policy) -> Check:
    """A veto. So few families prove no claim, but they can show that something breaks."""
    rules, stage = policy.sealed, evidence.trial.stages[SEALED]
    families = len({task.family for task in stage.tasks})
    if families < rules.families or stage.repetitions < rules.repetitions:
        return left_open(SEALED, SMALL, "the sealed batch is too small", families, rules.families)
    gain = mean_gain(shares_of(stage, evidence.rows[SEALED], at_best=False))
    if _breaks(shares_of(stage, evidence.rows[SEALED], at_best=True), policy):
        text = "it did not pass the one confirmation on sealed tasks"
        return failed(SEALED, "REJECT_SEALED", text, gain)
    if _breaks(shares_of(stage, evidence.rows[SEALED], at_best=False), policy):
        text = "an incident of ours hides whether it passes on sealed tasks"
        return left_open(SEALED, INCIDENTS, text, gain)
    return passed(SEALED, "it passed the one confirmation on sealed tasks", gain)


def _breaks(shares: Sequence[Shares], policy: Policy) -> bool:
    wins, losses = wins_and_losses(shares)
    return (
        bool(_lost(shares))
        or mean_gain(shares) < -policy.regression.margin
        or (losses > wins and chance_of_wins(losses, wins) <= policy.benefit.level)
    )


def repair(evidence: Evidence, policy: Policy, rules: RingRules) -> Check:
    """Whether the weakness is gone: its examples go wrong before the change and right after it."""
    stage, wanted = evidence.trial.stages[REPAIR], policy.benefit
    names, fixes = {task.task for task in stage.tasks}, evidence.facts.expected_fixes
    absent = [name for name in fixes if name not in names]
    if absent or not fixes:
        text = "the contract names an example that was not tried" if absent else "it names none"
        return failed("benefit", NOT_DECLARED, text, len(absent))
    if stage.repetitions < wanted.repetitions:
        text = "each example has to be done more often"
        return left_open("benefit", SMALL, text, stage.repetitions, wanted.repetitions)
    if against := _unmended(shares_of(stage, evidence.rows[REPAIR], at_best=True), fixes):
        return failed("benefit", *against)
    shares = shares_of(stage, evidence.rows[REPAIR], at_best=False)
    if _unmended(shares, fixes):
        text = "an incident of ours hides whether the weakness is gone"
        return left_open("benefit", INCIDENTS, text)
    if rules.shown_fix_is_enough and _is_shown(shares, fixes):
        return passed("benefit", "every example fails before the change and works after it")
    return _repair_by_numbers(shares, policy)


def _unmended(shares: Sequence[Shares], fixes: Iterable[str]) -> tuple[str, str, int, int] | None:
    """What says that the change is no repair: its code, the reason, how many, and how many may."""
    by_name = {one.task: one for one in shares}
    named = [by_name[name] for name in fixes]
    if wrong := sum(one.candidate <= 0.5 for one in named):
        return "REJECT_NOT_FIXED", "an example that it should put right still goes wrong", wrong, 0
    if all(one.baseline > 0.5 for one in named):
        text = "the examples go right without the change too"
        return "REJECT_NOTHING_TO_FIX", text, len(named), 0
    if broken := sum(one.baseline == 1 and one.candidate <= 0.5 for one in shares):
        return WORSE, "an example that went right goes wrong now", broken, 0
    return None


def _is_shown(shares: Iterable[Shares], fixes: Iterable[str]) -> bool:
    """Each example always failed with the old version and never fails with the new one."""
    named = set(fixes)
    return all(one.baseline == 0 and one.candidate == 1 for one in shares if one.task in named)


def _repair_by_numbers(shares: Sequence[Shares], policy: Policy) -> Check:
    wanted = policy.benefit
    if len(shares) < wanted.examples:
        text = "too few examples of the weakness were tried"
        return left_open("benefit", SMALL, text, len(shares), wanted.examples)
    gain, noise = mean_gain(shares), mean_noise(shares)
    if gain <= noise:
        text = "the difference is not larger than that between two runs of the same version"
        return left_open("benefit", UNDECIDED, text, gain, noise)
    chance = chance_of_wins(*wins_and_losses(shares))
    if chance > wanted.level:
        text = "so few examples get better that it can be luck"
        return left_open("benefit", UNDECIDED, text, chance, wanted.level)
    return passed("benefit", "the examples of the weakness go right now", gain, noise)


def _lost(shares: Iterable[Shares]) -> list[str]:
    """Protected tasks that are solved less often than before. One time less is enough."""
    return [one.task for one in shares if one.protected and one.candidate < one.baseline]


def comparison(evidence: Runs, policy: Policy, stage: str) -> Comparison | Check:
    """The statistics, from the single attempts and the values that the earlier runs show."""
    try:
        plan = evidence.trial.plan(stage, evidence.usual[stage], policy)
        return evaluate(evidence.rows[stage], plan).of(CANDIDATE)
    except StatsError as error:
        if error.code == "ERR_STATS_UNKNOWN_VALUE":
            text = "the runs do not say what a task has cost"
            return left_open(stage, NO_NUMBERS, text)
        # The rows contradict the declaration or each other.
        return failed(stage, NOT_DECLARED, error.message)


def not_worse(
    evidence: Runs, stage: str, found: Comparison, needed: Needed, margin: float
) -> Check:
    lost = _lost(shares_of(evidence.trial.stages[stage], evidence.rows[stage], at_best=True))
    if lost:
        points = None if found.success is None else found.success.estimate
        text = f"a protected task is solved less often: {', '.join(lost[:3])}"
        return failed("regression", LOST, text, points)
    return within(found, needed, margin, is_hidden=bool(found.protected_lost))


def within(found: Comparison, needed: Needed, margin: float, *, is_hidden: bool = False) -> Check:
    """Whether a loss of more than the margin is excluded. `is_hidden`: an incident of ours leaves
    open whether something is lost."""
    name = "regression"
    points = None if found.success is None else found.success.estimate
    reasons = {reason.code: reason.text for reason in found.reasons}
    if "loss-proven" in reasons:
        return failed(name, WORSE, reasons["loss-proven"], points, -margin)
    if is_hidden or "loss-behind-incidents" in reasons:
        text = "an incident of ours hides whether something is lost"
        return left_open(name, INCIDENTS, text, points)
    for what, there, least in (
        ("pairs", found.pairs, needed.pairs),
        ("families of tasks", found.families, needed.families),
        ("repetitions", found.repetitions, needed.repetitions),
    ):
        if there < least:
            return left_open(name, SMALL, f"too few {what}", there, least)
    problems = [*(problem.message for problem in found.problems)]
    problems += [text for code, text in reasons.items() if code in _ORDER]
    if problems:
        return left_open(name, NO_NUMBERS, problems[0], points)
    if "not-worse-proven" not in reasons:
        text = reasons.get("loss-not-excluded", "nothing is proven")
        return left_open(name, UNDECIDED, text, points, -margin)
    return passed(name, reasons["not-worse-proven"], points, -margin)


def _saving(found: Comparison, target: float) -> Check:
    """Whether a saving is there and larger than the noise. So few families cannot prove one of
    less than half, so the proof comes from the tasks that nobody has seen."""
    effect = found.ratios[found.primary].per_solved
    value = None if effect is None else effect.estimate
    against = [reason.text for reason in found.reasons if reason.code not in _ELSEWHERE]
    if against or value is None or value >= target:
        text = against[0] if against else f"a solved task needs no less {found.primary}"
        return left_open("benefit", NO_GAIN, text, value, target)
    text = f"a solved task needs less {found.primary}, by more than two runs of one version differ"
    return passed("benefit", text, value, target)


def dearer(evidence: Runs, found: Comparison, most: float) -> Check:
    """Nothing may become dearer on the side: neither money, nor tokens, nor time."""
    proven = {
        reason.text.partition(":")[0] for reason in found.reasons if reason.code in _PROVEN_DEARER
    }
    for metric in (Metric.COST, Metric.TOKENS, Metric.TIME):
        effect = found.ratios[metric].per_solved
        if metric in proven and effect is not None and effect.estimate > most:
            text = f"a solved task needs more {metric}"
            return failed("cost", DEARER, text, effect.estimate, most)
    primary = found.ratios[found.primary].per_solved
    if primary is None:
        text = f"nobody can say how much {found.primary} a solved task needs"
        return left_open("cost", NO_NUMBERS, text)
    if evidence.trial.benefit == FIX and primary.estimate > most:
        text = f"a solved task seems to need more {found.primary}"
        return left_open("cost", "DEFER_COST_UNCLEAR", text, primary.estimate, most)
    return passed("cost", "a solved task needs no more than allowed", primary.estimate, most)
