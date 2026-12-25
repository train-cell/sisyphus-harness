"""Tasks that cost much more than such tasks usually do, and steps that took much longer. The rule
for the cost is the one of the command line (`packages/router/src/cost/spike.ts`), among tasks of
the same kind on the same model of the same provider. One thing differs: the command line counts the
tokens of the helpers too, and here they are those of the receipt.

The time of a whole task is not compared, because it holds the time in which a question waited for
the person.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from statistics import median
from typing import Final

# Fewer earlier tasks than this say nothing about what is usual.
LEAST_BEFORE: Final = 10
TIMES: Final = 3
# Smaller tasks jump around without a cause.
LEAST_TOKENS: Final = 20_000
LEAST_USD: Final = 0.05
LEAST_STEP_MS: Final = 30_000


@dataclass(frozen=True, slots=True)
class Spent:
    tokens: float | None
    usd: float | None
    # The longest call of each tool, in milliseconds.
    slowest: dict[str, float]


@dataclass(frozen=True, slots=True)
class Rise:
    # `cost_rise`, `token_rise` or `step_rise`.
    name: str
    now: float
    usual: float
    tool: str | None = None


def cost_rise(before: Sequence[Spent], now: Spent) -> Rise | None:
    money = _rise("cost_rise", [one.usd for one in before], now.usd, LEAST_USD)
    return money or _rise("token_rise", [one.tokens for one in before], now.tokens, LEAST_TOKENS)


def step_rises(before: Sequence[Spent], now: Spent) -> list[Rise]:
    rises = (
        _rise("step_rise", [one.slowest.get(tool) for one in before], ms, LEAST_STEP_MS, tool)
        for tool, ms in sorted(now.slowest.items())
    )
    return [rise for rise in rises if rise is not None]


def _rise(
    name: str,
    before: Sequence[float | None],
    now: float | None,
    least: float,
    tool: str | None = None,
) -> Rise | None:
    """The middle one of the tasks before counts, so that one earlier rise hides no later one."""
    known = [one for one in before if one is not None]
    if now is None or now < least or len(known) < LEAST_BEFORE:
        return None
    usual = median(known)
    return Rise(name, now, usual, tool) if now > usual * TIMES else None
