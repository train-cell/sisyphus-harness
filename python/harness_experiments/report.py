"""The report of the experiments: `docs/EXPERIMENTS.md`, computed from the stored results and from
nothing else. Nobody writes into it by hand, and `--check` finds it when somebody did."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena.journal import write_atomically
from harness_eval.report import markdown
from harness_eval.stats.plan import RATIOS

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.measures import WORDS
from harness_experiments.result import RESULT_FILE, STATUS, Result, load, result_digest, save
from harness_experiments.summary import arm_numbers, left_out, overhead, task_numbers


@dataclass(frozen=True)
class Shelf:
    """Where the report lies, and the results from which it is made."""

    report: Path = ROOT / "docs" / "EXPERIMENTS.md"
    recorded: Path = ROOT / "evals" / "experiments" / "recorded"

    @classmethod
    def below(cls, folder: Path) -> Shelf:
        return cls(folder / "EXPERIMENTS.md", folder / "recorded")


UNKNOWN = markdown.UNKNOWN
#: E6 is no comparison of two arms. The pilot stores it here and makes a page of its own from it.
PILOT = "e6.json"
HEAD = f"""# Experiments

This page is made by `python -m harness_experiments report` from the results in
`evals/experiments/recorded/`. Do not change it by hand.

**Status: `{STATUS}`.** The models in these runs are played: a recording says what they
answer, and their prices and their speed are made up. The harness, its kernel, its sandbox and its
tools are the real ones, and the Arena of the evaluation judges. So this page shows that the
experiments run from the registration to the verdict, and what the harness does with the same
answers in each arm. It says nothing about any model, and no default of the program follows from it.
For that the same settings need a run with a real model. A person starts one at a terminal and with
a budget: `eval experiment NAME --model PROVIDER/MODEL` (`evals/experiments/README.md`). Its numbers
stay with that person, and none of them is here.

