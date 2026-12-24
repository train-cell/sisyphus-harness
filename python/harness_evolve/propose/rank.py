"""What is worth a trial (plan §10.1 step 3, §10.5, H10 "Rank", H11 "Payback example").

A change has to bring more in 30 days than it costs. Dollars, tokens and minutes of a person stand
side by side: they are never added to each other and never converted. What nobody knows is None and
never zero, and a sum with something unknown in it is unknown too.

What makes a result wrong or unsafe does not have to pay for itself. It has its own lane and goes
first.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Final

from harness_evolve.observe.cases import FAILURE, Case
from harness_evolve.observe.diagnose import MODEL_LIMIT

SAFETY: Final = "safety"
CORRECTNESS: Final = "correctness"
SAVING: Final = "saving"
LANES: Final = (SAFETY, CORRECTNESS, SAVING)

DOLLARS: Final = "dollars"
TOKENS: Final = "tokens"
MINUTES: Final = "minutes"
A_MINUTE_MS: Final = 60_000


@dataclass(frozen=True, slots=True)
class Amount:
    """One thing in three measures. None is unknown."""

    dollars: float | None = None
    tokens: int | None = None
    minutes: float | None = None

    def plus(self, other: Amount) -> Amount:
        return Amount(
            _sum(self.dollars, other.dollars),
            _whole(_sum(self.tokens, other.tokens)),
            _sum(self.minutes, other.minutes),
        )

    def times(self, number: int) -> Amount:
        return Amount(
            None if self.dollars is None else self.dollars * number,
            None if self.tokens is None else self.tokens * number,
            None if self.minutes is None else self.minutes * number,
        )

    def at_least(self, other: Amount) -> Amount:
        """The larger one of each measure. Unknown stays unknown."""
        return Amount(
            _larger(self.dollars, other.dollars),
            _whole(_larger(self.tokens, other.tokens)),
            _larger(self.minutes, other.minutes),
        )

    def less(self, other: Amount) -> Amount:
        return self.plus(other.times(-1))


NOTHING: Final = Amount(0.0, 0, 0.0)


@dataclass(frozen=True, slots=True)
class Costs:
    """What a change costs: to make and compare it, to read it, and to have it for 30 days."""

    trial: Amount
    review: Amount = NOTHING
    upkeep: Amount = NOTHING

    @property
    def all(self) -> Amount:
        return self.trial.plus(self.review).plus(self.upkeep)


@dataclass(frozen=True, slots=True)
class Worth:
    lane: str
    # How often it is expected in 30 days, and what it saves each time, carefully estimated.
    occasions: int
    saving_each: Amount
    costs: Costs

    @property
    def saving(self) -> Amount:
        return self.saving_each.times(self.occasions)

    @property
    def net(self) -> Amount:
        return self.saving.less(self.costs.all)

    @property
    def measure(self) -> str:
        """What decides: money when the price is known and some is spent, otherwise tokens."""
        spent, saved = self.costs.all.dollars, self.saving.dollars
        return DOLLARS if spent is not None and spent > 0 and saved is not None else TOKENS

    @property
    def pays(self) -> bool:
        """More than it costs, and not just as much. What is not known does not pay."""
        net = self.net.dollars if self.measure == DOLLARS else self.net.tokens
        return net is not None and net > 0

    @property
    def goes(self) -> bool:
        return self.lane != SAVING or self.pays

    @property
    def missing(self) -> int | None:
        """How many more occasions it needs. None when no number of them is enough, or when nobody
        knows."""
        each, cost = (
            (self.saving_each.dollars, self.costs.all.dollars)
            if self.measure == DOLLARS
            else (self.saving_each.tokens, self.costs.all.tokens)
        )
        if each is None or cost is None or each <= 0:
            return None
        return max(0, int(cost // each) + 1 - self.occasions)

    def why(self, language: str = "en") -> str:
        """The numbers as a sentence."""
        greek = language == "el"
        unit = _UNITS[greek][self.measure]
        if self.goes:
            if self.lane != SAVING:
                return _FIRST[greek]
            return _PAYS[greek].format(net=self._shown(self.net), unit=unit)
        if (missing := self.missing) is None:
            return _UNKNOWN[greek].format(unit=unit)
        return _WAITS[greek].format(
            missing=missing, have=self.occasions, cost=self._shown(self.costs.all), unit=unit
        )

    def _shown(self, amount: Amount) -> str:
        if self.measure == DOLLARS:
            return f"{amount.dollars:.2f}"
        return f"{amount.tokens:,}"


_UNITS: Final = {
    False: {DOLLARS: "dollars", TOKENS: "tokens"},
    True: {DOLLARS: "δολάρια", TOKENS: "tokens"},
}
_FIRST: Final = {
    False: "It repairs wrong results, so it does not have to pay for itself.",
    True: "Διορθώνει λάθος αποτελέσματα, οπότε δεν χρειάζεται να βγάλει το κόστος του.",
}
_PAYS: Final = {
    False: "It is expected to save {net} {unit} more in 30 days than it costs.",
    True: "Αναμένεται σε 30 ημέρες να γλιτώσει {net} {unit} παραπάνω από όσα κοστίζει.",
}
_WAITS: Final = {
    False: "It waits: it costs {cost} {unit}, and {missing} more occasions than the {have} of now "
    "would have to come in 30 days.",
    True: "Περιμένει: κοστίζει {cost} {unit}, και θα έπρεπε σε 30 ημέρες να έρθουν {missing} "
    "περιπτώσεις παραπάνω από τις {have} που υπάρχουν τώρα.",
}
_UNKNOWN: Final = {
    False: "It waits: nobody knows how many {unit} it would save, or it saves none.",
    True: "Περιμένει: δεν είναι γνωστό πόσα {unit} θα γλίτωνε, ή δεν γλιτώνει κανένα.",
}


def lane_of(case: Case) -> str:
    """A task that ended wrong is a matter of correctness. A model that runs into a limit has only
    worked for nothing."""
    return CORRECTNESS if case.kind == FAILURE and case.cause != MODEL_LIMIT else SAVING


def saving_of(case: Case) -> Amount:
    """What one occasion costs now: the lower quartile, so that one expensive task does not make a
    change look good. An occasion whose use nobody knows is left out."""
    tokens = [one.tokens for one in case.occasions if one.tokens is not None]
    dollars = [one.cost_usd for one in case.occasions if one.cost_usd is not None]
    times = [one.wall_ms for one in case.occasions if one.wall_ms is not None]
    wall = _lower_quartile(times)
    return Amount(
        dollars=_lower_quartile(dollars),
        tokens=_whole(_lower_quartile(tokens)),
        minutes=None if wall is None else wall / A_MINUTE_MS,
    )


def weigh(case: Case, costs: Costs) -> Worth:
    """The last 30 days stand for the next ones. A case that is only a week old is not multiplied:
    nobody knows whether it goes on like that."""
    return Worth(lane_of(case), len(case.occasions), saving_of(case), costs)


@dataclass(frozen=True, slots=True)
class Ranked:
    """The order in which the cases get their turn."""

    cases: tuple[tuple[Case, Worth], ...]
    # By what the cases of a lane were compared. Money only when the price of all of them is known.
    by: str


def rank(found: Sequence[tuple[Case, Worth]]) -> Ranked:
    """Safety, then correctness, then what saves most. Those that wait come last in their lane."""
    is_priced = all(worth.net.dollars is not None for _, worth in found)

    def place(one: tuple[Case, Worth]) -> tuple[int, bool, bool, float, int, str]:
        case, worth = one
        net = worth.net.dollars if is_priced else worth.net.tokens
        unknown = net is None
        return (
            LANES.index(worth.lane),
            not worth.goes,
            unknown,
            -(net or 0),
            -worth.occasions,
            case.case_id,
        )

    return Ranked(tuple(sorted(found, key=place)), DOLLARS if found and is_priced else TOKENS)


def with_upkeep(costs: Costs, *, tokens_each: int, sessions: int) -> Costs:
    """A line in the prompt costs its tokens in every session, also in those that do not need it."""
    upkeep = Amount(None if costs.trial.dollars is None else 0.0, tokens_each * sessions, 0.0)
    return replace(costs, upkeep=upkeep)


def _lower_quartile[N: (int, float)](values: Sequence[N]) -> N | None:
    """A value that was really seen, and not one between two of them."""
    return sorted(values)[(len(values) - 1) // 4] if values else None


def _sum(one: float | None, other: float | None) -> float | None:
    return None if one is None or other is None else one + other


def _larger(one: float | None, other: float | None) -> float | None:
    return None if one is None or other is None else max(one, other)


def _whole(value: float | None) -> int | None:
    return None if value is None else int(value)
