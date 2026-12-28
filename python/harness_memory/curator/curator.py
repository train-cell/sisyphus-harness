"""The curator: it keeps the account of every skill and puts aside what nobody uses (plan §9.3, H9).

    active ── 14 days without use ──> stale ── 30 days without use ──> archived
       ^                                │                                 │
       └────────── used again ──────────┘<────────── restored ────────────┘

A stale skill is no longer named in the prompt. An archived one cannot be used until it is restored,
with the same bytes. Nothing is ever deleted. What the person pinned and what a scheduled job uses
stays as it is. A review never takes two steps at once, so a clock that jumps, or a machine that was
off for two months, puts nothing away in one go. As long as nobody has counted for all these days
what tasks use, no skill is called unused (`counted.py`).
"""

from __future__ import annotations

from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Final

from harness_protocol.client import KernelError

from harness_memory.curator import alike
from harness_memory.curator.catalog import Catalog
from harness_memory.curator.choose import Chooser
from harness_memory.curator.counted import ACCOUNT, Uncounted, why_uncounted
from harness_memory.curator.jobs import Jobs, of_jobs
from harness_memory.curator.shelf import INSTALLED, Problem, Shelf, Sources, pages
from harness_memory.curator.skill import Skill
from harness_memory.curator.words import Words
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Caller, Json
from harness_memory.vault.times import text_of

STALE_AFTER: Final = timedelta(days=14)
AWAY_AFTER: Final = timedelta(days=30)
# A job may run once a year, and what it used then it needs again.
OF_A_JOB: Final = timedelta(days=400)
# Two clocks may differ by a little. More than this is a clock that jumped.
AHEAD: Final = timedelta(hours=1)
# From here on two skills count as nearly the same.
ALIKE: Final = 0.5
# What the ledger says about an account itself. Nobody reports it.
NOT_OURS: Final = ("pinned", "state_before")
_COUNTS: Final = ("invocations_30d", "errors_30d", "avg_prompt_tokens", "avg_wall_ms")


@dataclass(frozen=True, slots=True)
class Step:
    """A skill that got another state."""

    skill: str
    before: str
    now: str
    reason: str
    # The curator did it by itself, because nobody has used the skill.
    is_unused: bool = False


@dataclass(frozen=True, slots=True)
class Proposal:
    """Something that the curator may not do by itself. A person or the gate decides it."""

    # archive or merge
    kind: str
    skills: list[str]
    reason: str


@dataclass(frozen=True, slots=True)
class Account:
    """What the person sees about one skill."""

    skill: str
    name: str
    source: str
    state: str
    pinned: bool
    uses: int
    errors: int
    # What the person said: it should not have been used, or it should have been.
    wrong: int
    missed: int
    prompt_tokens: int
    wall_ms: int
    last_used: str | None


@dataclass(frozen=True, slots=True)
class _Facts:
    version: str
    provenance: str
    # Nothing in it runs (Ring 2A).
    only_text: bool


@dataclass(slots=True)
class Review:
    accounts: list[Account] = field(default_factory=list)
    steps: list[Step] = field(default_factory=list)
    proposals: list[Proposal] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)
    # Why no skill was called unused in this look, or None.
    uncounted: Uncounted | None = None


