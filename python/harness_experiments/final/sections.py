"""The tables of the final report that come from the attempts: accounting, comparisons with their
bounds and noise band, the experiments of §11.6, the scenarios of §11.5, Greek against English, and
the trial protocol of H11 with the all-in cost of H8. Everything is read from the inputs; nothing is
typed here."""

from __future__ import annotations

from collections.abc import Callable

from harness_eval.report import markdown as md
from harness_eval.report.experiment import ARMS, CANDIDATES
from harness_eval.report.recorded import Record
from harness_eval.stats import Claim, Comparison, Effect, Metric
from harness_eval.stats.plan import RATIOS

from harness_experiments.final.accounting import (
    money_text,
    number_text,
    success_cost_text,
    total,
)
from harness_experiments.final.greek import shares, twins
from harness_experiments.final.inputs import Inputs
from harness_experiments.result import MAIN, Result
from harness_experiments.summary import arm_numbers, overhead

PENDING_NOTE = "not run yet"
WORD_FOR = {"better": "win", "worse": "no win", "undecided": "undecided"}


def accounting(inputs: Inputs) -> str:
    """Every attempt of every stored result, arm by arm, with its money kept apart."""
    parts = [_result_accounting(item, result) for item, result in _results(inputs)]
    if inputs.record is not None:
        parts.append(_arena_accounting(inputs.record))
    return "\n\n".join(parts)


def _results(inputs: Inputs) -> list[tuple[str, Result]]:
    return [
        (item.id, inputs.results[item.id])
        for item in inputs.registry.results
        if item.id in inputs.results
    ]


def _result_accounting(name: str, result: Result) -> str:
    main = sum(item.part == MAIN for item in result.attempts)
    earlier = len(result.attempts) - main
    head = (
        f"### {name.upper()}: {len(result.attempts)} attempts counted "
        f"({main} in the main run, {earlier} in the earlier run)"
    )
    columns = (
        "Arm",
        "Attempts",
        "Solved",
        "Not solved",
        "Fresh tokens",
        "Cached tokens",
        "Written tokens",
        "Money, made up ($)",
        "Calls of tools",
        "Answers of the model",
        "Cost per verified success",
    )
    rows = []
    for arm in result.arms:
        found = arm_numbers(result, arm)
        money = found["usd"]
        rows.append(
            (
                f"`{arm}`",
                number_text(found["attempts"]),
                number_text(found["solved"]),
                number_text(found["attempts"] - found["solved"]),
                number_text(found["fresh_tokens"]),
                number_text(found["cached_tokens"]),
                number_text(found["output_tokens"]),
                money_text(money),
                number_text(found["calls"]),
                number_text(found["turns"]),
                success_cost_text(money, found["solved"]),
            )
        )
    return f"{head}\n\n{md.table(columns, rows)}"


def _arena_accounting(record: Record) -> str:
    main = [(run, item) for run in record.runs if run.part == "main" for item in run.attempts]
    earlier = [item for run in record.runs if run.part == "earlier" for item in run.attempts]
    per_suite = {
        run.suite: sum(1 for item in run.attempts) for run in record.runs if run.part == "main"
    }
    head = (
        f"### Arena record: {len(main) + len(earlier)} attempts counted "
        f"({len(main)} in the main run: "
        + ", ".join(f"{count} on `{suite}`" for suite, count in sorted(per_suite.items()))
        + f"; {len(earlier)} in the earlier run)"
    )
    columns = (
        "Arm",
        "Attempts",
        "Solved",
        "Not solved",
        "Fresh tokens",
        "Cached tokens",
        "Written tokens",
        "Money, scripted prices ($)",
        "Cost per verified success",
    )
    rows = []
    for arm in ARMS:
        items = [item for _, item in main if item.arm == arm]
        solved = sum(item.outcome == "solved" for item in items)
        money = total(item.cost_usd for item in items)
        rows.append(
            (
                f"`{arm}`",
                number_text(len(items)),
                number_text(solved),
                number_text(len(items) - solved),
                number_text(total(item.input_uncached_tokens for item in items)),
                number_text(total(item.input_cached_tokens for item in items)),
                number_text(total(item.output_tokens for item in items)),
                money_text(money),
                success_cost_text(money, solved),
            )
        )
    return f"{head}\n\n{md.table(columns, rows)}"


def comparisons(inputs: Inputs) -> str:
    """Each candidate with its estimate, its two one-sided bounds, its pairs and its reasons."""
    columns = (
        "Experiment",
        "Candidate",
        "Verdict",
        "Solved, points",
        "Tokens per solved task",
        "Cost per solved task",
        "Time per solved task",
        "Pairs",
        "Families",
        "Wins, losses, ties",
        "Why",
    )
    rows: list[tuple[str, ...]] = []
    for item, result in _results(inputs):
        for candidate in result.role("candidate"):
            rows.append(_experiment_row(item, result, candidate))
    if inputs.record is not None:
        arena = inputs.record.result
        for candidate in CANDIDATES:
            rows.append(_arena_row(arena.of(candidate), candidate))
    return md.table(columns, rows)


