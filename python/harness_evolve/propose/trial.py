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
from harness_evolve.observe.cases import Case
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import Part
from harness_evolve.propose.rank import NOTHING, Amount
from harness_evolve.propose.runs import (
    DECIDED,
    GONE,
    LAST_STATES,
    NOBODY,
    SESSION,
    TOO_LATE,
    candidate_of,
    close,
    provider_in,
    purse_for,
    purse_of,
    run_of,
    set_aside,
    works_of,
    writes_of,
)

OWNER: Final = "evolve"
# What the engine works on is the program itself. The home of the owner is never a project.
PROJECT: Final = "harness"
ROOT: Final = str(Path(__file__).resolve().parents[3])
# How many days the comparison may take, as the kernel shows the limits of the owner.
MAX_DAYS: Final = "/trials/max_days"
# With less time than this a trial that somebody has left is not worth going on with. A trial that
# is short from the beginning needs half of its time.
ENOUGH_TIME: Final = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class Refused(Exception):
    """The trial does not begin now. `code` is one of `REASONS` in `words.py`."""

    code: str
    why: str


@dataclass(frozen=True, slots=True)
class Writing:
    """A model that writes the change, and the most that its answer may use."""

    provider_id: str
    model_id: str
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
        caps = works["contract"]["caps"]
        held = Amount(caps.get("max_cost_usd"), caps["max_tokens"], 0.0)
        self.spent = held if self._writing is None else held.plus(self._writing.most)
        why = set_aside(purse_of(self._system, works), works) or self.purse_of_writer()[1]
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
        run_id = writes_of(self.asks)
        purse = purse_for(self._system, run_id, writing.provider_id, writing.model_id)
        return purse, purse.set_aside(run_id, Need(writing.most.tokens or 0, writing.most.dollars))

    def wrote(self, used: Amount) -> None:
        """A model can use more than was set aside for its answer. When nobody knows what it used,
        all of that stays charged."""
        assert self._writing is not None
        most = self._writing.most
        more_dollars = max(0.0, (used.dollars or 0.0) - (most.dollars or 0.0))
        more_tokens = max(0, (used.tokens or 0) - (most.tokens or 0))
        self.spent = self.spent.plus(Amount(more_dollars, more_tokens, 0.0))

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
            if problem.code in ("ERR_TRIAL_LIMIT", "ERR_COOLDOWN", "ERR_PAUSED"):
                raise Refused("rests", problem.message) from None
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
        self._make_session()
        lasts = self._lasts()
        enough = utc_text(self._clock.now() + min(ENOUGH_TIME, lasts / 2))
        ends = utc_text(self._clock.now() + lasts)
        writing = self._writing
        more = Amount(0.0, 0) if writing is None else writing.most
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
        """The kernel reads the file of the owner, and it stops when that cannot be used."""
        wish: Json = {"provider_id": self._provider, "tokens_high": 0}
        limits = self._system.call("guards.owner_budget", wish)["limits"]
        [days] = [one["value"] for one in limits if one["path"] == MAX_DAYS]
        return timedelta(days=days)

    def _name(self, number: int) -> Json | None:
        """Gives the runs the names of this number, and says what is there already."""
        self.asks = f"evolve-{self._key}-{number}"
        self.works = works_of(self.asks)
        return run_of(self._system, self.asks)

    @property
    def _origin(self) -> str:
        return "evolve_trial" if self._part.sha256 is not None else "growth_trial"

    def _make_session(self) -> None:
        """A job without a person has a conversation of its own, in which nobody speaks."""
        wish: Json = {
            "command_id": f"{SESSION}.create",
            "session_id": SESSION,
            "surface": "cron",
            "mode": "ask",
            "model_profile": "none",
            "project_id": PROJECT,
        }
        try:
            self._system.call("ledger.session_get", {"session_id": SESSION})
        except KernelError as problem:
            if problem.code != "ERR_NOT_FOUND":
                raise
            self._system.call("ledger.session_create", wish)

    def _submit(self, run_id: str, most: Amount, providers: list[str], ends: str) -> None:
        caps: Json = {"max_tokens": most.tokens}
        if most.dollars is not None:
            caps["max_cost_usd"] = most.dollars
        is_below = run_id != self.asks
        above = {"parent_run_id": self.asks, "origin_id": self._origin} if is_below else {}
        contract: Json = {
            "run_id": run_id,
            "session_id": SESSION,
            "project": {
                "project_id": PROJECT,
                "root": ROOT,
                "root_sha256": hashlib.sha256(ROOT.encode()).hexdigest(),
                "display_name": "harness",
            },
            "base_revision": None,
            "contract_revision": 1,
            "goal": f"Try one change of {self._part.artifact_id} for {self._case.case_id}.",
            "acceptance_checks": [
                {
                    "check_id": "gate",
                    "kind": "person",
                    "description": "the promotion gate decides",
                    "target": "promotion.evaluate",
                    "required": True,
                }
            ],
            "mode": "ask",
            "editable_scope": [],
            "tool_classes": [],
            "privacy": {"local_only": False, "allowed_providers": list(dict.fromkeys(providers))},
            "caps": caps,
            "deadline_utc": ends,
        }
        wish: Json = {"command_id": f"{run_id}.submit", "contract": contract, **above}
        self._system.call("run.submit", wish)


def _left_for(caps: Json, writing: Amount, wanted: Amount) -> Amount:
    """What a trial has for its comparison, out of the limits of the run that asks for it."""
    dollars = caps.get("max_cost_usd")
    if dollars is None or writing.dollars is None:
        dollars = wanted.dollars
    else:
        dollars -= writing.dollars
    return Amount(dollars, caps["max_tokens"] - (writing.tokens or 0))
