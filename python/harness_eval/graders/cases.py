"""What came out of the cases of a code task, compared with the values that are right.

The program with the cases runs next to the judged code and only reports. This module runs in the
process of the grader, reads the reports after that program has ended, and is the only place that
knows `expected.json`. So the judged code can claim any value, but not that a value is right.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from harness_eval.graders.model import FAIL, PASS, CheckResult, Expected, words
from harness_eval.graders.processes import Ran

NAME = "cases"
MARK = "case: "
TAIL = 900
SHOWN = 5
# The marks of the helpers for a value that JSON has no word for. `$type` is on purpose not here:
# it stands for a value of another kind, and nothing equals that.
MARKERS = words(
    "$tuple $datetime $number $undefined $hole $bigint $date $map $set $promise $some $ok $err"
)


class NotStrict(ValueError):
    """A text that is not exactly one JSON value, or one that a reader could take in two ways."""


def _no_repeats(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    found = dict(pairs)
    if len(found) != len(pairs):
        raise NotStrict("a key stands twice in one object")
    return found


def _no_number(name: str) -> Any:
    raise NotStrict(f"{name} is no JSON number")


def strict_json(text: str) -> Any:
    """One JSON value. NaN, a repeated key and text that is nested too deeply are refused."""
    try:
        return json.loads(text, object_pairs_hook=_no_repeats, parse_constant=_no_number)
    except (ValueError, RecursionError) as error:
        raise NotStrict(str(error)) from error


def same(left: Any, right: Any) -> bool:
    """Equal values of the same JSON kind: 1 is not 1.0, and neither is true."""
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(map(same, left, right))
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(same(left[key], right[key]) for key in left)
    return bool(left == right)


@dataclass(frozen=True)
class Claim:
    """What the program says about one case: a value, or the names of an error."""

    value: Any = None
    raises: tuple[str, ...] | None = None


def _claim(text: str) -> tuple[str, Claim]:
    found = strict_json(text)
    if isinstance(found, dict) and isinstance(found.get("name"), str):
        if found.keys() == {"name", "value"}:
            return found["name"], Claim(value=found["value"])
        names = found.get("raises")
        if found.keys() == {"name", "raises"} and isinstance(names, list):
            return found["name"], Claim(raises=tuple(map(str, names)))
    raise NotStrict("it has another form")


def claims_of(text: str) -> tuple[dict[str, Claim], list[str]]:
    """The claims by name, and what is wrong with the lines that carry them."""
    found: dict[str, Claim] = {}
    problems: list[str] = []
    for line in text.split("\n"):
        if not line.startswith(MARK):
            continue
        try:
            name, claim = _claim(line.removeprefix(MARK))
        except NotStrict as error:
            problems.append(f"a case line cannot be read: {error}")
            continue
        if name in found:
            problems.append(f"{name!r} was reported twice")
        found[name] = claim
    return found, problems


def _shown(claim: Claim) -> str:
    said = "no error" if claim.raises is None else f"the error {' / '.join(claim.raises)}"
    if claim.raises is None:
        said = f"the value {json.dumps(claim.value, ensure_ascii=False)}"
    return said if len(said) <= 160 else said[:160] + "…"


def _is_right(expected: Expected, claim: Claim) -> bool:
    if expected.raises is not None:
        return claim.raises is not None and not set(expected.raises).isdisjoint(claim.raises)
    return claim.raises is None and same(expected.value, claim.value)


def check_problems(source: str, claims: Mapping[str, Claim]) -> list[str]:
    """What `grader/check.py` of the task says. It is code of the suite and gets plain data. When it
    breaks at a value, the judged code sent a value that no right answer sends."""
    space: dict[str, Any] = {"__name__": "check"}
    exec(compile(source, "check.py", "exec"), space)
    values = {name: item.value for name, item in claims.items() if item.raises is None}
    try:
        return [str(problem) for problem in space["check"](values)]
    except Exception as error:  # noqa: BLE001 - any error of the check is about these values
        return [f"check.py stopped at these values: {type(error).__name__}: {error}"]


def judge(expected: Mapping[str, Expected], check: str | None, ran: Ran) -> CheckResult:
    """A pass needs a whole run and, for each case, exactly one report with the right content."""
    if ran.problem:
        return CheckResult(NAME, FAIL, f"{ran.problem}: {ran.text[-TAIL:]}")
    claims, problems = claims_of(ran.text)
    if ran.code != 0:
        problems.append(f"the program ended with exit code {ran.code}: {ran.text[-TAIL:]}")
    problems += [f"{name!r} is no case of this task" for name in sorted(claims.keys() - expected)]
    for name, wanted in expected.items():
        if name not in claims:
            problems.append(f"{name!r} was not reported")
        elif not wanted.is_checked and not _is_right(wanted, claims[name]):
            problems.append(f"{name!r} gave {_shown(claims[name])}, which is not right")
    if not problems and check is not None:
        problems = check_problems(check, claims)
    if problems:
        rest = f" (and {len(problems) - SHOWN} more)" if len(problems) > SHOWN else ""
        return CheckResult(NAME, FAIL, "; ".join(problems[:SHOWN]) + rest)
    return CheckResult(NAME, PASS, f"{len(expected)} case(s) gave the right value")
