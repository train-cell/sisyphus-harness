"""Tables, lists and numbers of a report. A value that does not exist is written as unknown."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence

from harness_eval.stats import Effect

UNKNOWN = "unknown"


def table(head: Sequence[str], rows: Iterable[Sequence[str]]) -> str:
    lines = [head, ["---"] * len(head), *rows]
    return "\n".join(f"| {' | '.join(line)} |" for line in lines)


def bullets(lines: Iterable[str]) -> str:
    return "\n".join(f"- {line}" for line in lines)


def effect(found: Effect | None, show: Callable[[float | None], str]) -> tuple[str, str, str]:
    if found is None:
        return UNKNOWN, UNKNOWN, UNKNOWN
    return show(found.estimate), show(found.lower), show(found.upper)


def points(share: float | None) -> str:
    return UNKNOWN if share is None else f"{100 * share:+.1f}"


def width(share: float | None) -> str:
    return UNKNOWN if share is None else f"{100 * share:.1f}"


def ratio(value: float | None) -> str:
    return UNKNOWN if value is None else f"{value:.3f}"


def amount(value: float | None) -> str:
    if value is None:
        return UNKNOWN
    return f"{value:,.0f}" if value == round(value) else f"{value:,.1f}"


def usd(value: float | None) -> str:
    return UNKNOWN if value is None else f"{value:.4f}"