class Curator:
    def __init__(self, sources: Sources, system: Caller, owner: Caller | None = None) -> None:
        self._sources = sources
        self._system = system
        self._owner = owner

    def accounts(self) -> dict[str, Json]:
        return {
            account["organ_id"]: account
            for account in pages(self._system, "ledger.organ_accounts")
            if account["organ_kind"] == "skill_hook"
        }

    def put_away(self) -> dict[str, str]:
        """What the store has in its archive, by its ID: `archived`, or `disabled` when the owner
        turned it off."""
        cursor: str | None = None
        away: dict[str, str] = {}
        while True:
            page = self._system.call("store.list_organs", {"limit": 200, "cursor": cursor})
            away |= dict.fromkeys(page["items"], "archived")
            away |= dict.fromkeys(page["disabled"], "disabled")
            cursor = page["next_cursor"]
            if cursor is None:
                return away

    # The review

    def look(self, now: datetime) -> Review:
        """The review for whoever does not know whether the use of skills is counted."""
        return self.review(now, why_uncounted(self._system, now))

    def review(self, now: datetime, uncounted: Uncounted | None = None) -> Review:
        """One look at every skill. Called again at once it changes nothing."""
        shelf = self._sources.read()
        accounts, away = self.accounts(), self.put_away()
        since = text_of(now - ACCOUNT)
        usage = {
            use["organ_id"]: use
            for use in self._system.call("ledger.organ_usage", {"since_utc": since})
        }
        jobs = of_jobs(self._system)
        for_jobs = self._for_jobs(jobs, Catalog(shelf, accounts, away), now)
        done = Review(problems=list(shelf.problems), uncounted=uncounted)
        if jobs.problem:
            done.problems.append(
                Problem("scheduled jobs", "ERR_SKILL_JOBS", f"nothing is put away: {jobs.problem}")
            )
        may_put_away = self._may_put_away()
        for skill in shelf.skills:
            old, use = accounts.get(skill.id), usage.get(skill.id, {})
            facts = self._facts(skill)
            if old is not None and _is_away(old) and skill.source == INSTALLED:
                # Somebody brought it back at the store itself.
                old = self._record(old, "active", now)
            by_job = (
                bool(use.get("last_used_by_cron_utc")) or jobs.use(skill) or skill.id in for_jobs
            )
            state, reason = _next(
                old, use, facts.version, now, is_kept=by_job, is_counted=uncounted is None
            )
            if state == "archived" and old is not None and old["state"] != "archived":
                wall = jobs.problem or self._put_away(skill, facts, may_put_away)
                if wall:
                    state = "stale"
                    if not jobs.problem:
                        done.proposals.append(Proposal("archive", [skill.id], f"{reason}; {wall}"))
            stored = self._write(skill, facts, old, use, state, now)
            if old is not None and old["state"] != stored["state"]:
                is_unused = stored["state"] in ("stale", "archived")
                done.steps.append(Step(skill.id, old["state"], stored["state"], reason, is_unused))
            done.accounts.append(_shown(skill, stored, use))
        for skill_id in sorted(away):
            self._note_away(accounts.get(skill_id), away[skill_id], now, done)
        done.proposals += self._twins(shelf, None if uncounted else usage)
        return done

    def _for_jobs(self, jobs: Jobs, catalog: Catalog, now: datetime) -> set[str]:
        """What jobs used in the last year, and what would be chosen for them by their goals: a job
        that has never run needs its skill as well."""
        if not jobs.number:
            return set()
        since = {"since_utc": text_of(now - OF_A_JOB)}
        used = self._system.call("ledger.organ_usage", since)
        needed = {use["organ_id"] for use in used if use["last_used_by_cron_utc"]}
        chooser = Chooser(catalog, Words(self._system))
        for goal in jobs.goals:
            # intentionally ignored: a name after a slash that two skills share keeps both of them
            with suppress(MemoryFailure):
                choice = chooser.choose(goal)
                needed |= {choice.skill, *choice.others}
        return needed

    def _may_put_away(self) -> bool:
        """Whether the owner lets the harness change what only is text, without asking."""
        switches = self._system.call("guards.killswitch_status")
        return bool(switches["autopromote"]["may_promote"])

    def _facts(self, skill: Skill) -> _Facts:
        """What is there now. A change by hand gives another version."""
        if skill.source != INSTALLED:
            return _Facts(skill.sha256, "upstream", only_text=True)
        found = self._system.call("store.check_drift", {"artifact_id": skill.id})
        ref = {"artifact_id": skill.id, "sha256": found["promoted"]}
        manifest = self._system.call("store.get_manifest", ref)
        return _Facts(
            found["live"] or skill.sha256, manifest["origin"]["kind"], manifest["ring"] == "ring_2a"
        )

    def _put_away(self, skill: Skill, facts: _Facts, may_put_away: bool) -> str:
        """Puts a skill away, or says why a person has to do it (§6.1, H3: what is only text goes
        by the automatic gate, and anything that runs needs a yes)."""
        if not may_put_away:
            return "automatic changes are off, so this is yours to decide"
        if not facts.only_text:
            return "it has files that run, so this is yours to decide"
        if skill.source == INSTALLED:
            try:
                self._system.call("store.archive_organ", {"artifact_id": skill.id})
            except KernelError as problem:
                return f"the store did not put it away: {problem.message}"
        return ""

    def _write(
        self, skill: Skill, facts: _Facts, old: Json | None, use: Json, state: str, now: datetime
    ) -> Json:
        is_same_state = (
            old is not None
            and old["state"] == state
            and old["installed_sha256"] == facts.version
            and not _is_ahead(old["state_since_utc"], now)
        )
        last = [moment for moment in (use.get("last_used_utc"), (old or {}).get("last_used_utc"))
                if moment and not _is_ahead(moment, now)]  # fmt: skip
        report: Json = {
            "organ_id": skill.id,
            "organ_kind": "skill_hook",
            "provenance": facts.provenance,
            "state": state,
            "state_since_utc": old["state_since_utc"] if old and is_same_state else text_of(now),
            "invocations_30d": use.get("uses", 0),
            "errors_30d": use.get("errors", 0),
            "avg_prompt_tokens": use.get("avg_prompt_tokens") or 0,
            "avg_wall_ms": use.get("avg_wall_ms") or 0,
            "last_used_utc": max(last, default=None),
            "installed_sha256": facts.version,
        }
        if old is not None and all(old[name] == value for name, value in report.items()):
            return old
        stored: Json = self._system.call("ledger.record_organ", report)
        return stored

    def _note_away(self, old: Json | None, state: str, now: datetime, done: Review) -> None:
        """Somebody else put it away, or a crash came between the store and the account."""
        if old is None or old["state"] == state or old["pinned"]:
            return
        self._record(old, state, now)
        why = {
            "archived": "it is in the archive of the store",
            "disabled": "the owner turned it off",
        }
        done.steps.append(Step(old["organ_id"], old["state"], state, why[state]))

    def _record(self, old: Json, state: str, now: datetime) -> Json:
        report = {name: value for name, value in old.items() if name not in NOT_OURS}
        report |= {"state": state, "state_since_utc": text_of(now)}
        stored: Json = self._system.call("ledger.record_organ", report)
        return stored

    def _twins(self, shelf: Shelf, usage: dict[str, Json] | None) -> list[Proposal]:
        """Skills that say nearly the same. Which one stays is a change like any other, so it goes
        through the gate. One that its person has pinned stays as it is. `usage` is None when nobody
        knows it."""
        words = Words(self._system)
        accounts = self.accounts()
        read = words.of([f"{skill.description}\n{skill.body}" for skill in shelf.skills])
        found = []
        for pair in alike.pairs([alike.marks(text) for text in read], ALIKE):
            both = [shelf.skills[pair.one], shelf.skills[pair.other]]
            if any(accounts.get(skill.id, {}).get("pinned") for skill in both):
                continue
            reason = f"{pair.likeness:.0%} of what they say is the same"
            if usage is not None:
                used = " and ".join(str(usage.get(skill.id, {}).get("uses", 0)) for skill in both)
                reason += f"; used {used} times in 30 days"
            found.append(Proposal("merge", [skill.id for skill in both], reason))
        return found

    # What a person decides

    def pin(self, skill_id: str, pinned: bool, now: datetime) -> Json:
        """A pinned skill is always named in the prompt. The harness neither puts it away nor
        proposes to change it (`skills lock`)."""
        if self._owner is None:
            raise MemoryFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        if skill_id not in self.accounts():
            self.look(now)
        account: Json = self._owner.call(
            "ledger.pin_organ", {"organ_id": skill_id, "pinned": pinned}
        )
        if pinned and account["state"] == "stale":
            account = self._record(account, "active", now)
        return account

    def archive(self, skill_id: str, now: datetime) -> Json:
        """Puts a skill away because a person says so."""
        if self._owner is None:
            raise MemoryFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        if skill_id not in self.accounts():
            self.look(now)
        old = self._account(skill_id)
        if old["pinned"]:
            raise MemoryFailure("ERR_SKILL_PINNED", f"{skill_id} is pinned; let it go first")
        if skill_id in self._sources.live():
            self._owner.call("store.archive_organ", {"artifact_id": skill_id})
        return self._record(old, "archived", now)

    def restore(self, skill_id: str, now: datetime) -> Json:
        """Brings a skill back with the same bytes. Its account begins again today. Somebody may
        have put it away because of what it says, so only a person brings it back."""
        if self._owner is None:
            raise MemoryFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        old = self._account(skill_id)
        away = self.put_away().get(skill_id)
        if away is not None:
            if old["state"] != away and not old["pinned"]:
                # No review has seen that it was away. The account hears of it first, or nobody
                # could say later that it came back.
                old = self._record(old, away, now)
            back = "store.enable_organ" if away == "disabled" else "store.restore_organ"
            self._owner.call(back, {"artifact_id": skill_id})
        elif not _is_away(old):
            raise MemoryFailure("ERR_INVALID_TRANSITION", f"{skill_id} is not put away")
        return self._record(old, "active", now)

    def _account(self, skill_id: str) -> Json:
        found = self.accounts().get(skill_id)
        if found is None:
            raise MemoryFailure("ERR_NOT_FOUND", f"there is no skill {skill_id!r:.80}")
        return found