def _experiment_row(name: str, result: Result, candidate: str) -> tuple[str, ...]:
    word, reasons = result.verdict(candidate)
    why = "; ".join(reasons) or "nothing stands against it"
    found = None if result.evaluation is None else result.evaluation.of(candidate)
    if found is None:
        unknown = md.UNKNOWN
        return (
            name.upper(),
            f"`{candidate}`",
            word,
            unknown,
            unknown,
            unknown,
            unknown,
            unknown,
            unknown,
            unknown,
            why,
        )
    ratios = [_effect_text(found.ratios[metric].per_solved, md.ratio) for metric in RATIOS]
    return (
        name.upper(),
        f"`{candidate}`",
        word,
        _effect_text(found.success, md.points),
        ratios[1],
        ratios[0],
        ratios[2],
        number_text(found.pairs),
        number_text(found.families),
        f"{found.wins}, {found.losses}, {found.ties}",
        why,
    )


def _arena_row(found: Comparison, candidate: str) -> tuple[str, ...]:
    word = WORD_FOR[found.verdict]
    why = "; ".join(reason.text for reason in found.reasons) or "nothing stands against it"
    ratios = [_effect_text(found.ratios[metric].per_solved, md.ratio) for metric in RATIOS]
    return (
        "Arena",
        f"`{candidate}`",
        word,
        _effect_text(found.success, md.points),
        ratios[1],
        ratios[0],
        ratios[2],
        number_text(found.pairs),
        number_text(found.families),
        f"{found.wins}, {found.losses}, {found.ties}",
        why,
    )


def _effect_text(effect: Effect | None, show: Callable[[float | None], str]) -> str:
    """Estimate, lower and upper bound in one cell; unknown when the effect is missing."""
    if effect is None:
        return md.UNKNOWN
    estimate, lower, upper = md.effect(effect, show)
    return f"{estimate} ({lower} to {upper})"


def noise(inputs: Inputs) -> str:
    """How far one arm differs from itself. A gain counts only when it is larger than this."""
    columns = ("Source", "Solved, points", "Cost, factor", "Tokens, factor", "Time, factor")
    rows: list[tuple[str, ...]] = []
    for item, result in _results(inputs):
        if result.evaluation is None:
            rows.append((item.upper(), md.UNKNOWN, md.UNKNOWN, md.UNKNOWN, md.UNKNOWN))
            continue
        band = result.evaluation.noise
        rows.append(
            (
                item.upper(),
                md.width(band.success) if band.success is not None else md.UNKNOWN,
                *(
                    md.ratio(band.ratios.get(metric))
                    for metric in (Metric.COST, Metric.TOKENS, Metric.TIME)
                ),
            )
        )
    if inputs.record is not None:
        band = inputs.record.result.noise
        rows.append(
            (
                "Arena",
                md.width(band.success) if band.success is not None else md.UNKNOWN,
                *(
                    md.ratio(band.ratios.get(metric))
                    for metric in (Metric.COST, Metric.TOKENS, Metric.TIME)
                ),
            )
        )
    return md.table(columns, rows)


def experiments(inputs: Inputs) -> str:
    """§11.6: each experiment with what differs and how it is judged, or not run yet."""
    columns = ("Experiment", "What differs", "Main measure", "State", "Verdicts")
    rows: list[tuple[str, ...]] = []
    for item in inputs.registry.results:
        if not item.id.startswith("e"):
            continue
        if item.id not in inputs.results:
            rows.append((item.id.upper(), md.UNKNOWN, md.UNKNOWN, PENDING_NOTE, md.UNKNOWN))
            continue
        result = inputs.results[item.id]
        verdicts = "; ".join(
            f"`{name}`: {result.verdict(name)[0]}" for name in result.role("candidate")
        )
        rows.append(
            (
                item.id.upper(),
                result.settings["change"],
                result.settings["measure"]["primary"],
                "run on replay",
                verdicts,
            )
        )
    return md.table(columns, rows)


def scenarios(inputs: Inputs) -> str:
    """§11.5: every mandatory scenario, with the suite that is meant to hold it."""
    columns = ("Scenario", "Milestone", "What", "Suite", "State")
    rows = []
    for item in inputs.registry.scenarios:
        if item.suite is None:
            state = "not run yet (no suite file names it yet)"
        elif item.suite in inputs.suites:
            found = inputs.suites[item.suite]
            state = f"present, not read yet (`{found.sha256}`)"
        else:
            state = PENDING_NOTE
        suite = "none named" if item.suite is None else f"`{item.suite}`"
        rows.append((item.id, item.milestone, item.what, suite, state))
    return md.table(columns, rows)


