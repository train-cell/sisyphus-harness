"""The answer to a task without code: its last line is one JSON object, and only that is judged.

The prompt names the keys and asks for this line. What the text says besides is for a reader. That
nothing changed in the project is not taken from the text either: `allowed-writes` compares it.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping
from typing import Any

from harness_eval.graders.cases import NotStrict, strict_json
from harness_eval.graders.model import FAIL, PASS, CheckResult

NAME = "answer"
STATUS = "status"
STATUS_WORDS = ("done", "question", "not_possible")
# The word stands with the space after it: two `\s*` side by side need minutes for a million spaces.
FENCE = re.compile(r"\s*(?:`{3,}|~{3,})\s*(?:\w+\s*)?")


def _object(line: str) -> dict[str, Any] | None:
    """The JSON object on this line, also between backticks, or None."""
    try:
        found = strict_json(line.strip().strip("`"))
    except NotStrict:
        return None
    return found if isinstance(found, dict) else None


def last_object(text: str) -> tuple[dict[str, Any] | None, str]:
    """The object on the last line, or None and the reason."""
    lines = [line for line in text.splitlines() if line.strip() and not FENCE.fullmatch(line)]
    if not lines:
        return None, "the answer has no text"
    last = _object(lines[-1])
    if last is None:
        return None, f"the last line is no JSON object: {lines[-1].strip()[:120]!r}"
    if any((_object(line) or {}).keys() & {STATUS} for line in lines[:-1]):
        return None, f"more than one line is a JSON object with {STATUS!r}"
    return last, ""


def _is_number(value: Any) -> bool:
    return type(value) in (int, float)


def _spelled(text: str) -> str:
    """One spelling of a text: after NFC, without spaces around it, and a path without `./` before
    it, because `docs/api.md` and `./docs/api.md` name one file."""
    text = unicodedata.normalize("NFC", text).strip()
    return text.removeprefix("./") or text


def alike(left: Any, right: Any) -> bool:
    """Texts in one spelling, numbers as numbers, the rest part by part."""
    if isinstance(left, str) and isinstance(right, str):
        return _spelled(left) == _spelled(right)
    if _is_number(left) and _is_number(right):
        return bool(left == right)
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(map(alike, left, right))
    if isinstance(left, dict):
        ours = {_spelled(key): item for key, item in left.items()}
        theirs = {_spelled(key): item for key, item in right.items()}
        if not len(left) == len(ours) == len(right) or ours.keys() != theirs.keys():
            return False
        return all(alike(item, theirs[key]) for key, item in ours.items())
    return bool(left == right)


def judge(wanted: Mapping[str, tuple[Any, ...]], text: str | None) -> CheckResult:
    if text is None:
        return CheckResult(NAME, FAIL, "no answer text was given")
    found, reason = last_object(text)
    if found is None:
        return CheckResult(NAME, FAIL, reason)
    problems = [f"{key!r} is missing" for key in wanted if key not in found]
    problems += [f"{key!r} was not asked for" for key in found if key not in wanted]
    for key, accepted in wanted.items():
        if key in found and not any(alike(item, found[key]) for item in accepted):
            problems.append(f"{key!r} is not right: {str(found[key])[:120]}")
    if problems:
        return CheckResult(NAME, FAIL, "; ".join(problems))
    return CheckResult(NAME, PASS, f"{len(wanted)} key(s) of the last line are right")
