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
from decimal import Decimal
from typing import Final

from harness_evolve.economics.amounts import (
    NOTHING,
    Amount,
    Dollars,
    Measure,
    Minutes,
    Tokens,
    lower_quartile,
)
from harness_evolve.observe.cases import FAILURE, Case
from harness_evolve.observe.diagnose import MODEL_LIMIT, unread_in

SAFETY: Final = "safety"
CORRECTNESS: Final = "correctness"
SAVING: Final = "saving"
LANES: Final = (SAFETY, CORRECTNESS, SAVING)

DOLLARS: Final = "dollars"
TOKENS: Final = "tokens"
A_MINUTE_MS: Final = 60_000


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
        is_paid = spent is not None and spent.is_positive
        return DOLLARS if is_paid and saved is not None else TOKENS

    def _decides(self, amount: Amount) -> Dollars | Tokens | None:
        return amount.dollars if self.measure == DOLLARS else amount.tokens

    @property
    def pays(self) -> bool:
        """More than it costs, and not just as much. What is not known does not pay."""
        net = self._decides(self.net)
        return net is not None and net.is_positive

    @property
    def goes(self) -> bool:
        return self.lane != SAVING or self.pays

    @property
    def missing(self) -> int | None:
        """How many more occasions it needs. None when no number of them is enough, or when nobody
        knows."""
        each, cost = self.saving_each, self.costs.all
        if self.measure == DOLLARS:
            enough = _enough(each.dollars, cost.dollars)
        else:
            enough = _enough(each.tokens, cost.tokens)
        return None if enough is None else max(0, enough - self.occasions)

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
        decides = self._decides(amount)
        assert decides is not None
        return f"{decides.number:.2f}" if self.measure == DOLLARS else f"{decides.number:,}"


def _enough[M: Measure](each: M | None, cost: M | None) -> int | None:
    """So many times it has to come to be worth more than it costs."""
    if each is None or cost is None or not each.is_positive:
        return None
    return each.goes_into(cost) + 1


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
    worked for nothing. And who changes code that nobody can read does not know what it breaks."""
    is_wrong = case.kind == FAILURE and case.cause != MODEL_LIMIT
    return CORRECTNESS if is_wrong or unread_in(case.at) is not None else SAVING


def saving_of(case: Case) -> Amount:
    """What one occasion costs now: the lower quartile, so that one expensive task does not make a
    change look good. An occasion whose use nobody knows is left out."""
    tokens = [one.tokens for one in case.occasions if one.tokens is not None]
    dollars = [one.cost_usd for one in case.occasions if one.cost_usd is not None]
    times = [one.wall_ms for one in case.occasions if one.wall_ms is not None]
    wall = lower_quartile(times)
    return Amount.of(
        dollars=lower_quartile(dollars),
        tokens=lower_quartile(tokens),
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

    def place(one: tuple[Case, Worth]) -> tuple[int, bool, bool, Decimal, int, str]:
        case, worth = one
        net = worth.net.dollars if is_priced else worth.net.tokens
        return (
            LANES.index(worth.lane),
            not worth.goes,
            net is None,
            Decimal(0) if net is None else -net.exact,
            -worth.occasions,
            case.case_id,
        )

    return Ranked(tuple(sorted(found, key=place)), DOLLARS if found and is_priced else TOKENS)


def with_upkeep(costs: Costs, *, tokens_each: int, sessions: int) -> Costs:
    """A line in the prompt costs its tokens in every session, also in those that do not need it.
    Nobody has asked for their price yet, and they are not free where the trial was paid: they
    count as much as its own tokens did."""
    tokens = Tokens(tokens_each * sessions)
    upkeep = Amount(_as_dear(costs.trial, tokens), tokens, Minutes(0))
    return replace(costs, upkeep=upkeep)


def _as_dear(trial: Amount, tokens: Tokens) -> Dollars | None:
    if (paid := trial.dollars) is None:
        return None
    if not paid.is_positive or not tokens.is_positive:
        return Dollars(0)
    if trial.tokens is None or not trial.tokens.is_positive:
        return None
    return Dollars(paid.exact * tokens.exact / trial.tokens.exact)
