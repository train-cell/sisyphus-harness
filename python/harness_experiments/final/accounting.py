"""Every attempt is counted once, and a number that nobody counted is unknown, never zero (plan
§11.3, H8). A cost per verified success is undefined when there is no success, and the page says
so with the totals."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass

from harness_eval.report import markdown as md
from harness_eval.report.experiment import ARMS, BASELINE
from harness_eval.report.recorded import EARLIER as RECORD_EARLIER
from harness_eval.report.recorded import MAIN as RECORD_MAIN
from harness_eval.report.recorded import Record

from harness_experiments.final.errors import FinalError
from harness_experiments.result import EARLIER, MAIN, Result
from harness_experiments.summary import arm_numbers, overhead

UNKNOWN = "unknown"
UNDEFINED = "undefined"
# How an attempt can end, in the order of the columns.
ENDS = ("solved", "failed", "timeout", "crashed")
END_COLUMNS = ("Solved", "Failed", "Timed out", "Crashed")
Key = tuple[str, str, str]


def check_result_counts(result: Result) -> None:
    """Each arm of the main run has its repetitions on each task, and the earlier run has its own
    repetitions for the baseline alone. Anything else is refused."""
    tasks = list(result.protocol["tasks"])
    expected: Counter[Key] = Counter()
    for arm in result.arms:
        for task in tasks:
            expected[(MAIN, arm, task)] = int(result.protocol["repetitions"])
    for arm in result.role("baseline"):
        for task in tasks:
            expected[(EARLIER, arm, task)] = int(result.protocol["earlier_repetitions"])
    counted = Counter((item.part, item.arm, item.task) for item in result.attempts)
    _compare(result.id, counted, expected)


def check_record_counts(record: Record) -> None:
    """The same rule for the record of the Arena: every run has its repetitions on each of its
    tasks, for each arm of its part."""
    for run in record.runs:
        tasks = [fact.task for fact in record.suites[run.suite].tasks]
        arms = ARMS if run.part == RECORD_MAIN else (BASELINE,)
        expected: Counter[Key] = Counter(
            {(run.part, arm, task): run.repetitions for arm in arms for task in tasks}
        )
        counted = Counter((run.part, item.arm, item.task) for item in run.attempts)
        _compare(f"{run.part} on {run.suite}", counted, expected)


def _compare(name: str, counted: Counter[Key], expected: Counter[Key]) -> None:
    for key in sorted(set(counted) | set(expected)):
        have, want = counted.get(key, 0), expected.get(key, 0)
        if have != want:
            part, arm, task = key
            raise FinalError(
                "ERR_FINAL_ATTEMPTS",
                f"{name}: {arm} on {task} has {have} attempts in the {part} run, expected {want}",
            )


def total(values: Iterable[float | None]) -> float | None:
    """The sum, or None when one of the numbers is unknown. An unknown number is never zero."""
    found = list(values)
    if not found or any(value is None for value in found):
        return None
    return float(sum(value for value in found if value is not None))


def per_success(money: float | None, solved: int) -> float | None:
    """What one verified success cost, or None when the cost or the successes are missing."""
    return None if money is None or solved <= 0 else money / solved


def number_text(value: float | None) -> str:
    if value is None:
        return UNKNOWN
    return f"{value:,.0f}" if float(value).is_integer() else f"{value:,.2f}"


def money_text(value: float | None) -> str:
    return UNKNOWN if value is None else f"{value:.4f}"


def success_cost_text(money: float | None, solved: int) -> str:
    """The cost of one verified success. With no success it is undefined, and the totals stand
    beside it (plan §11.3, H8)."""
    if solved > 0:
        value = per_success(money, solved)
        return UNKNOWN if value is None else f"${value:.4f}"
    totals = UNKNOWN if money is None else f"${money:.4f}"
    return f"{UNDEFINED} (totals: {totals}, no success)"


@dataclass(frozen=True)
class AllIn:
    """What a candidate cost with everything that was needed to judge it (H8)."""

    attempts: float | None
    evaluation: float | None
    preparation: float | None

    @property
    def total(self) -> float | None:
        return total([self.attempts, self.evaluation, self.preparation])


def all_in(result: Result, candidate: str) -> AllIn:
    """The candidates of an experiment share its evaluation equally: the earlier run, which says
    what is usual, and the second run of the baseline, which says what noise is. The preparation is
    what a candidate begins with and the baseline does not, so each candidate has it whole."""
    noise = [arm_numbers(result, arm)["usd"] for arm in result.role("noise")]
    evaluation = total([overhead(result)["earlier_usd"], *noise])
    made = result.preparation
    return AllIn(
        arm_numbers(result, candidate)["usd"],
        None if evaluation is None else evaluation / len(result.role("candidate")),
        0.0 if made is None else made.get("usd"),
    )


def result_table(name: str, result: Result) -> str:
    """Every attempt of an experiment, arm by arm, with its tokens, money and time kept apart."""
    main = sum(item.part == MAIN for item in result.attempts)
    head = (
        f"### {name.upper()}: {len(result.attempts)} attempts counted "
        f"({main} in the main run, {len(result.attempts) - main} in the earlier run)"
    )
    columns = (
        "Arm",
        "Attempts",
        *END_COLUMNS,
        "Fresh tokens",
        "Cached tokens",
        "Written tokens",
        "Money, made up ($)",
        "Cost per verified success",
        "Calls of tools",
        "Answers of the model",
        "Middle time (ms)",
    )
    rows = []
    for arm in result.arms:
        found = arm_numbers(result, arm)
        ends = Counter(item.outcome for item in result.of(arm))
        rows.append(
            (
                f"`{arm}`",
                number_text(found["attempts"]),
                *_ends(ends),
                *(
                    number_text(found[kind])
                    for kind in ("fresh_tokens", "cached_tokens", "output_tokens")
                ),
                money_text(found["usd"]),
                success_cost_text(found["usd"], found["solved"]),
                number_text(found["calls"]),
                number_text(found["turns"]),
                number_text(found["program_ms_middle"]),
            )
        )
    before = Counter(item.outcome for item in result.attempts if item.part == EARLIER)
    return f"{head}\n\n{md.table(columns, rows)}\n\n{_earlier(before)}"


def record_table(record: Record) -> str:
    """The same for the record of the Arena, whose arms are scripts."""
    main = [item for run in record.part(RECORD_MAIN) for item in run.attempts]
    earlier = [item for run in record.part(RECORD_EARLIER) for item in run.attempts]
    suites = ", ".join(f"{len(run.attempts)} on `{run.suite}`" for run in record.part(RECORD_MAIN))
    head = (
        f"### Arena record: {len(main) + len(earlier)} attempts counted "
        f"({len(main)} in the main run: {suites}; {len(earlier)} in the earlier run)"
    )
    columns = (
        "Arm",
        "Attempts",
        *END_COLUMNS,
        "Over the token limit",
        "Fresh tokens",
        "Cached tokens",
        "Written tokens",
        "Money, made up ($)",
        "Cost per verified success",
    )
    rows = []
    for arm in ARMS:
        items = [item for item in main if item.arm == arm]
        ends = Counter(item.outcome for item in items)
        money = total(item.cost_usd for item in items)
        rows.append(
            (
                f"`{arm}`",
                number_text(len(items)),
                *_ends(ends),
                number_text(sum(item.over_budget is True for item in items)),
                number_text(total(item.input_uncached_tokens for item in items)),
                number_text(total(item.input_cached_tokens for item in items)),
                number_text(total(item.output_tokens for item in items)),
                money_text(money),
                success_cost_text(money, ends["solved"]),
            )
        )
    before = Counter(item.outcome for item in earlier)
    return f"{head}\n\n{md.table(columns, rows)}\n\n{_earlier(before)}"


def _ends(ends: Counter[str]) -> tuple[str, ...]:
    if unknown := set(ends) - set(ENDS):
        raise FinalError("ERR_FINAL_ATTEMPTS", f"an attempt ended as {sorted(unknown)[0]}")
    return tuple(number_text(ends[end]) for end in ENDS)


def _earlier(ends: Counter[str]) -> str:
    """The earlier run says what a task usually needs. It judges nobody, and it is not left out."""
    each = ", ".join(
        f"{count} {name.lower()}"
        for name, end, count in zip(END_COLUMNS, ENDS, _ends(ends), strict=True)
        if ends[end]
    )
    return f"The earlier run of the baseline: {each}."
