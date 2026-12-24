"""The review of the plugins: the account of each, the decision by the rules, and what the kernel is
asked to do (plan §10.7, H3, §10.6).

Automatic changes happen only when the switch `evolve.homeostasis` is on (it is off by default),
the kill switch lets evolution run, and the gate lets automatic promotion run. Without the gate a
plugin that should go is a proposal. A person approves an archive, and only a person undoes one.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Final

from harness_memory.vault.index import Caller
from harness_protocol.client import KernelClient, KernelError

from harness_evolve import switches
from harness_evolve.clock import Clock, utc_text
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis.account import Account, read
from harness_evolve.homeostasis.overlap import twins, with_overlap
from harness_evolve.homeostasis.rules import AHEAD, Decision, decide

# The switch of the review. Off until the owner turns it on.
HOMEOSTASIS: Final = "evolve.homeostasis"
# The plugins that the owner keeps by name, such as backup and recovery: `{"protected": [...]}`.
PROTECTED: Final = "config/homeostasis.json"
# The fields of an account that the kernel keeps (`ledger.record_organ`).
_COUNTS: Final = ("invocations_30d", "errors_30d", "avg_prompt_tokens", "avg_wall_ms")


@dataclass(frozen=True, slots=True)
class Step:
    """A plugin that changed its state."""

    organ_id: str
    before: str
    after: str
    reason: str


@dataclass(frozen=True, slots=True)
class Proposal:
    """Something that a person decides. Nothing here is carried out by the review."""

    organ_id: str
    # archive, or merge with another plugin of the same kind
    kind: str
    reason: str
    with_: tuple[str, ...] = ()


@dataclass(slots=True)
class Review:
    switched_on: bool
    # True when the kill switch lets evolution run and the gate lets automatic promotion run.
    automatic: bool
    accounts: list[dict[str, Any]] = field(default_factory=list)
    steps: list[Step] = field(default_factory=list)
    proposals: list[Proposal] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)


class Homeostasis:
    def __init__(
        self, system: KernelClient, app_home: Path, clock: Clock, owner: Caller | None = None
    ) -> None:
        self._system = system
        self._app_home = app_home
        self._clock = clock
        self._owner = owner

    def accounts(self) -> Review:
        """What the review would decide now. Nothing is written, whatever the switch says."""
        return self._look(apply=False)

    def review(self) -> Review:
        """One look at every plugin. Called again at once, it changes nothing more."""
        return self._look(apply=True)

    def approve_archive(self, organ_id: str) -> Step:
        """A person says that this plugin goes into the archive. It is refused when it is pinned,
        when a session is running, or when the kill switch is on."""
        owner = self._need_owner()
        now = self._clock.now()
        reading = read(self._system, self._app_home, now)
        account = _named(reading.accounts, organ_id)
        if account.pinned:
            raise EvolveFailure("ERR_PINNED", f"{organ_id} is pinned; the owner lets it go first")
        if reading.running:
            raise EvolveFailure("ERR_IN_USE", f"{organ_id} may be in use by a running session")
        if not self._evolution_runs(self._system.call("guards.killswitch_status")):
            raise EvolveFailure("ERR_KILL_SWITCH", "the kill switch is on: nothing is archived")
        owner.call("store.archive_organ", {"artifact_id": organ_id})
        self._write(account, "archived", now)
        return Step(organ_id, account.state, "archived", "a person approved the archive")

    def restore(self, organ_id: str) -> Step:
        """A person brings an archived plugin back, with the same bytes. Works with the kill switch
        on, because undoing is never refused by the switches."""
        owner = self._need_owner()
        now = self._clock.now()
        reading = read(self._system, self._app_home, now)
        record = reading.records.get(organ_id)
        if record is None:
            raise EvolveFailure("ERR_NOT_FOUND", f"there is no plugin {organ_id!r}")
        owner.call("store.restore_organ", {"artifact_id": organ_id})
        account = _named(reading.accounts, organ_id)
        self._write(account, "active", now)
        return Step(organ_id, str(record["state"]), "active", "a person brought it back")

    # What the review does

    def _look(self, *, apply: bool) -> Review:
        now = self._clock.now()
        switched = switches.is_on(self._system, HOMEOSTASIS)
        apply = apply and switched
        automatic = self._automatic()
        done = Review(switched_on=switched, automatic=automatic)
        protected, problem = self._protected()
        if problem is not None:
            # A list that cannot be read protects nobody by name: nothing is decided at all.
            done.problems.append(problem)
            return done
        reading = read(self._system, self._app_home, now)
        done.problems += reading.problems
        found = twins(self._system, reading.accounts)
        for account in with_overlap(reading.accounts, found):
            decision = decide(
                account,
                now,
                automatic=automatic,
                running=reading.running,
                protected=protected,
            )
            done.accounts.append(_shown(account, decision, applied=apply))
            if apply:
                self._apply(account, decision, now, reading.records.get(account.organ_id), done)
        for pair in found:
            done.proposals.append(
                Proposal(
                    pair.one,
                    "merge",
                    f"{pair.likeness:.0%} of what they say is the same",
                    (pair.other,),
                )
            )
        return done

    def _apply(
        self,
        account: Account,
        decision: Decision,
        now: datetime,
        record: Mapping[str, Any] | None,
        done: Review,
    ) -> None:
        action = decision.action
        if action in ("defer", "activate"):
            after = "lazy" if action == "defer" else "active"
            self._write(account, after, now)
            done.steps.append(Step(account.organ_id, account.state, after, decision.reason))
        elif action == "archive":
            self._archive(account, decision, now, done)
        elif action == "propose_archive":
            done.proposals.append(Proposal(account.organ_id, "archive", decision.reason))
        else:
            self._keep(account, now, record)

    def _archive(self, account: Account, decision: Decision, now: datetime, done: Review) -> None:
        try:
            self._system.call("store.archive_organ", {"artifact_id": account.organ_id})
        except KernelError as problem:
            # The kernel's refusal is named in the review; nothing else changes.
            done.problems.append(
                f"{account.organ_id}: the store did not archive it: {problem.code}"
            )
            return
        self._write(account, "archived", now)
        done.steps.append(Step(account.organ_id, account.state, "archived", decision.reason))

    def _keep(self, account: Account, now: datetime, record: Mapping[str, Any] | None) -> None:
        """Keeps the state. Records a new plugin, starts the count again after a clock that went
        back, and writes the numbers only when they have changed."""
        if record is None:
            self._write(account, account.state, now)
            return
        if account.state_since > now + AHEAD:
            self._write(account, account.state, now)
            return
        report = _report(account, account.state, account.state_since)
        if any(record.get(name) != value for name, value in report.items()):
            self._write(account, account.state, account.state_since)

    def _write(self, account: Account, state: str, since: datetime) -> None:
        self._system.call("ledger.record_organ", _report(account, state, since))

    # What the review reads

    def _automatic(self) -> bool:
        """Automatic changes need the kill switch to let evolution run, and the gate to be open."""
        status = self._system.call("guards.killswitch_status")
        return self._evolution_runs(status) and bool(status["autopromote"]["may_promote"])

    @staticmethod
    def _evolution_runs(status: dict[str, Any]) -> bool:
        """The kill switch is on when it stops evolution, or when its file is damaged."""
        return bool(status["evolution_enabled"]) and status["fault"] is None

    def _protected(self) -> tuple[frozenset[str], str | None]:
        path = self._app_home / PROTECTED
        if not path.exists():
            return frozenset(), None
        try:
            found = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return frozenset(), f"{PROTECTED} cannot be read: nothing is decided"
        names = found.get("protected") if isinstance(found, dict) else None
        if not (isinstance(names, list) and all(isinstance(name, str) for name in names)):
            return frozenset(), f"{PROTECTED} is not a list of plugins: nothing is decided"
        return frozenset(names), None

    def _need_owner(self) -> Caller:
        if self._owner is None:
            raise EvolveFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        return self._owner


def _named(accounts: list[Account], organ_id: str) -> Account:
    for account in accounts:
        if account.organ_id == organ_id:
            return account
    raise EvolveFailure("ERR_NOT_FOUND", f"there is no plugin {organ_id!r}")


def _report(account: Account, state: str, since: datetime) -> dict[str, Any]:
    """The account as the kernel takes it (`OrganReport`)."""
    return {
        "organ_id": account.organ_id,
        "organ_kind": account.kind,
        "provenance": account.provenance,
        "state": state,
        "state_since_utc": utc_text(since),
        "invocations_30d": account.uses,
        "errors_30d": account.errors,
        "avg_prompt_tokens": account.avg_prompt_tokens or 0,
        "avg_wall_ms": account.avg_wall_ms or 0,
        "last_used_utc": utc_text(account.last_used) if account.last_used else None,
        "installed_sha256": account.installed_sha256,
    }


def _shown(account: Account, decision: Decision, *, applied: bool) -> dict[str, Any]:
    return {
        "organ_id": account.organ_id,
        "kind": account.kind,
        "state": account.state,
        "ring": account.ring,
        "pinned": account.pinned,
        "action": decision.action,
        "reason": decision.reason,
        "applied": applied,
        "numbers": dict(decision.numbers),
        "overlap": list(account.overlap),
        "money_usd_30d": account.money_usd_30d,
        "purpose": account.purpose,
    }
