"""The comparisons with their bounds, the noise band, Greek against English, and what a whole trial
cost (plan §11.3, §11.4, H8, H11). Everything is read from the inputs; no result is typed here."""

from __future__ import annotations

from collections.abc import Callable, Sequence

from harness_eval.report import markdown as md
from harness_eval.report.experiment import ARMS, CANDIDATES
from harness_eval.report.recorded import MAIN as RECORD_MAIN
from harness_eval.report.recorded import Record, RecordedAttempt
from harness_eval.stats import Claim, Comparison, Effect, Metric, NoiseBand

from harness_experiments.final.accounting import all_in, money_text, number_text, per_success
from harness_experiments.final.greek import Twins, shares, twins
from harness_experiments.final.inputs import Inputs
from harness_experiments.result import WORDS
from harness_experiments.summary import arm_numbers

SHOWN = (Metric.TOKENS, Metric.COST, Metric.TIME)
NOTHING_AGAINST = "nothing stands against it"


def comparisons(inputs: Inputs) -> str:
    """Each candidate with its estimate, its two one-sided bounds, its pairs and the first of the
    judge's reasons. The pages that are named below the table have every reason."""
    columns = (
        "From",
        "Candidate",
        "Verdict",
        "Solved, points",
        "Tokens per solved task",
        "Cost per solved task",
        "Time per solved task",
        "Pairs",
        "Families",
        "Wins, losses, ties",
        "First reason",
    )
    rows = [
        (
            name.upper(),
            f"`{candidate}`",
            result.verdict(candidate)[0],
            *_numbers(None if result.evaluation is None else result.evaluation.of(candidate)),
            first_reason(result.verdict(candidate)[1]),
        )
        for name, result in inputs.experiments()
        for candidate in result.role("candidate")
    ]
    for candidate in CANDIDATES:
        found = inputs.record.result.of(candidate)
        reasons = [reason.text for reason in found.reasons]
        rows.append(
            (
                "Arena",
                f"`{candidate}`",
                WORDS[found.verdict],
                *_numbers(found),
                first_reason(reasons),
            )
        )
    return md.table(columns, rows)


def first_reason(reasons: Sequence[str]) -> str:
    """The first reason, and how many there are."""
    if not reasons:
        return NOTHING_AGAINST
    more = f" (the first of {len(reasons)})" if len(reasons) > 1 else ""
    return f"{reasons[0]}{more}"


def _numbers(found: Comparison | None) -> tuple[str, ...]:
    if found is None:
        return (md.UNKNOWN,) * 7
    return (
        _effect(found.success, md.points),
        *(_effect(found.ratios[metric].per_solved, md.ratio) for metric in SHOWN),
        number_text(found.pairs),
        number_text(found.families),
        f"{found.wins}, {found.losses}, {found.ties}",
    )


def _effect(effect: Effect | None, show: Callable[[float | None], str]) -> str:
    """Estimate, lower and upper bound in one cell; unknown when the effect is missing."""
    if effect is None:
        return md.UNKNOWN
    estimate, lower, upper = md.effect(effect, show)
    return f"{estimate} ({lower} to {upper})"


def noise(inputs: Inputs) -> str:
    """How far one arm differs from itself."""
    columns = ("From", "Solved, points", "Tokens, factor", "Cost, factor", "Time, factor")
    rows = [
        (name.upper(), *_band(None if result.evaluation is None else result.evaluation.noise))
        for name, result in inputs.experiments()
    ]
    rows.append(("Arena", *_band(inputs.record.result.noise)))
    return md.table(columns, rows)


def _band(found: NoiseBand | None) -> tuple[str, ...]:
    if found is None:
        return (md.UNKNOWN,) * 4
    return (md.width(found.success), *(md.ratio(found.ratios.get(metric)) for metric in SHOWN))


def greek(inputs: Inputs) -> str:
    """Greek tasks against their English twins, arm by arm, over the attempts of the main run.
    A source without a pair of twins is named below, and its Greek tasks are not compared."""
    columns = ("From", "Arm", "Twins", "Greek solved", "English solved", "Gap, points")
    rows: list[tuple[str, ...]] = []
    couples: list[str] = []
    without: list[str] = []
    for name, result in inputs.experiments():
        pairs = twins(result.protocol["tasks"])
        if not pairs:
            without.append(name.upper())
            continue
        couples.append(f"{name.upper()}: {_couples(pairs)}")
        for arm in result.arms:
            marks = [(item.task, item.outcome == "solved") for item in result.of(arm)]
            rows.append(_greek_row(name.upper(), arm, pairs, marks))
    pairs = twins(sorted({item.task for item in main_attempts(inputs.record)}))
    couples.append(f"Arena, whose arms are scripts and not this harness: {_couples(pairs)}")
    for arm in ARMS:
        marks = [
            (item.task, item.outcome == "solved")
            for item in main_attempts(inputs.record)
            if item.arm == arm
        ]
        rows.append(_greek_row("Arena", arm, pairs, marks))
    if without:
        couples.append(
            f"{', '.join(without)}: Greek tasks without an English twin, so nothing is compared"
        )
    return f"{md.table(columns, rows)}\n\n{md.bullets(couples)}"


def _couples(pairs: Sequence[Twins]) -> str:
    return ", ".join(f"`{greek_task}` and `{english}`" for greek_task, english in pairs)


def _greek_row(
    source: str, arm: str, pairs: Sequence[Twins], marks: list[tuple[str, bool]]
) -> tuple[str, ...]:
    found = shares(pairs, marks)
    head = (source, f"`{arm}`", number_text(len(pairs)))
    if found is None:
        return (*head, md.UNKNOWN, md.UNKNOWN, md.UNKNOWN)
    greek_share, english_share = found
    gap = 100 * (greek_share - english_share)
    return (*head, f"{100 * greek_share:.1f}%", f"{100 * english_share:.1f}%", f"{gap:+.1f}")


def main_attempts(record: Record) -> list[RecordedAttempt]:
    return [item for run in record.part(RECORD_MAIN) for item in run.attempts]


def trial(inputs: Inputs) -> str:
    """H11 items 4 to 6 for each candidate, and the all-in money of H8."""
    columns = (
        "From",
        "Candidate",
        "Tasks",
        "Repetitions",
        "Families",
        "Pairs",
        "What it can show",
        "Its attempts ($)",
        "Its share of the evaluation ($)",
        "Made before it ($)",
        "All-in ($)",
        "All-in per solved task ($)",
    )
    rows = []
    for name, result in inputs.experiments():
        for candidate in result.role("candidate"):
            found = None if result.evaluation is None else result.evaluation.of(candidate)
            bill = all_in(result, candidate)
            solved = int(arm_numbers(result, candidate)["solved"])
            rows.append(
                (
                    name.upper(),
                    f"`{candidate}`",
                    number_text(len(result.protocol["tasks"])),
                    number_text(result.protocol["repetitions"]),
                    md.UNKNOWN if found is None else number_text(found.families),
                    md.UNKNOWN if found is None else number_text(found.pairs),
                    _reach(found),
                    money_text(bill.attempts),
                    money_text(bill.evaluation),
                    money_text(bill.preparation),
                    money_text(bill.total),
                    money_text(per_success(bill.total, solved)),
                )
            )
    return md.table(columns, rows)


def _reach(found: Comparison | None) -> str:
    """Too few families or pairs for the claim of a promotion means: exploration only."""
    if found is None:
        return "unknown: no evaluation"
    short = found.families < found.families_at_least or found.pairs < Claim.PROMOTION.pairs
    return "exploration only: too few pairs or families" if short else "enough pairs and families"
