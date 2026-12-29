"""What a trial needs before it begins (plan §10.6, H10 "Experiment"): a run that asks for it, one
below it for the comparison and one for a model that writes, money for all of it, the lock of the
part, and a place among the trials of the day.

Every name comes from the case and the change. So after a crash the same call finds what is there
and goes on, and no trial, no run and no reservation is made twice.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, Final

from harness_memory.distill.purse import KernelPurse, Need
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock, utc_text
from harness_evolve.economics.amounts import NOTHING, Amount, Tokens, number_of
from harness_evolve.observe.cases import Case
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import Part
from harness_evolve.propose.runs import (
    DECIDED,
    GONE,
    LAST_STATES,
    NOBODY,
    SESSION,
    TOO_LATE,
    candidate_of,
    close,
    make_session,
    provider_in,
    purse_for,
    purse_of,
    run_of,
    search_folder,
    set_aside,
    submit,
    works_of,
    writes_of,
)

OWNER: Final = "evolve"
# How many days the comparison may take, as the kernel shows the limits of the owner.
MAX_DAYS: Final = "/trials/max_days"
# The kernel admits no trial of the engine at this moment, whatever the change is.
_NOT_NOW: Final = frozenset(
    {
        "ERR_TRIAL_LIMIT",
        "ERR_COOLDOWN",
        "ERR_PAUSED",
        "ERR_MONTH_NEGATIVE",
        "ERR_CHANGE_BRAKE",
    }
)
# With less time than this a trial that somebody has left is not worth going on with. A trial that
# is short from the beginning needs half of its time.
ENOUGH_TIME: Final = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class Refused(Exception):
    """The trial does not begin now. `code` is one of `REASONS` in `words.py`, and `kernel` is the
    code of the kernel when it admits no trial."""

    code: str
    why: str
    kernel: str = ""


@dataclass(frozen=True, slots=True)
class Writing:
    """A model that writes the change, and the most that its answer may use. Without a model it is a
    search, which finds the change by trying (`harness_evolve.flaglab`)."""

    provider_id: str
    model_id: str | None
    most: Amount


class Trial:
    """The trial of one part. Used in a `with`: at its end the lock is open again."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        case: Case,
        part: Part,
        provider_id: str,
        candidates: Callable[[], Iterable[Json]],
        *,
        writing: Writing | None = None,
    ) -> None:
        """`candidates` reads the ones of this part from the kernel."""
        self._system = system
        self._home = app_home
        self._clock = clock
        self._case = case
        self._part = part
        self._provider = provider_id
        self._locks: list[Json] = [{"kind": "artifact", "name": part.artifact_id}]
        self._writing = writing
        self._candidates = candidates
        self._decided: frozenset[str] = frozenset()
        text = "\n".join((case.case_id, part.artifact_id, part.sha256 or "", str(writing)))
        self._key = hashlib.sha256(text.encode()).hexdigest()[:24]
        self._is_locked = False
        self.trial_id = ""
        # The run that asks, and the one below it that compares.
        self.asks = ""
        self.works = ""
        # What stands in the budget for it: the kernel lets nobody say less.
        self.spent = NOTHING

    def __enter__(self) -> Trial:
        return self

    def __exit__(self, *_: object) -> None:
        self._let_go()

    def begin(self, comparison: Amount) -> None:
        """Sets the whole comparison aside and takes the place of one trial."""
        # With the lock nobody else makes or ends the runs of this part.
        self._lock({})
        self._look()
        self._make_runs(comparison)
        works = run_of(self._system, self.works)
        assert works is not None
        writes, why = None, set_aside(purse_of(self._system, works), works)
        if not why:
            writes, why = self.purse_of_writer()
        if why:
            self.end("there is no budget for all of it")
            raise Refused("queued", why)
        # The kernel admits a trial together with its lock, and gives no lock twice.
        self._let_go()
        trial = {
            "cluster_id": self._case.case_id,
            "artifact_id": self._part.artifact_id,
            "part": "evolution" if self._part.sha256 is not None else "growth",
            "run_id": self.asks,
        }
        try:
            answer = self._lock({"command_id": f"{self.asks}.trial", "trial": trial})
            self._look()
        except Refused as refused:
            if refused.code == "rests":
                if writes is not None:
                    # Nobody was asked.
                    writes.settle(writes_of(self.asks), 0, 0.0)
                self.end("no trial is allowed now")
            raise
        self.trial_id = answer["trial"]["trial_id"]

    def _look(self) -> None:
        """What has become of the candidates of this part. Asked with the lock in the hand, because
        somebody else may have proposed while we were waiting for it."""
        decided = []
        for one in self._candidates():
            candidate = one["candidate"]
            if candidate["status"] not in GONE and candidate["status"] != "promoted":
                raise Refused("busy", f"{candidate['candidate_id']} waits for its decision")
            decided.append(str(candidate["candidate_id"]))
        self._decided = frozenset(decided)

    @property
    def candidate_id(self) -> str:
        return candidate_of(self.asks)

    def purse_of_writer(self) -> tuple[KernelPurse | None, str]:
        """The money of the run in which a model writes, set aside under the name of the run. Or
        why there is not enough of it."""
        if (writing := self._writing) is None:
            return None, ""
        if writing.model_id is None:
            # Before its money, because without this folder nobody can tell what a search has used.
            search_folder(self._home, self.asks).mkdir(mode=0o700, parents=True, exist_ok=True)
        run_id = writes_of(self.asks)
        purse = purse_for(self._system, run_id, writing.provider_id, writing.model_id)
        need = Need(int(number_of(writing.most.tokens) or 0), number_of(writing.most.dollars))
        return purse, purse.set_aside(run_id, need)

    def wrote(self, used: Amount) -> None:
        """What the answer of a model has used. It can be more than was set aside for it, and when
        nobody knows it, all of that stays charged."""
        assert self._writing is not None
        most = self._writing.most
        self.spent = Amount(
            most.dollars if used.dollars is None else used.dollars,
            most.tokens if used.tokens is None else used.tokens,
            NOTHING.minutes,
        )

    def end(self, why: str) -> None:
        """No candidate comes of it."""
        close(self._system, self._home, self.asks, why)

    def _lock(self, more: Json) -> Any:
        """The kernel tells two processes with the same name apart by their connections. The name
        is always the same, so that the command of a trial is the same one after a crash."""
        wish = {"locks": self._locks, "owner": OWNER, **more}
        try:
            answer = self._system.call("guards.acquire_lock", wish)
        except KernelError as problem:
            if problem.code == "ERR_LOCKED":
                raise Refused("busy", problem.message) from None
            if problem.code in _NOT_NOW:
                raise Refused("rests", problem.message, problem.code) from None
            if problem.code in ("ERR_EVOLUTION_OFF", "ERR_GROWTH_OFF"):
                raise Refused("off", problem.message) from None
            raise
        self._is_locked = True
        return answer

    def _let_go(self) -> None:
        if self._is_locked:
            wish: Json = {"locks": self._locks, "owner": OWNER}
            self._system.call("guards.release_lock", wish)
            self._is_locked = False

    def _make_runs(self, comparison: Amount) -> None:
        """The runs of this trial. The ones of a trial that has ended keep their names, and the
        next trial gets the next number. A trial that somebody has left in the middle goes on with
        the provider, the numbers and the time with which it began."""
        make_session(self._system, SESSION)
        lasts = self._lasts()
        enough = utc_text(self._clock.now() + min(ENOUGH_TIME, lasts / 2))
        ends = utc_text(self._clock.now() + lasts)
        writing = self._writing
        more = NOTHING if writing is None else writing.most
        number = 0
        while (begun := self._name(number)) is not None:
            if begun["state"] not in LAST_STATES:
                left = begun["contract"]
                is_left = self.candidate_id not in self._decided
                if is_left and left["deadline_utc"] >= enough:
                    comparison = _left_for(left["caps"], more, comparison)
                    ends, self._provider = left["deadline_utc"], provider_in(left)
                    break
                self.end(TOO_LATE if is_left else DECIDED)
            number += 1
        compares = [] if self._provider == NOBODY else [self._provider]
        if begun is None:
            providers = [*compares, *([] if writing is None else [writing.provider_id])]
            self._submit(self.asks, comparison.plus(more), providers, ends)
        if run_of(self._system, self.works) is None:
            self._submit(self.works, comparison, compares, ends)
        if writing is not None and run_of(self._system, writes_of(self.asks)) is None:
            self._submit(writes_of(self.asks), writing.most, [writing.provider_id], ends)

    def _lasts(self) -> timedelta:
        return timedelta(days=days_of(self._system, self._provider))

    def _name(self, number: int) -> Json | None:
        """Gives the runs the names of this number, and says what is there already."""
        self.asks = f"evolve-{self._key}-{number}"
        self.works = works_of(self.asks)
        return run_of(self._system, self.asks)

    @property
    def _origin(self) -> str:
        return "evolve_trial" if self._part.sha256 is not None else "growth_trial"

    def _submit(self, run_id: str, most: Amount, providers: list[str], ends: str) -> None:
        above, origin = (None, None) if run_id == self.asks else (self.asks, self._origin)
        goal = f"Try one change of {self._part.artifact_id} for {self._case.case_id}."
        submit(
            self._system, SESSION, run_id, goal, most, providers, ends, above=above, origin=origin
        )


def days_of(system: KernelClient, provider_id: str) -> float:
    """How long a trial may take. The kernel reads the file of the owner, and it stops when that
    cannot be used."""
    wish: Json = {"provider_id": provider_id, "tokens_high": 0}
    limits = system.call("guards.owner_budget", wish)["limits"]
    [days] = [float(one["value"]) for one in limits if one["path"] == MAX_DAYS]
    return days


def _left_for(caps: Json, writing: Amount, wanted: Amount) -> Amount:
    """What a trial has for its comparison, out of the limits of the run that asks for it."""
    most = caps.get("max_cost_usd")
    is_known = most is not None and writing.dollars is not None
    whole = Amount.of(most if is_known else None, caps["max_tokens"])
    left = whole.less(Amount(writing.dollars, writing.tokens or Tokens(0)))
    return Amount(left.dollars if is_known else wanted.dollars, left.tokens)
