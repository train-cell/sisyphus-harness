"""The review of the plugins: the account of each, the decision by the rules, and what the kernel is
asked to do (plan §10.7, H3, §10.6).

The review changes something only when the switch `evolve.homeostasis` is on (it is off by default).
While evolution runs, it defers and marks by itself, because that takes nothing away. It puts a
plugin of text into the archive only while the gate lets automatic changes through, too, and the
kernel looks at both once more. Everything else is a proposal, and it is made anew by each review:
nothing remembers one that is not true any more. A person approves an archive, and only a person
undoes one. Both work with every switch off (Appendix B).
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
from harness_evolve.homeostasis.account import AWAY, WINDOW, Account, Problem, Reading, read
from harness_evolve.homeostasis.money import Money
from harness_evolve.homeostasis.overlap import twins, with_overlap
from harness_evolve.homeostasis.rules import AHEAD, Decision, Reason, decide

# The switch of the review. Off until the owner turns it on.
HOMEOSTASIS: Final = "evolve.homeostasis"
# The plugins that the owner keeps by name, such as backup and recovery: `{"protected": [...]}`.
PROTECTED: Final = "config/homeostasis.json"
_AFTER: Final = {"defer": "lazy", "mark_stale": "stale", "activate": "active"}
_PROPOSES: Final = {"propose_archive": "archive", "propose_undo": "undo"}


@dataclass(frozen=True, slots=True)
class Step:
    """A plugin that changed its state."""

    organ_id: str
    before: str
    after: str
    reason: str
    numbers: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Proposal:
    """Something that a person decides. Nothing here is carried out by the review."""

    organ_id: str
    # archive, undo (a learned rule), or merge with another plugin of the same kind
    kind: str
    reason: str
    numbers: Mapping[str, Any]
    with_: tuple[str, ...] = ()


@dataclass(slots=True)
class Review:
    switched_on: bool
    # The kill switch lets evolution run. Without it nothing moves, whatever the switch above says.
    evolves: bool
    # The gate lets automatic changes through, too.
    automatic: bool
    accounts: list[dict[str, Any]] = field(default_factory=list)
    steps: list[Step] = field(default_factory=list)
    proposals: list[Proposal] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)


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
        """A person says that this plugin goes into the archive. A pinned one stays, and so does
        one that a run works with at this moment."""
        owner = self._need_owner()
        now = self._clock.now()
        reading = read(self._system, self._app_home, now)
        account = _named(reading, organ_id)
        if account.state in AWAY:
            code = "ERR_ARCHIVED" if account.state == "archived" else "ERR_ORGAN_DISABLED"
            raise EvolveFailure(code, f"{organ_id} is {account.state} already")
        if account.pinned:
            raise EvolveFailure("ERR_PINNED", f"{organ_id} is pinned; the owner lets it go first")
        if account.at_work:
            raise EvolveFailure("ERR_IN_USE", f"a run may work with {organ_id} now")
        owner.call("store.archive_organ", {"artifact_id": organ_id})
        self._write(account, "archived", now, reading)
        return Step(organ_id, account.state, "archived", "owner")

    def restore(self, organ_id: str) -> Step:
        """A person brings back what was put away or turned off, with the same bytes."""
        owner = self._need_owner()
        reading = read(self._system, self._app_home, self._clock.now())
        before = _named(reading, organ_id)
        known = reading.records.get(organ_id, {}).get("state")
        if before.state in AWAY and before.state != known and not before.pinned:
            # The owner has put it away at the store, and no review has looked since. The account
            # hears of it now, or nobody could say later that it was away.
            self._write(before, before.state, before.state_since, reading)
        back = "store.enable_organ" if before.state == "disabled" else "store.restore_organ"
        owner.call(back, {"artifact_id": organ_id})
        # What it is stands in its manifest, which the kernel gives again now.
        now = self._clock.now()
        reading = read(self._system, self._app_home, now)
        for account in reading.accounts:
            if account.organ_id == organ_id:
                self._write(account, "active", now, reading)
        return Step(organ_id, before.state, "active", "owner")

    # What the review does

    def _look(self, *, apply: bool) -> Review:
        now = self._clock.now()
        switched = switches.is_on(self._system, HOMEOSTASIS)
        apply = apply and switched
        evolves, automatic = self._may()
        done = Review(switched_on=switched, evolves=evolves, automatic=automatic)
        protected = self._protected()
        money = Money(self._system, self._app_home, now - WINDOW)
        reading = read(self._system, self._app_home, now, money=money)
        done.problems += reading.problems
        # Without the list or the accounts nothing is written. The person still sees what there is.
        apply = apply and protected is not None and reading.has_records
        if protected is None:
            done.problems.append(Problem("list_damaged", PROTECTED))
        found = [] if protected is None else twins(self._system, reading.accounts)
        for account in with_overlap(reading.accounts, found):
            decision = decide(account, now, automatic=automatic, protected=protected)
            done.accounts.append(_shown(account, decision, applied=apply))
            wants = _PROPOSES.get(decision.action)
            if wants is not None:
                done.proposals.append(
                    Proposal(account.organ_id, wants, decision.reason, decision.numbers)
                )
            if apply:
                # A weak plugin waits while evolution is off. What comes back never waits.
                may = evolves or decision.action == "activate"
                self._apply(account, decision, now, reading, done, may=may)
        for pair in found:
            alike = {"likeness": pair.likeness}
            done.proposals.append(Proposal(pair.one, "merge", "alike", alike, (pair.other,)))
        return done

    def _apply(
        self,
        account: Account,
        decision: Decision,
        now: datetime,
        reading: Reading,
        done: Review,
        *,
        may: bool,
    ) -> None:
        after = _AFTER.get(decision.action) if may else None
        if after is not None:
            self._write(account, after, now, reading)
            done.steps.append(_step(account, after, decision))
        elif decision.action == "archive":
            self._archive(account, decision, now, reading, done)
        else:
            self._keep(account, now, reading)

    def _archive(
        self, account: Account, decision: Decision, now: datetime, reading: Reading, done: Review
    ) -> None:
        try:
            self._system.call("store.archive_organ", {"artifact_id": account.organ_id})
        except KernelError as problem:
            if problem.code == "ERR_HUMAN_DRIFT_DETECTED":
                # Somebody has edited it, so somebody wants it. Only that person can say.
                edited = Proposal(account.organ_id, "archive", Reason.EDITED, decision.numbers)
                done.proposals.append(edited)
            elif problem.code != "ERR_NOT_FOUND":
                # Without it, another review was faster, and it is in the archive already.
                done.problems.append(Problem("not_put_away", account.organ_id, problem.code))
            return
        self._write(account, "archived", now, reading)
        done.steps.append(_step(account, "archived", decision))

    def _keep(self, account: Account, now: datetime, reading: Reading) -> None:
        """Keeps the state. Records a new plugin, starts the count again after a clock that went
        back, and writes the numbers only when they have changed."""
        if account.pinned and account.state in AWAY:
            # The owner has pinned it in the archive, and the kernel takes no word about that.
            return
        record = reading.records.get(account.organ_id)
        if record is None or account.state_since > now + AHEAD:
            self._write(account, account.state, now, reading)
            return
        report = _report(account, account.state, account.state_since, record)
        if account.kind is not None and any(
            record.get(name) != value for name, value in report.items()
        ):
            self._system.call("ledger.record_organ", report)

    def _write(self, account: Account, state: str, since: datetime, reading: Reading) -> None:
        if account.kind is None:
            # A learned rule, or files that do not read. The kernel keeps accounts of plugins.
            return
        record = reading.records.get(account.organ_id)
        self._system.call("ledger.record_organ", _report(account, state, since, record))

    # What the review reads

    def _may(self) -> tuple[bool, bool]:
        """Whether evolution runs, and whether the gate lets automatic changes through. A switch
        whose file is missing or damaged is off (Appendix B)."""
        status = self._system.call("guards.killswitch_status", {})
        evolves = bool(status["evolution_enabled"])
        return evolves, evolves and bool(status["autopromote"]["may_promote"])

    def _protected(self) -> frozenset[str] | None:
        """The names in the list of the owner. None when it is there and does not read."""
        try:
            found = json.loads((self._app_home / PROTECTED).read_text(encoding="utf-8"))
        except FileNotFoundError:
            return frozenset()
        except (OSError, ValueError):
            return None
        names = found.get("protected") if isinstance(found, dict) else None
        if not (isinstance(names, list) and all(isinstance(name, str) for name in names)):
            return None
        return frozenset(names)

    def _need_owner(self) -> Caller:
        if self._owner is None:
            raise EvolveFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        return self._owner


def _named(reading: Reading, organ_id: str) -> Account:
    for account in reading.accounts:
        if account.organ_id == organ_id:
            if account.kind is None and account.state == "active" and not account.damaged:
                raise EvolveFailure("ERR_NO_PLUGIN", f"{organ_id} is a learned rule: undo it")
            return account
    raise EvolveFailure("ERR_NOT_FOUND", f"there is no plugin {organ_id!r}")


def _step(account: Account, after: str, decision: Decision) -> Step:
    return Step(account.organ_id, account.state, after, decision.reason, decision.numbers)


def _report(
    account: Account, state: str, since: datetime, record: Mapping[str, Any] | None
) -> dict[str, Any]:
    """The account as the kernel takes it (`OrganReport`). Its averages are numbers and nothing else
    (Appendix A), and are 0 while there is no use. One that is used and that nobody has measured
    keeps the number that it had."""

    def average(name: str, measured: int | None) -> int:
        if measured is not None:
            return measured
        return int(record[name]) if record is not None and account.uses > 0 else 0

    return {
        "organ_id": account.organ_id,
        "organ_kind": account.kind,
        "provenance": account.provenance,
        "state": state,
        "state_since_utc": utc_text(since),
        "invocations_30d": account.uses,
        "errors_30d": account.errors,
        "avg_prompt_tokens": average("avg_prompt_tokens", account.avg_prompt_tokens),
        "avg_wall_ms": average("avg_wall_ms", account.avg_wall_ms),
        "last_used_utc": utc_text(account.last_used) if account.last_used else None,
        "installed_sha256": account.installed_sha256,
    }


def _shown(account: Account, decision: Decision, *, applied: bool) -> dict[str, Any]:
    return {
        "organ_id": account.organ_id,
        "kind": account.kind,
        "state": account.state,
        "state_since_utc": utc_text(account.state_since),
        "ring": account.ring,
        "pinned": account.pinned,
        "at_work": account.at_work,
        "action": decision.action,
        "reason": decision.reason,
        "applied": applied,
        "numbers": dict(decision.numbers),
        "last_used_utc": utc_text(account.last_used) if account.last_used else None,
        "overlap": list(account.overlap),
        "purpose": account.purpose,
    }