def _is_away(account: Json) -> bool:
    return account["state"] in ("archived", "disabled")


def _next(
    old: Json | None, use: Json, version: str, now: datetime, *, is_kept: bool, is_counted: bool
) -> tuple[str, str]:
    """The state that follows from the account, and why. Without a count nobody is idle."""
    if old is None:
        return "active", "it is new here"
    state = str(old["state"])
    if _is_away(old):
        return state, "somebody has to restore it"
    if old["pinned"]:
        return "active", "it is pinned"
    if is_kept:
        return "active", "a scheduled job uses it"
    since = old["state_since_utc"]
    if _is_ahead(since, now):
        return "active", "the clock went back, so the count begins again"
    if version != old["installed_sha256"]:
        return "active", "it was changed"
    if use.get("missed"):
        return "active", "somebody said that it was missing"
    last = use.get("last_used_utc") or ""
    if state == "stale" and last > since:
        return "active", "it was used again"
    if not is_counted:
        return state, ""
    idle = now - _moment(max(since, last or since, old["last_used_utc"] or since))
    if state == "active" and idle >= STALE_AFTER:
        return "stale", f"nobody used it for {idle.days} days"
    if state == "stale" and now - _moment(since) >= AWAY_AFTER - STALE_AFTER:
        return "archived", f"nobody used it for {AWAY_AFTER.days} days"
    return state, ""


def _moment(text: str) -> datetime:
    return datetime.fromisoformat(text).astimezone(UTC)


def _is_ahead(text: str, now: datetime) -> bool:
    return _moment(text) > now + AHEAD


def _shown(skill: Skill, stored: Json, use: Json) -> Account:
    uses, errors, tokens, wall = (int(stored[name]) for name in _COUNTS)
    return Account(
        skill=skill.id,
        name=skill.name,
        source=skill.source,
        state=stored["state"],
        pinned=stored["pinned"],
        uses=uses,
        errors=errors,
        wrong=use.get("wrong", 0),
        missed=use.get("missed", 0),
        prompt_tokens=tokens,
        wall_ms=wall,
        last_used=stored["last_used_utc"],
    )
