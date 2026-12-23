"""Everything that the verdict on one candidate rests on (plan §11.3, §11.4, H8)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field

from harness_eval.graders.sandbox import NONE
from harness_eval.stats.bounds import Bounds, Family, Side, difference, mean
from harness_eval.stats.order import order_problems
from harness_eval.stats.pairs import Pair, by_family, pair_up, places
from harness_eval.stats.plan import MIN_REPETITIONS, RATIOS, Metric
from harness_eval.stats.ratios import RatioEvidence, ratio_of
from harness_eval.stats.result import Place, Problem
from harness_eval.stats.rows import Table

# The worst that an unseen family can do to a claim about success: all of it is lost.
ALL_LOST: Family = (-1.0,)


@dataclass(frozen=True)
class Evidence:
    """`pairs` counts the runs of a task that both arms have. `order` says why a difference may
    come from the order of the attempts and not from the arms."""

    candidate: str
    tasks: int
    families: int
    pairs: int
    wins: int = 0
    losses: int = 0
    ties: int = 0
    success: Bounds | None = None
    suspicion: Side | None = None
    ratios: dict[Metric, RatioEvidence] = field(default_factory=dict)
    protected_lost: tuple[str, ...] = ()
    problems: tuple[Problem, ...] = ()
    order: tuple[Problem, ...] = ()

    def bounds(self, metric: Metric) -> Bounds | None:
        """The effect that decides for a metric: the difference of success, or the logarithm of
        the ratio per solved task."""
        if metric is Metric.SUCCESS:
            return self.success
        found = self.ratios.get(metric)
        return None if found is None else found.per_solved

    def p_suspected(self) -> float:
        """The chance to see so many losses when nothing was lost, if every incident of ours at
        the candidate was in truth its own failure. Without such an incident nothing is
        suspected."""
        return 1.0 if self.suspicion is None else self.suspicion.p_above(0.0)


def compare(table: Table, baseline: str, candidate: str, *, same_arm: bool = False) -> Evidence:
    """With a missing pair nothing is estimated, because the tasks that are left may be the easy
    ones. `same_arm` is for the noise band: the numbers as they are, and the ordinary bounds."""
    plan = table.plan
    problems = _problems(table, (baseline, candidate))
    missing = {place for arm in (baseline, candidate) for place in table.missing(arm)}
    seen = Evidence(
        candidate,
        tasks=len(plan.tasks),
        families=len({facts.family for facts in plan.facts.values()}),
        pairs=len(plan.tasks) * plan.repetitions - len(missing),
        problems=problems,
    )
    if missing:
        return seen
    pairs = pair_up(table, baseline, candidate)
    second = dict(plan.noise).get(plan.baseline)
    again = {} if second is None else {task: table.of(second, task) for task in plan.tasks}
    differences = [pair.candidate.share - pair.baseline.share for pair in pairs]
    return Evidence(
        candidate,
        tasks=seen.tasks,
        families=seen.families,
        pairs=seen.pairs,
        wins=sum(value > 0 for value in differences),
        losses=sum(value < 0 for value in differences),
        ties=sum(value == 0 for value in differences),
        success=_same_success(pairs) if same_arm else _success(pairs),
        suspicion=_suspicion(pairs),
        ratios={
            metric: ratio_of(plan, pairs, metric, again, same_arm=same_arm) for metric in RATIOS
        },
        protected_lost=tuple(
            pair.task
            for pair in pairs
            if plan.facts[pair.task].protected
            and pair.candidate.solved_at_worst < pair.baseline.solved_at_best
        ),
        problems=problems,
        order=order_problems(table, baseline, candidate),
    )


def _problems(table: Table, arms: Sequence[str]) -> tuple[Problem, ...]:
    found = []
    missing = [Place(arm, task, number) for arm in arms for task, number in table.missing(arm)]
    if missing:
        text = f"{len(missing)} declared attempts are missing, so nothing is estimated"
        found.append(Problem("ERR_STATS_PAIR_MISSING", text, tuple(missing)))
    if table.plan.repetitions < MIN_REPETITIONS:
        text = f"each task needs {MIN_REPETITIONS} repetitions, not {table.plan.repetitions}"
        found.append(Problem("ERR_STATS_FEW_REPETITIONS", text))
    rows = [row for arm in arms for row in table.arm(arm)]
    walls = {row.isolation for row in rows if row.isolation is not None}
    if NONE in walls:
        text = "judged code ran without a wall and could read the right values"
        open_rows = places(row for row in rows if row.isolation == NONE)
        found.append(Problem("ERR_STATS_NO_WALL", text, open_rows))
    if len(walls) > 1:
        text = f"the attempts were judged behind different walls: {', '.join(sorted(walls))}"
        found.append(Problem("ERR_STATS_WALLS_DIFFER", text))
    return tuple(found)


def _seen(pair: Pair) -> Family:
    return (pair.candidate.share - pair.baseline.share,)


def _success(pairs: Sequence[Pair]) -> Bounds:
    """Each side with the data that speaks least for its claim."""
    more = by_family(
        pairs, lambda pair: (pair.candidate.solved_at_worst - pair.baseline.solved_at_best,)
    )
    fewer = by_family(
        pairs, lambda pair: (pair.baseline.solved_at_worst - pair.candidate.solved_at_best,)
    )
    return Bounds(
        mean(by_family(pairs, _seen))[0],
        low=Side(more, difference, ALL_LOST),
        high=Side(fewer, difference, ALL_LOST),
    )


def _same_success(pairs: Sequence[Pair]) -> Bounds:
    plain = by_family(pairs, _seen)
    return Bounds(
        mean(plain)[0],
        low=Side(plain, difference, None),
        high=Side([(-value,) for (value,) in plain], difference, None),
    )


def _suspicion(pairs: Sequence[Pair]) -> Side | None:
    if not any(row.incident for pair in pairs for row in pair.candidate.rows):
        return None
    lost = by_family(
        pairs, lambda pair: (pair.baseline.solved_at_worst - pair.candidate.solved_at_worst,)
    )
    return Side(lost, difference, ALL_LOST)
