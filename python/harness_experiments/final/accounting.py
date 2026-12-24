"""Every attempt is counted once, and a number that nobody counted is unknown, never zero (plan
§11.3, H8). A cost per verified success is undefined when there is no success, and the page says
so with the totals."""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable

from harness_eval.report.experiment import ARMS, BASELINE
from harness_eval.report.recorded import MAIN as RECORD_MAIN
from harness_eval.report.recorded import Record

from harness_experiments.final.errors import FinalError
from harness_experiments.result import MAIN, Result

UNKNOWN = "unknown"
UNDEFINED = "undefined"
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
            expected[("earlier", arm, task)] = int(result.protocol["earlier_repetitions"])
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
    return f"{UNDEFINED} (totals: {totals}, 0 successes)"