def greek(inputs: Inputs) -> str:
    """Greek tasks against their English twins, arm by arm, over the attempts of the main run."""
    columns = ("Source", "Arm", "Pairs", "Greek solved", "English solved", "Gap, points")
    rows: list[tuple[str, ...]] = []
    pair_lists: list[str] = []
    for item, result in _results(inputs):
        pairs = twins(result.protocol["tasks"])
        pair_lists.append(
            f"{item.upper()}: " + (", ".join(f"`{g}` / `{e}`" for g, e in pairs) or "none")
        )
        for arm in result.arms:
            items = result.of(arm)
            rows.append(
                _greek_row(
                    item.upper(), arm, pairs, [(i.task, i.outcome == "solved") for i in items]
                )
            )
    if inputs.record is not None:
        for arm in ARMS:
            attempts = [
                item
                for run in inputs.record.runs
                if run.part == "main"
                for item in run.attempts
                if item.arm == arm
            ]
            pairs = twins({item.task for item in attempts})
            marks = [(item.task, item.outcome == "solved") for item in attempts]
            rows.append(_greek_row("Arena (scripts, not the harness)", arm, pairs, marks))
    return f"{md.table(columns, rows)}\n\n" + md.bullets(pair_lists)


def _greek_row(
    source: str, arm: str, pairs: list[tuple[str, str]], marks: list[tuple[str, bool]]
) -> tuple[str, ...]:
    found = shares(pairs, marks)
    if found is None:
        return (source, f"`{arm}`", number_text(len(pairs)), md.UNKNOWN, md.UNKNOWN, md.UNKNOWN)
    greek_share, english_share = found
    gap = 100 * (greek_share - english_share)
    return (
        source,
        f"`{arm}`",
        number_text(len(pairs)),
        f"{100 * greek_share:.1f}%",
        f"{100 * english_share:.1f}%",
        f"{gap:+.1f}",
    )


def trial(inputs: Inputs) -> str:
    """H11 items 4 to 6 for each candidate, and the H8 all-in money of each arm."""
    columns = (
        "Experiment",
        "Candidate",
        "Unique tasks",
        "Repetitions",
        "Families",
        "Pairs",
        "Reading",
        "Money of the attempts ($)",
        "Money of the earlier run ($)",
        "All-in ($)",
    )
    rows: list[tuple[str, ...]] = []
    for item, result in _results(inputs):
        earlier = overhead(result)["earlier_usd"]
        for candidate in result.role("candidate"):
            found = None if result.evaluation is None else result.evaluation.of(candidate)
            tasks = number_text(len(result.protocol["tasks"]))
            repetitions = number_text(result.protocol["repetitions"])
            reading = _reading(found)
            money = arm_numbers(result, candidate)["usd"]
            all_in = total([money, earlier])
            rows.append(
                (
                    item.upper(),
                    f"`{candidate}`",
                    tasks,
                    repetitions,
                    md.UNKNOWN if found is None else number_text(found.families),
                    md.UNKNOWN if found is None else number_text(found.pairs),
                    reading,
                    money_text(money),
                    money_text(earlier),
                    money_text(all_in),
                )
            )
    note = (
        "The all-in money is the money of the attempts and of the earlier run, both made up. "
        "Indexing and background work are not recorded in these results, so they are not in it."
    )
    return f"{md.table(columns, rows)}\n\n{note}"


def _reading(found: Comparison | None) -> str:
    """Too few families or pairs for a promotion claim means: exploration only."""
    if found is None:
        return "unknown: no evaluation"
    short = found.families < found.families_at_least or found.pairs < Claim.PROMOTION.pairs
    return "exploration only: too few pairs or families" if short else "enough pairs and families"


def splits(inputs: Inputs) -> str:
    """§11.2: which split each stored number comes from, and which ones are outside the checkout."""
    columns = ("Split", "Where", "Used by this page", "State")
    rows: list[tuple[str, ...]] = []
    if inputs.record is not None:
        for name, where in (("dev", "evals/dev"), ("frozen", "evals/frozen")):
            digest = inputs.record.suites[name].sha256
            rows.append(
                (
                    "Development" if name == "dev" else "Public frozen regression",
                    f"`{where}`",
                    f"Arena record, digest `{digest}`",
                    "run on replay",
                )
            )
    rows.append(
        ("Private validation", "outside the checkout", "no", "pending: outside the checkout")
    )
    rows.append(
        ("Sealed confirmation", "outside the checkout", "no", "pending: outside the checkout")
    )
    return md.table(columns, rows)
