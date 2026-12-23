"""The noise band: the same arm against itself (plan §4 rule 5, §11.4)."""

import math
import random
from statistics import fmean, stdev

import pytest
from harness_eval.stats import Evaluation, Metric, NoiseBand, evaluate
from harness_eval.stats.distributions import student_t_quantile
from harness_eval.stats.verdict import decide
from tests.harness_eval.stats.synthetic import (
    OPEN_SUITE,
    SAME,
    Truth,
    World,
    change,
    fixed_rows,
    plan_for,
    rows_of,
)

LARGE = (1,) * 125
SAVING = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.7)}


def test_two_equal_runs_give_a_band_without_a_width_and_that_gives_no_win() -> None:
    """An arm cannot be worse than itself, so nothing unseen is assumed for the band. The claim has
    its own bound, and that one never shrinks to zero: three tasks more are not proven here."""
    arms = {"ours": (0.5, 1.0), "ours again": (0.5, 1.0), "lean": (0.6, 1.0)}
    result = evaluate(fixed_rows(OPEN_SUITE, arms), plan_for(OPEN_SUITE, primary=Metric.SUCCESS))
    assert result.noise.success == 0.0
    assert set(result.noise.ratios.values()) == {1.0}
    lean = result.of("lean")
    assert lean.success is not None and lean.success.estimate > 0.08
    assert lean.verdict == "undecided"
    assert "gain-not-proven" in [reason.code for reason in lean.reasons]


def test_a_band_is_the_ordinary_bound_of_one_arm_against_itself() -> None:
    """Wider than the difference that was seen, and the t interval over the families."""
    rows = rows_of(random.Random(3), OPEN_SUITE, SAVING)
    result = evaluate(rows, plan_for(OPEN_SUITE))
    shares: dict[str, dict[str, list[float]]] = {}
    for row in rows:
        if row.arm != "lean":
            sign = 1 if row.arm == "ours again" else -1
            tasks = shares.setdefault(row.family, {})
            tasks.setdefault(row.task, []).append(sign * row.solved / 3)
    values = [fmean(math.fsum(task) for task in tasks.values()) for tasks in shares.values()]
    reach = student_t_quantile(0.95, 29) * stdev(values) / math.sqrt(30)
    assert result.noise.success is not None
    assert result.noise.success == pytest.approx(abs(fmean(values)) + reach, abs=1e-9)
    assert result.noise.success > abs(fmean(values))


def test_a_smaller_sample_has_a_wider_band() -> None:
    widths = []
    for families in (10, 36, 125):
        shape = (1,) * families
        rows = rows_of(random.Random(1), shape, SAVING)
        widths.append(evaluate(rows, plan_for(shape)).noise.ratios[Metric.TOKENS])
    assert widths == sorted(widths, key=lambda width: -(width or 0))


def _judge(evaluation: Evaluation, band: NoiseBand) -> tuple[str, list[str]]:
    (decision,) = decide(evaluation.plan, evaluation.evidence, band)
    return decision.verdict, [reason.code for reason in decision.reasons]


def test_a_band_can_only_take_a_win_away() -> None:
    """Whatever the one A/A run shows, no band gives a win that the bounds do not support."""
    bands = [
        NoiseBand(success=width, ratios=dict.fromkeys((Metric.COST, Metric.TOKENS, Metric.TIME), f))
        for width, f in ((0.0, 1.0), (0.05, 1.05), (0.2, 1.3), (0.5, 3.0))
    ]
    seen = set()
    for seed, saving in ((1, 0.7), (2, 0.97), (3, 1.0)):
        truth = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=saving)}
        rows = rows_of(random.Random(seed), LARGE, truth)
        evaluation = evaluate(rows, plan_for(LARGE))
        verdicts = [_judge(evaluation, band)[0] for band in bands]
        wins = [verdict == "better" for verdict in verdicts]
        assert wins == sorted(wins, reverse=True)
        tokens = evaluation.evidence[0].bounds(Metric.TOKENS)
        assert tokens is not None
        assert wins[0] <= (tokens.upper() < 0)
        seen.update(verdicts)
    assert seen >= {"better", "undecided"}


def test_a_gain_inside_the_band_is_no_win() -> None:
    evaluation = evaluate(rows_of(random.Random(1), LARGE, SAVING), plan_for(LARGE))
    assert evaluation.of("lean").verdict == "better"
    loud = NoiseBand(success=0.1, ratios=dict.fromkeys(evaluation.noise.ratios, 1.6))
    verdict, codes = _judge(evaluation, loud)
    assert verdict == "undecided"
    assert "gain-inside-noise" in codes


def test_without_a_band_nothing_wins() -> None:
    rows = [r for r in rows_of(random.Random(1), LARGE, SAVING) if r.arm != "ours again"]
    result = evaluate(rows, plan_for(LARGE, noise=()))
    assert result.noise.success is None
    assert result.of("lean").verdict == "undecided"
    assert "ERR_STATS_NO_BAND" in [reason.code for reason in result.of("lean").reasons]


def test_a_band_with_a_hole_is_no_band() -> None:
    rows = rows_of(random.Random(1), LARGE, SAVING)
    gone = next(row for row in rows if row.arm == "ours again")
    result = evaluate([row for row in rows if row is not gone], plan_for(LARGE))
    assert result.noise.success is None
    assert [problem.code for problem in result.noise.problems] == ["ERR_STATS_PAIR_MISSING"]
    assert result.of("lean").verdict == "undecided"


def test_a_band_must_not_excuse_a_loss() -> None:
    """The bound supports the loss. A loud A/A run does not turn it into noise."""
    arms = {"ours": (0.96, 1.0), "ours again": (0.96, 1.0), "lean": (0.6, 0.5)}
    evaluation = evaluate(fixed_rows(LARGE, arms), plan_for(LARGE))
    assert evaluation.of("lean").verdict == "worse"
    loud = NoiseBand(success=0.9, ratios=dict.fromkeys(evaluation.noise.ratios, 9.0))
    assert _judge(evaluation, loud)[0] == "worse"


def test_the_widest_of_several_bands_counts() -> None:
    """Every arm may be run against itself. The louder one sets the band."""
    shape = (1,) * 36
    world = World(noise=0.1, taste=0.0)
    arms = {"ours": SAME, "ours again": SAME, "lean": Truth(ratio=0.7), "lean again": SAME}
    rows = rows_of(random.Random(5), shape, arms, world)
    three = {arm: truth for arm, truth in arms.items() if arm != "lean again"}
    one = evaluate(rows_of(random.Random(5), shape, three, world), plan_for(shape)).noise
    pairs = (("ours", "ours again"), ("lean", "lean again"))
    both = evaluate(rows, plan_for(shape, noise=pairs)).noise
    assert both.pairs == pairs
    wide, narrow = both.ratios[Metric.TOKENS], one.ratios[Metric.TOKENS]
    assert wide is not None and narrow is not None and wide > narrow


def test_an_unknown_value_leaves_a_hole_only_in_its_own_band() -> None:
    rows = rows_of(random.Random(1), OPEN_SUITE, SAVING)
    first = next(row for row in rows if row.arm == "ours again")
    rows = change(rows, {"attempt": first.attempt}, cost_usd=None)
    band = evaluate(rows, plan_for(OPEN_SUITE)).noise
    assert band.ratios[Metric.COST] is None
    assert band.ratios[Metric.TOKENS] == pytest.approx(band.ratios[Metric.TIME] or 0, rel=0.05)
    assert [problem.code for problem in band.problems] == ["ERR_STATS_UNKNOWN_VALUE"]
