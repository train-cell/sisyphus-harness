"""Dollars, tokens and minutes of a person (plan §10.5, H10 "Rank": "Never add unlike units").

Each has a type of its own, and only two of the same type have a sum. No way leads from one to
another. What nobody knows is None and never zero, and a sum with something unknown in it is
unknown too.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from functools import total_ordering
from typing import Final, Self

from harness_evolve.errors import EvolveFailure


@total_ordering
class Measure:
    """So much of one thing. The three below are the only ones."""

    __slots__ = ("exact",)

    def __init__(self, value: Decimal | float) -> None:
        # As it was written: a millionth of a dollar is not lost beside a million of them.
        self.exact: Final = value if isinstance(value, Decimal) else Decimal(str(value))
        if not self.exact.is_finite():
            raise EvolveFailure("ERR_AMOUNT", f"{value} is no amount")

    @property
    def number(self) -> float | int:
        """For a record or a page."""
        return float(self.exact)

    @property
    def is_positive(self) -> bool:
        return self.exact > 0

    def __add__(self, other: Self) -> Self:
        if type(other) is not type(self):
            return NotImplemented
        return type(self)(self.exact + other.exact)

    def __sub__(self, other: Self) -> Self:
        if type(other) is not type(self):
            return NotImplemented
        return type(self)(self.exact - other.exact)

    def times(self, number: int) -> Self:
        return type(self)(self.exact * number)

    def goes_into(self, other: Self) -> int:
        """How many whole times."""
        return int(other.exact // self.exact)

    def __lt__(self, other: Self) -> bool:
        if type(other) is not type(self):
            return NotImplemented
        return self.exact < other.exact

    def __eq__(self, other: object) -> bool:
        return type(other) is type(self) and self.exact == other.exact

    def __hash__(self) -> int:
        return hash((type(self), self.exact))

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.exact})"


class Dollars(Measure):
    """US dollars. The records of the kernel know no other money."""

    __slots__ = ()


class Tokens(Measure):
    """Tokens of a model. There is no half one."""

    __slots__ = ()

    def __init__(self, value: Decimal | float) -> None:
        super().__init__(value)
        if self.exact != int(self.exact):
            raise EvolveFailure("ERR_AMOUNT", f"{value} is no whole number of tokens")

    @property
    def number(self) -> int:
        return int(self.exact)


class Minutes(Measure):
    """Minutes of a person."""

    __slots__ = ()


@dataclass(frozen=True, slots=True)
class Amount:
    """One thing in the three measures, side by side."""

    dollars: Dollars | None = None
    tokens: Tokens | None = None
    minutes: Minutes | None = None

    @classmethod
    def of(
        cls,
        dollars: float | None = None,
        tokens: int | None = None,
        minutes: float | None = None,
    ) -> Self:
        """From the numbers of a record."""
        return cls(
            None if dollars is None else Dollars(dollars),
            None if tokens is None else Tokens(tokens),
            None if minutes is None else Minutes(minutes),
        )

    def plus(self, other: Amount) -> Amount:
        return Amount(
            _sum(self.dollars, other.dollars),
            _sum(self.tokens, other.tokens),
            _sum(self.minutes, other.minutes),
        )

    def times(self, number: int) -> Amount:
        return Amount(
            None if self.dollars is None else self.dollars.times(number),
            None if self.tokens is None else self.tokens.times(number),
            None if self.minutes is None else self.minutes.times(number),
        )

    def less(self, other: Amount) -> Amount:
        return self.plus(other.times(-1))

    def at_least(self, other: Amount) -> Amount:
        """The larger one of each measure. Unknown stays unknown."""
        return Amount(
            _larger(self.dollars, other.dollars),
            _larger(self.tokens, other.tokens),
            _larger(self.minutes, other.minutes),
        )


NOTHING: Final = Amount.of(0.0, 0, 0.0)


def _sum[M: Measure](one: M | None, other: M | None) -> M | None:
    return None if one is None or other is None else one + other


def _larger[M: Measure](one: M | None, other: M | None) -> M | None:
    return None if one is None or other is None else max(one, other)


def lower_quartile[N: (int, float)](values: Sequence[N]) -> N | None:
    """A value that was really seen, and not one between two of them."""
    return sorted(values)[(len(values) - 1) // 4] if values else None


def number_of(measure: Measure | None) -> float | int | None:
    return None if measure is None else measure.number
