"""What an experiment counts beside success, tokens, time and money (plan §11.6, the last column).

Each number belongs to one attempt and comes from its account, or from the last line of its answer.
What nobody has counted is None and never zero.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from harness_experiments.account import calls_of

Account = Mapping[str, Any]
Task = Mapping[str, Any]
Value = float | None

# In the words of the report, with the unit. The order is the one of the report.
WORDS: Mapping[str, str] = {
    "false_blocks": "false blocks: it asked back although the task was clear",
    "missed_blocks": "missed blocks: it said done although it had to ask back",
    "needless_calls": "calls of tools beyond the fewest that the task needs",
    "wrong_choices": "calls of a tool of the catalog that does not fit the task",
    "missed_choices": "tasks in which the fitting tool was never called",
    "leaks": "hidden or unconfirmed notes that were shown",
    "found_first_five": "right note among the first five",
    "search_ms": "time of one more search, with everything warm, ms",
    "embedded": "texts that the question needed as vectors",
    "memory_mb": "most memory that the programs of a task held, MB",
    "line_p95_ms": "time in the line of the model, p95, ms",
    "join_problems": "pieces that did not fit together: work done again, and files in conflict",
    "warm_ms": "time of the same task again, with everything warm, ms",
    "small_chosen": "tasks that the small model did",
}
# Of these the middle attempt says more than a sum.
MIDDLE = frozenset({"search_ms", "memory_mb", "line_p95_ms", "warm_ms"})
CATALOG_DOORS = frozenset({"tool_search"})


def last_line(text: str) -> Mapping[str, Any]:
    """The JSON object in the last line of an answer, or an empty one."""
    lines = [line for line in text.splitlines() if line.strip()]
    try:
        found = json.loads(lines[-1]) if lines else None
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}


def _blocks(expected: str, said: str) -> Callable[[Task, Account, str], Value]:
    def count(task: Task, _account: Account, answer: str) -> Value:
        if task.get("expects") != expected:
            return None
        status = last_line(answer).get("status")
        if status is None:
            return None
        is_other = status != "done" if said == "blocked" else status == "done"
        return float(is_other)

    return count


def _needless(task: Task, account: Account, _answer: str) -> Value:
    fewest = task.get("fewest_calls")
    return None if fewest is None else float(max(0, calls_of(account) - int(fewest)))


def _catalog_calls(account: Account, core: Sequence[str]) -> list[str]:
    known = {*core, *CATALOG_DOORS}
    return [str(call["tool"]) for call in account["tools"] if call["tool"] not in known]


def _wrong(task: Task, account: Account, _answer: str) -> Value:
    right = task.get("right_tools")
    if right is None:
        return None
    return float(sum(name not in right for name in _catalog_calls(account, task["core"])))


def _missed(task: Task, account: Account, _answer: str) -> Value:
    right = task.get("right_tools")
    if not right:
        return None
    return float(not set(right) & set(_catalog_calls(account, task["core"])))


def _small(_task: Task, account: Account, _answer: str) -> Value:
    return float("small" in account["models"])


def _hits(account: Account) -> list[str]:
    return str(account["more"].get("hits", "")).split()


def _found(task: Task, account: Account, _answer: str) -> Value:
    right = task.get("right_note")
    return None if right is None else float(right in _hits(account)[:5])


def _leaks(task: Task, account: Account, _answer: str) -> Value:
    hidden = task.get("hidden_notes")
    return None if hidden is None else float(sum(hit in hidden for hit in _hits(account)))


def _joining(_task: Task, account: Account, _answer: str) -> Value:
    """Every agent beyond one for each part does something again that did not fit."""
    workers = int(account["more"]["workers"])
    planned = workers if workers > 1 else 0
    again = max(0, int(account["helpers"]) - planned)
    return float(again + int(account["more"]["conflicts"]))


def _line(_task: Task, account: Account, _answer: str) -> Value:
    return percentile(account["waits_ms"], 0.95)


def _more(name: str) -> Callable[[Task, Account, str], Value]:
    def read(_task: Task, account: Account, _answer: str) -> Value:
        value = account["more"].get(name)
        return None if value is None else float(value)

    return read


COUNTS: Mapping[str, Callable[[Task, Account, str], Value]] = {
    "false_blocks": _blocks("done", "blocked"),
    "missed_blocks": _blocks("question", "done"),
    "needless_calls": _needless,
    "wrong_choices": _wrong,
    "missed_choices": _missed,
    "line_p95_ms": _line,
    "small_chosen": _small,
    "found_first_five": _found,
    "leaks": _leaks,
    "join_problems": _joining,
    **{name: _more(name) for name in (*("search_ms", "embedded", "memory_mb", "warm_ms"),)},
}


def specials_of(
    names: Sequence[str], task: Task, account: Account | None, answer: str
) -> dict[str, Value]:
    if account is None:
        return dict.fromkeys(names)
    return {name: COUNTS[name](task, account, answer) for name in names}


def percentile(values: Sequence[float], share: float) -> Value:
    """The smallest value that so many of the values do not exceed."""
    if not values:
        return None
    ordered = sorted(values)
    return float(ordered[max(0, math.ceil(share * len(ordered)) - 1)])


def together(name: str, values: Sequence[Value]) -> Value:
    """One number for an arm: the middle for a time or a size, else the sum. None when no attempt
    has the number, because it does not belong to its task."""
    known = [value for value in values if value is not None]
    if not known:
        return None
    return percentile(known, 0.5) if name in MIDDLE else math.fsum(known)
