"""§11.3 names what has to be measured. One row for each of these measures: where its number stands,
or that nobody has recorded it, and why (plan §11.3, §0.3)."""

from __future__ import annotations

from statistics import median

from harness_eval.report import markdown as md
from harness_protocol.brand_generated import COMMAND

from harness_experiments.final.accounting import number_text
from harness_experiments.final.compare import main_attempts
from harness_experiments.final.inputs import Inputs
from harness_experiments.final.pilots import WITH_TRIALS, counted
from harness_experiments.result import Result
from harness_experiments.summary import arm_numbers

NOT_RECORDED = "**not recorded**"
ACCOUNTING = "Accounting of every attempt"
# In the order of the plan. The test takes the names from the plan and compares.
MEASURES = (
    "solved at first try",
    "solved in the end",
    "cost",
    "fresh and cached input",
    "output",
    "turns",
    "tool errors",
    "wall time",
    "queue time",
    "time to first token",
    "peak memory",
    "human corrections",
    "false blocks",
)


def table(inputs: Inputs) -> str:
    found = dict(zip(MEASURES, _rows(inputs), strict=True))
    return md.table(
        ("Measure", "Where it stands", "Number, or why there is none"),
        [(name[0].upper() + name[1:], *cells) for name, cells in found.items()],
    )


def _rows(inputs: Inputs) -> list[tuple[str, str]]:
    replay = [result for _, result in inputs.experiments()]
    solved = [item for one in replay for item in one.attempts if item.outcome == "solved"]
    first = [item for item in solved if item.repairs == 0 and item.repeated == 0]
    attempts = sum(len(one.attempts) for one in replay)
    record = [item for run in inputs.record.runs for item in run.attempts]
    record_solved = sum(item.outcome == "solved" for item in record)
    trials = [(name, counted(inputs.pilots[name])) for name in WITH_TRIALS if name in inputs.pilots]
    pilot = "".join(
        f"; {name.upper()}: {number_text(ends['solved'])} of {number_text(ends.total())}"
        for name, ends in trials
    )
    walls = [item.wall_ms for item in main_attempts(inputs.record) if item.wall_ms is not None]
    return [
        (
            "E1 to E5",
            f"{number_text(len(first))} of the {number_text(len(solved))} solved attempts needed "
            "no repair and no repeated request. The other results keep only the end",
        ),
        (
            ACCOUNTING,
            f"E1 to E5: {number_text(len(solved))} of {number_text(attempts)}{pilot}; Arena "
            f"record: {number_text(record_solved)} of {number_text(len(record))}",
        ),
        (
            ACCOUNTING,
            "for each arm, with made-up prices. The played models of E6 and G1 cost nothing",
        ),
        (
            ACCOUNTING,
            "for each arm, each kind for itself. E6 and G1 keep one number for each trial",
        ),
        (ACCOUNTING, "written tokens, for each arm. E6 and G1 keep one number for each trial"),
        (ACCOUNTING, "answers of the model, for each arm of E1 to E5. A script has no turns"),
        (
            NOT_RECORDED,
            "the stored results count the calls of tools and not how each one ended",
        ),
        (
            ACCOUNTING,
            "the middle attempt of each arm of E1 to E5. The middle attempt of the Arena record "
            f"took {number_text(median(walls))} ms"
            if walls
            else md.UNKNOWN,
        ),
        _queue(replay),
        (
            NOT_RECORDED,
            f"a played model gives its answer whole. For a real one `{COMMAND} bench model` "
            "measures it, and that result stays with its owner",
        ),
        _memory(replay),
        (NOT_RECORDED, "nobody sits beside a replay, so there is nobody who corrects it"),
        _blocks(replay),
    ]


def _with(replay: list[Result], special: str) -> list[tuple[Result, str]]:
    """Each arm of the experiments that count this number."""
    return [(one, arm) for one in replay if special in one.settings["specials"] for arm in one.arms]


def _each(found: list[tuple[Result, str]], special: str, unit: str) -> str:
    """The number of each arm that is no second run of the baseline."""
    parts = []
    for one, arm in found:
        if arm in one.role("noise"):
            continue
        value = arm_numbers(one, arm)["specials"][special]
        parts.append(f"{one.id.upper()} `{arm}` {md.amount(value)}{unit}")
    return ", ".join(parts)


def _queue(replay: list[Result]) -> tuple[str, str]:
    found = _with(replay, "line_p95_ms")
    if not found:
        return NOT_RECORDED, "no experiment has counted it"
    return "docs/EXPERIMENTS.md", (
        f"in the line of the model, at p95: {_each(found, 'line_p95_ms', ' ms')}. The others have "
        "one agent at a time, so nobody waits"
    )


def _memory(replay: list[Result]) -> tuple[str, str]:
    found = _with(replay, "memory_mb")
    if not found:
        return NOT_RECORDED, "no experiment has counted it"
    return "docs/EXPERIMENTS.md", (
        f"middle attempt: {_each(found, 'memory_mb', ' MB')}. The others do not count it"
    )


def _blocks(replay: list[Result]) -> tuple[str, str]:
    found = _with(replay, "false_blocks")
    if not found:
        return NOT_RECORDED, "no experiment has counted it"
    return "docs/EXPERIMENTS.md", (
        f"asked back although the task was clear: {_each(found, 'false_blocks', ' times')}. Only "
        "E1 is about asking back"
    )
