"""The budget of one search: runs, tokens, money and time (plan §10.5, §10.6, card M4.5).

The search is two runs of the kernel, made as a trial is made by the propose engine: the asking run
and, below it, the `.trial` run that holds the money of the comparisons. The money is set aside on
the `.trial` run before the first comparison, and `close` settles what the search has used when it
ends. Each batch gets an equal share of the tokens and of the money, so no batch can spend more than
was set aside for the whole search. Time comes from the clock that is passed in.

The batches of the search are laid out where `propose.used` reads a trial: inside its folder, one
folder for each batch, each with the arena's journal. So the tokens and the money that the batches
used are counted by the engine's own reader.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock, utc_text
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.rank import Amount
from harness_evolve.propose.runs import (
    LAST_STATES,
    SESSION,
    candidate_of,
    close,
    make_session,
    purse_of,
    run_of,
    set_aside,
    submit,
    works_of,
)
from harness_evolve.propose.used import OPEN, ROOM

NO_MONEY: Final = "ERR_NO_MONEY"
# The origin of the runs of the search: the observer ignores it, as it ignores the trials (plan
# §10.1).
ORIGIN: Final = "evolve_trial"
ARMS: Final = "arms.json"


@dataclass(frozen=True)
class Budget:
    """`usd` is None when the arm costs no money, as a model on this computer does not."""

    runs: int
    tokens: int
    minutes: float
    usd: float | None = None

    def __post_init__(self) -> None:
        if not (isinstance(self.runs, int) and self.runs >= 1):
            raise EvolveFailure(NO_MONEY, "the budget has at least one run")
        if not (isinstance(self.tokens, int) and self.tokens >= self.runs):
            raise EvolveFailure(
                NO_MONEY, "the tokens are a whole number, at least one for each run"
            )
        if not (self.minutes > 0):
            raise EvolveFailure(NO_MONEY, "the time of the search is above zero minutes")
        if self.usd is not None and not (self.usd >= 0):
            raise EvolveFailure(NO_MONEY, "the money is zero or more dollars")

    def per_run_tokens(self) -> int:
        """What one batch may use at most. The batches share the whole budget equally."""
        return self.tokens // self.runs


def trial_folder(app_home: Path, asks: str) -> Path:
    """The folder that the engine reads for the trial of `asks`: the batches of the search are in
    it."""
    return app_home / "evals" / "trials" / f"{OPEN}{candidate_of(asks)}"


def reserve(
    system: KernelClient,
    clock: Clock,
    budget: Budget,
    *,
    asks: str,
    home: Path,
    provider: str,
    model_id: str,
    local: bool,
    folder: Path,
) -> Json:
    """Makes the runs of the search, if they are not there, and sets the whole budget aside on the
    `.trial` run before any comparison. A run that is there already is found again and not made
    twice. A model on this computer costs no money, so its price is known to be zero; a paid one
    needs its dollars. When the money cannot be set aside, the runs are ended and nothing runs."""
    if run_of(system, works_of(asks)) is None:
        dollars = 0.0 if local else budget.usd
        make_session(system, SESSION)
        most = Amount(dollars=dollars, tokens=budget.tokens, minutes=budget.minutes)
        ends = utc_text(clock.now() + timedelta(minutes=budget.minutes))
        goal = f"flag lab for {model_id}"
        submit(system, SESSION, asks, goal, most, [provider], ends)
        submit(system, SESSION, works_of(asks), goal, most, [provider], ends, above=(asks, ORIGIN))
    works = run_of(system, works_of(asks))
    if works is None:
        raise EvolveFailure(NO_MONEY, "the run that holds the money of the search is missing")
    why = set_aside(purse_of(system, works), works)
    if why:
        close(system, home, asks, "there is no money for the search")
        raise EvolveFailure(NO_MONEY, f"the money for the search cannot be set aside: {why}")
    _write_limits(folder, budget, local)
    return works


def _write_limits(folder: Path, budget: Budget, local: bool) -> None:
    """What the engine reads of a trial when an attempt is unknown: whether it is free, and the most
    one attempt may use. The most is the share of a whole batch, so no attempt is counted too
    high."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    (folder / ARMS).write_text(json.dumps([{"local": local}]), encoding="utf-8")
    (folder / ROOM).write_text(
        json.dumps({"tokens_each": budget.per_run_tokens()}), encoding="utf-8"
    )


def is_over(clock: Clock, run: Json | None) -> bool:
    """The time of the search is over when its deadline has passed."""
    return run is not None and bool(run["contract"]["deadline_utc"] < utc_text(clock.now()))


def has_ended(run: Json | None) -> bool:
    """A search whose run has ended has settled its money; it does not go on."""
    return run is not None and run["state"] in LAST_STATES