An experiment without a winner is a valid result, and the baseline stays."""


def render(results: Sequence[Result]) -> str:
    parts = [HEAD, _overview(results), *(_experiment(result) for result in results)]
    return "\n\n".join(parts) + "\n"


def _overview(results: Sequence[Result]) -> str:
    rows = [
        (result.id.upper(), result.settings["title"], name, result.verdict(name)[0])
        for result in results
        for name in result.role("candidate")
    ]
    return "## Verdicts\n\n" + markdown.table(
        ("Experiment", "Question", "Candidate", "Verdict"), rows
    )


def _experiment(result: Result) -> str:
    settings = result.settings
    measure = settings["measure"]
    arms = [arm_numbers(result, name) for name in result.arms]
    parts = [
        f"## {result.id.upper()} · {settings['title']}",
        f"**Question.** {settings['question']}",
        f"**Hypothesis.** {settings['hypothesis']}",
        f"**What differs.** {settings['change']} **What is the same.** {settings['same']}",
        f"**Main measure.** {measure['primary']}. **A win.** {settings['win']}",
        f"**When it ends.** {settings['stop_rule']}",
        markdown.bullets(f"`{arm['arm']}`: {arm['what']}" for arm in arms),
        _registered(result),
        "### What the arms used",
        _numbers(arms),
        "### Each task",
        _tasks(result, [arm["arm"] for arm in arms]),
    ]
    if settings["specials"]:
        parts += ["### What this experiment counts", _specials(result, arms)]
    parts += ["### Verdict", *(_verdict(result, name) for name in result.role("candidate"))]
    parts += [_noise(result), "### Cost of the experiment itself", _overhead(result)]
    parts += ["### Left out and ended early", _left_out(result)]
    parts += ["### What it cannot say", markdown.bullets(settings["cannot_say"])]
    return "\n\n".join(parts)


def _registered(result: Result) -> str:
    protocol = result.protocol
    look = " This was a quick look with one task." if protocol["is_quick"] else ""
    return (
        f"Registered {result.registered_utc} as `{result.registration_sha256[:16]}`, before the "
        f"first attempt at {result.runs[0].started_utc}. {len(protocol['tasks'])} tasks, "
        f"{_times(protocol['repetitions'])} with each arm, in mixed order with the seed "
        f"{protocol['order_seed']}. The baseline alone ran first, with "
        f"{_times(protocol['earlier_repetitions'])}. The digest of the result is "
        f"`{result_digest(result)[:16]}`.{look}"
    )


def _times(count: int) -> str:
    return f"{count} repetition{'' if count == 1 else 's'}"


def _count(value: float | None) -> str:
    return UNKNOWN if value is None else f"{value:,.0f}"


def _seconds(value: float | None) -> str:
    return UNKNOWN if value is None else f"{value / 1000:,.1f}"


def _numbers(arms: Sequence[Mapping[str, Any]]) -> str:
    head = ["", *(f"`{arm['arm']}`" for arm in arms)]
    lines: list[tuple[str, Callable[[Mapping[str, Any]], str]]] = [
        ("solved", lambda arm: f"{arm['solved']} of {arm['attempts']}"),
        ("ran out of time", lambda arm: _count(arm["timed_out"])),
        ("time of the program, middle, s", lambda arm: _seconds(arm["program_ms_middle"])),
        ("fresh tokens", lambda arm: _count(arm["fresh_tokens"])),
        ("cached tokens", lambda arm: _count(arm["cached_tokens"])),
        ("written tokens", lambda arm: _count(arm["output_tokens"])),
        ("money, made up, $", lambda arm: markdown.usd(arm["usd"])),
        ("answers of the model", lambda arm: _count(arm["turns"])),
        ("calls of tools", lambda arm: _count(arm["calls"])),
        ("requests sent again", lambda arm: _count(arm["repeated"])),
        ("rounds of repair", lambda arm: _count(arm["repairs"])),
        ("helpers", lambda arm: _count(arm["helpers"])),
        ("time around the program, s", lambda arm: _seconds(arm["around_ms"])),
    ]
    return markdown.table(head, [[name, *(show(arm) for arm in arms)] for name, show in lines])


def _tasks(result: Result, arms: Sequence[str]) -> str:
    def cell(arm: str, task: str) -> str:
        found = task_numbers(result, arm, task)
        solved = f"{_count(found['solved'])} of {_count(found['attempts'])}"
        return f"{solved} · {_count(found['tokens'])} · {_count(found['calls'])}"

    rows = [[f"`{task}`", *(cell(arm, task) for arm in arms)] for task in result.protocol["tasks"]]
    head = ["solved · tokens · calls of tools", *(f"`{arm}`" for arm in arms)]
    note = "Tokens and calls are the ones of the middle attempt."
    return f"{markdown.table(head, rows)}\n\n{note}"


def _specials(result: Result, arms: Sequence[Mapping[str, Any]]) -> str:
    head = ["", *(f"`{arm['arm']}`" for arm in arms)]
    rows = [
        [WORDS[name], *(markdown.amount(arm["specials"][name]) for arm in arms)]
        for name in result.settings["specials"]
    ]
    return markdown.table(head, rows)


def _verdict(result: Result, candidate: str) -> str:
    word, reasons = result.verdict(candidate)
    lines = [
        f"**`{candidate}`: {word}.** The baseline stays."
        if word != "win"
        else f"**`{candidate}`: {word}.**"
    ]
    if result.evaluation is not None:
        found = result.evaluation.of(candidate)
        rows = [("solved, difference in points", *markdown.effect(found.success, markdown.points))]
        rows += [
            (
                f"{metric.value} for each solved task, ratio",
                *markdown.effect(found.ratios[metric].per_solved, markdown.ratio),
            )
            for metric in RATIOS
        ]
        lines.append(markdown.table(("", "estimate", "at least", "at most"), rows))
        lines.append(
            f"{found.pairs} pairs of {found.tasks} tasks in {found.families} families: solved "
            f"more often in {found.wins}, less often in {found.losses}, as often in {found.ties}."
        )
        reasons = (*reasons, *(remark.text for remark in found.remarks))
    lines.append("Why:\n\n" + markdown.bullets(reasons or ("nothing stands against it",)))
    return "\n\n".join(lines)


def _noise(result: Result) -> str:
    if result.evaluation is None:
        return "The noise is unknown."
    band = result.evaluation.noise
    if band.success is None and all(band.ratios.get(metric) is None for metric in RATIOS):
        return "So few families of tasks cannot show how far the baseline differs from itself."
    factors = ", ".join(
        f"{metric.value} by a factor up to {markdown.ratio(band.ratios.get(metric))}"
        for metric in RATIOS
    )
    return (
        f"The baseline against itself: {factors}, and solved tasks by up to "
        f"{markdown.width(band.success)} points. Only a gain that is larger than this counts."
    )


def _overhead(result: Result) -> str:
    cost = overhead(result)
    lines = [
        f"{_seconds(cost['elapsed_ms'])} s from the first attempt to the last, and "
        f"{_seconds(cost['program_ms'])} s of it is the program itself",
        f"{_seconds(cost['around_ms'])} s around it: kernels, played servers, settings, and what "
        "an attempt measures beside its task",
        f"{_seconds(cost['arena_ms'])} s for the Arena: copies of the tasks, watching, graders",
        f"{cost['earlier_attempts']} attempts of the earlier run, for the usual values of each "
        f"task: ${markdown.usd(cost['earlier_usd'])}, made up",
    ]
    if result.preparation is not None:
        made = result.preparation
        lines.append(
            f"{made['runs']} runs before it for {made['what']}: "
            f"${markdown.usd(made['usd'])}, made up, in {_seconds(made['elapsed_ms'])} s"
        )
    return markdown.bullets(lines)


def _left_out(result: Result) -> str:
    planned = [f"left out by the settings: {text}" for text in result.settings["excluded"]]
    ended = [
        f"`{item['arm']}` on `{item['task']}`, {item['part']} run, repetition "
        f"{item['repetition'] + 1}: {item['why']}. It counts as "
        f"{'a failure' if item['counts_as_failure'] else 'no result'}"
        for item in left_out(result)
    ]
    return markdown.bullets([*planned, *ended] or ["nothing"])


def store(source: Path, shelf: Shelf) -> None:
    """Keep the results of a run of all experiments for the report."""
    results = [load(path) for path in sorted(source.glob(f"e*/{RESULT_FILE}"))]
    if not results:
        raise ExperimentError("ERR_EXPERIMENT_RECORD", "this folder has no result")
    for result in results:
        if result.is_live:
            asked = " and ".join(str(model["name"]) for model in result.protocol["live"]["models"])
            raise ExperimentError(
                "ERR_EXPERIMENT_RECORD",
                f"{result.id} was done by {asked}, and this page is about played models. Its "
                f"numbers stand in {RESULT_FILE}",
            )
    quick = [result.id for result in results if result.protocol["is_quick"]]
    if quick:
        raise ExperimentError(
            "ERR_EXPERIMENT_RECORD", f"a quick look is no result to report: {', '.join(quick)}"
        )
    for result in results:
        save(result, shelf.recorded / f"{result.id}.json")


def write_report(shelf: Shelf) -> Path:
    """Write the report from what is stored, and from nothing else."""
    results = _stored(shelf)
    if not results:
        raise ExperimentError("ERR_EXPERIMENT_RECORD", "no result is stored for a report")
    write_atomically(shelf.report, render(results))
    return shelf.report


def _stored(shelf: Shelf) -> list[Result]:
    found = sorted(shelf.recorded.glob("e*.json"))
    return [load(path) for path in found if path.name != PILOT]


def check_report(shelf: Shelf) -> str | None:
    """What is wrong with the report, or None."""
    results = _stored(shelf)
    if not results or not shelf.report.is_file():
        return "there is no report, or no result for it"
    if shelf.report.read_text(encoding="utf-8") != render(results):
        return "the report is not the one of the stored results"
    return None
