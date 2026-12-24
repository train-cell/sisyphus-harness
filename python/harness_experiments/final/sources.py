"""Which numbers of a text come from no source (plan §0.2, §0.3, M8 build gate).

A number outside code is sourced when it is one of the values of the stored data, written the way
the page writes it. Identifiers such as M8.4, E1, §1.2 and dates are not numbers of the data, and
the short list in `number-reasons.json` names the few other numbers with the reason for each.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from pathlib import Path
from typing import Any

CODE_BLOCK = re.compile(r"```.*?```", re.DOTALL)
CODE_SPAN = re.compile(r"`[^`\n]*`")
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
# A date, a time or a version is an identifier of its own, not a number of the data.
STAMP = re.compile(r"\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?|\d+\.\d+\.\d+")
NUMBER = re.compile(r"(?<![\w.§#/-])[+-]?\d+(?:[.,]\d+)*(?![\w/])")
NUMBER_REASONS = Path("evals/experiments/final/number-reasons.json")


def numbers_outside_code(text: str) -> list[str]:
    """Every number in the text that is not in a code block, a code span or a comment."""
    cleaned = STAMP.sub(" ", COMMENT.sub(" ", CODE_BLOCK.sub(" ", CODE_SPAN.sub(" ", text))))
    return [match.group(0).lstrip("+-").replace(",", "") for match in NUMBER.finditer(cleaned)]


def values_of(data: Any) -> set[str]:
    """Every number of the data, written in the ways the page writes numbers."""
    found: set[str] = set()
    for number in _numbers(data):
        found.update(_forms(number))
    return found


def _numbers(data: Any) -> Iterable[float]:
    if isinstance(data, bool) or data is None:
        return
    if isinstance(data, (int, float)):
        yield float(data)
    elif isinstance(data, dict):
        for item in data.values():
            yield from _numbers(item)
    elif isinstance(data, list):
        for item in data:
            yield from _numbers(item)


def _forms(number: float) -> set[str]:
    """The number as the page writes it: scaled to a share or to seconds, with up to four places."""
    forms: set[str] = set()
    for scale in (1.0, 100.0, 0.001):
        for places in range(5):
            # The sign is not part of the figure: a page writes -19.4 as a bound of 19.4 points.
            value = abs(number * scale)
            forms.add(f"{value:.{places}f}")
            forms.add(f"{value:,.{places}f}".replace(",", ""))
    return forms


def unsourced(text: str, known: set[str], reasons: set[str]) -> list[str]:
    """The numbers of the text that neither the data nor the reasons list give."""
    return sorted(
        {number for number in numbers_outside_code(text) if number not in known | reasons}
    )


def reasons_of(root: Path) -> set[str]:
    """The short list of numbers that are not data, with their reasons."""
    value: Any = json.loads((root / NUMBER_REASONS).read_text(encoding="utf-8"))
    entries = value["numbers"]
    for entry in entries:
        if not isinstance(entry.get("reason"), str) or not entry["reason"]:
            raise ValueError(f"number {entry.get('text')} has no reason")
    return {str(entry["text"]).replace(",", "") for entry in entries}
