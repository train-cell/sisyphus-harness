"""The 30-day account of one plugin (plan §10.7, H3, Appendix A `organ_metrics`).

An account is data. Its numbers come from the kernel: what real work did with a part and how many
runs had it at hand from `ledger.organ_usage`, the ring from `store.get_manifest`, and the parts of
the runs that go on now from their first event. A number that nobody could give stays None.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final, get_args

from harness_memory.curator.shelf import pages
from harness_memory.vault.index import Caller
from harness_protocol.client import KernelError
from harness_protocol.organ_generated import OrganKind

from harness_evolve.clock import utc_text
from harness_evolve.homeostasis.money import Money

Json = dict[str, Any]


@dataclass(frozen=True, slots=True)
class Account:
    """What the review knows about one plugin, over the last 30 days."""

    organ_id: str
    # None for a learned rule: it is no plugin, so the kernel keeps no account of it.
    kind: str | None
    provenance: str
    # From the ring that the kernel computed: ring_2b and ring_1 run, so they are executable.
    executable: bool
    ring: str | None
    state: str
    state_since: datetime
    pinned: bool
    installed_sha256: str
    # Runs in the window that used it, and how many of them failed.
    uses: int
    errors: int
    # Corrections of a person: it was used and should not have been, or the other way around.
    wrong: int
    missed: int
    # Runs in the window that had it at hand, whether they used it or not.
    offered: int
    # Some run of the window has said what it used. If none has, all these counts are unknown.
    reported: bool
    # A run that goes on now works with it.
    at_work: bool
    # Tokens that the plugin adds to each prompt, as its manifest declares them.
    prompt_cost_tokens: int | None
    # Tokens that it added to the prompt of the runs that used it, as they were measured.
    avg_prompt_tokens: int | None
    avg_wall_ms: int | None
    last_used: datetime | None
    used_by_job_within_400d: bool
    # The owner has said yes to a version that may use a secret.
    holds_secret_use: bool
    purpose: str
    # Plugins of the same kind that say nearly the same, by their words.
    overlap: tuple[str, ...] = field(default=())
    # The store cannot say what it is, so nothing is said about it. Its owner can still put it away.
    damaged: bool = False
    # Money of the prompt tokens, by the prices of the owner (`money.py`). Never added to tokens.
    money_usd_30d: float | None = None


@dataclass(frozen=True, slots=True)
class Problem:
    """What could not be looked at, so that nothing is dropped without a word. The code has its
    words beside the ones of the reasons."""

    code: str
    # The run, the file, the plugin or the number that the words are about.
    about: str
    # The code of whoever refused, when somebody did.
    error: str | None = None


@dataclass(frozen=True, slots=True)
class Reading:
    """Every part that homeostasis looks after, as the kernel showed it at one moment."""

    accounts: list[Account] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)
    # The account that the kernel holds for each plugin, as it was read.
    records: dict[str, Mapping[str, Any]] = field(default_factory=dict)

    @property
    def has_records(self) -> bool:
        """Without them every plugin looks new, so nothing may be decided or written for all."""
        return all(problem.code != "accounts_damaged" for problem in self.problems)


WINDOW: Final = timedelta(days=30)
# A scheduled job that used a plugin this long ago keeps it (the same as the curator's for skills).
SCHEDULED_FOR: Final = timedelta(days=400)
# The kind of organ of each kind of artifact. The kernel keeps its own table (`organ_kind`, in
# crates/harness-kernel/src/methods/promotion.rs); it is checked against the contract below.
ORGAN_OF_ARTIFACT: Final[Mapping[str, str]] = {
    "skill": "skill_hook",
    "hook": "skill_hook",
    "tokenizer_profile": "tokenizer",
    "tokenizer_codec": "tokenizer",
    "verifier_script": "toolpack",
    "mcp_policy": "toolpack",
    "cron_blueprint": "automation",
    "gateway_filter": "gateway",
    "context_policy": "memory_context",
    "compaction_template": "memory_context",
}
# Learned rules cost tokens like a plugin and are none (H3 has eight kinds). They are looked at too.
LEARNED: Final = "prompt_module"
# The curator's (§9.3), here and in the archive.
SKILL: Final = "skill"
AWAY: Final = frozenset({"archived", "disabled"})
_CONTRACT: Final = frozenset(get_args(OrganKind))
assert set(ORGAN_OF_ARTIFACT.values()) <= _CONTRACT, "an organ kind is not in organ.schema.json"

# A run that has just begun has not said yet what it works with.
JUST_BEGUN: Final = timedelta(hours=1)
OPEN_RUNS: Final = 500
FIRST_EVENTS: Final = 20
_DIGEST: Final = re.compile(r"[0-9a-f]{64}")


def read(system: Caller, app_home: Path, now: datetime, *, money: Money | None = None) -> Reading:
    """The accounts of all parts that homeostasis looks after, as the kernel has them now."""
    usage = _usage(system, now - WINDOW)
    long_usage = _usage(system, now - SCHEDULED_FOR)
    found = Reading()
    records = found.records
    try:
        records |= {row["organ_id"]: row for row in pages(system, "ledger.organ_accounts")}
    except KernelError as problem:
        if problem.code != "ERR_INTERNAL":
            raise
        # One row in the ledger is damaged, and the kernel then gives none of them.
        found.problems.append(Problem("accounts_damaged", "ledger.organ_accounts", problem.code))
    at_work = _at_work(system, now, found.problems)
    artifacts = app_home / "store" / "artifacts"
    seen: set[str] = set()
    for entry in pages(system, "store.list_artifacts"):
        organ_id, sha256 = str(entry["artifact_id"]), entry["current_sha256"]
        if sha256 is None:
            continue
        ask = {"artifact_id": organ_id, "sha256": sha256}
        manifest: Mapping[str, Any] | None = None
        try:
            manifest = system.call("store.get_manifest", ask)
        except KernelError as problem:
            if problem.code == "ERR_NOT_FOUND":
                # Somebody has put it away since the list was made.
                continue
        seen.add(organ_id)
        record = records.get(organ_id)
        if manifest is None:
            kind = None if record is None else str(record["organ_kind"])
        else:
            kind = ORGAN_OF_ARTIFACT.get(str(manifest["kind"]))
            if manifest["kind"] == SKILL or (kind is None and manifest["kind"] != LEARNED):
                continue
        ring = None if manifest is None else str(manifest["ring"])
        said = (
            _Said()
            if manifest is None
            else _declared(artifacts / organ_id / "versions" / str(sha256), manifest)
        )
        # The store is believed: what is live there is not put away, whatever the account says. And
        # another version than the one of the account is a new one: nothing was seen of it yet.
        is_known = (
            record is not None
            and record["state"] not in AWAY
            and record["installed_sha256"] == sha256
        )
        use = usage.get(organ_id, {})
        numbers = _numbers(use, long_usage.get(organ_id, {}), record)
        measured = numbers["avg_prompt_tokens"]
        # Before any run has said what it had at hand, nobody knows what a plugin costs.
        paid = (
            money.of(organ_id, said.cost if measured is None else measured, numbers["offered"])
            if money is not None and usage
            else None
        )
        found.accounts.append(
            Account(
                organ_id=organ_id,
                kind=kind,
                provenance="" if manifest is None else str(manifest["origin"]["kind"]),
                executable=ring != "ring_2a",
                ring=ring,
                state=str(record["state"]) if record is not None and is_known else "active",
                state_since=_moment(record["state_since_utc"])
                if record is not None and is_known
                else now,
                pinned=record is not None and bool(record["pinned"]),
                installed_sha256=str(sha256),
                reported=bool(usage),
                at_work=at_work is None or organ_id in at_work,
                prompt_cost_tokens=said.cost,
                # What only is text got into use without anybody, so its own words give it nothing.
                holds_secret_use=said.asks_for_a_secret and ring != "ring_2a",
                purpose=said.purpose,
                **numbers,
                money_usd_30d=paid,
                damaged=manifest is None,
            )
        )
    for state, organ_id in _put_away(system):
        if organ_id in seen:
            continue
        manifest = _archived(app_home / "store" / "archives" / organ_id)
        if manifest is not None and manifest["kind"] == SKILL:
            continue
        # One that somebody has put away through the store has no account, and stands here too.
        gone = records.get(organ_id, {})
        kind = gone.get("organ_kind")
        if manifest is not None:
            kind = ORGAN_OF_ARTIFACT.get(str(manifest["kind"]))
        found.accounts.append(
            Account(
                organ_id=organ_id,
                kind=kind,
                provenance=str(gone.get("provenance", ""))
                if manifest is None
                else str(manifest["origin"]["kind"]),
                executable=False,
                ring=None,
                state=state,
                state_since=_moment(gone["state_since_utc"]) if gone.get("state") == state else now,
                pinned=bool(gone.get("pinned")),
                installed_sha256=str(gone.get("installed_sha256", ""))
                if manifest is None
                else str(manifest["sha256"]),
                reported=bool(usage),
                at_work=False,
                prompt_cost_tokens=None,
                holds_secret_use=False,
                purpose="",
                **_numbers(usage.get(organ_id, {}), long_usage.get(organ_id, {}), gone),
            )
        )
    return found


def _numbers(
    use: Mapping[str, Any], long_use: Mapping[str, Any], record: Mapping[str, Any] | None
) -> Json:
    # The last use stays known when it has left the window.
    last = long_use.get("last_used_utc") or (record or {}).get("last_used_utc")
    return {
        "uses": int(use.get("uses", 0)),
        "errors": int(use.get("errors", 0)),
        "wrong": int(use.get("wrong", 0)),
        "missed": int(use.get("missed", 0)),
        "offered": int(use.get("offered", 0)),
        "avg_prompt_tokens": use.get("avg_prompt_tokens"),
        "avg_wall_ms": use.get("avg_wall_ms"),
        "last_used": _moment(last) if last else None,
        "used_by_job_within_400d": bool(long_use.get("last_used_by_cron_utc")),
    }


def _usage(system: Caller, since: datetime) -> dict[str, Mapping[str, Any]]:
    rows = system.call("ledger.organ_usage", {"since_utc": utc_text(since)})
    return {str(row["organ_id"]): row for row in rows}


def _put_away(system: Caller) -> list[tuple[str, str]]:
    """The parts in the archive, and which of them the owner has turned off."""
    away: dict[str, str] = {}
    cursor = None
    while True:
        page = system.call("store.list_organs", {"limit": 200, "cursor": cursor})
        away |= dict.fromkeys(page["items"], "archived")
        away |= dict.fromkeys(page["disabled"], "disabled")
        cursor = page["next_cursor"]
        if cursor is None:
            return [(state, organ_id) for organ_id, state in sorted(away.items())]


def _archived(folder: Path) -> Mapping[str, Any] | None:
    """The manifest of the version that was in use when it was put away, which the kernel gives only
    of what is live. None when it does not read."""
    try:
        sha256 = (folder / "current").read_text(encoding="utf-8").strip()
        if not _DIGEST.fullmatch(sha256):
            return None
        found = json.loads((folder / "manifests" / f"{sha256}.json").read_bytes())
    except (OSError, ValueError):
        return None
    is_whole = isinstance(found, dict) and {"kind", "origin", "sha256"} <= found.keys()
    return found if is_whole and isinstance(found["origin"], dict) else None


def _at_work(system: Caller, now: datetime, problems: list[Problem]) -> frozenset[str] | None:
    """The parts of the runs that have not ended. None: a run is there of which nobody knows what it
    works with, so it may be any of them."""
    runs = system.call("run.list", {"open": True, "limit": OPEN_RUNS})["runs"]
    if len(runs) >= OPEN_RUNS:
        problems.append(Problem("many_runs", str(OPEN_RUNS)))
        return None
    parts: set[str] = set()
    is_known = True
    for run in runs:
        ask = {"run_id": run["run_id"], "after_seq": 0, "limit": FIRST_EVENTS}
        try:
            events = system.call("run.events", ask)["events"]
            named = _named_in([event["payload"] for event in events])
        except (KernelError, ValueError):
            # A person can end it by its name. Until then nobody takes anything away from it.
            problems.append(Problem("unreadable_run", str(run["run_id"])))
            is_known = False
            continue
        if named is not None:
            parts |= named
        elif now - _moment(run["created_at"]) < JUST_BEGUN:
            is_known = False
        # One that never began will take what is live when it does.
    return frozenset(parts) if is_known else None


def _named_in(payloads: Iterable[Any]) -> set[str] | None:
    """The parts that a run has named at its beginning. None when it has not begun yet."""
    setup = next(
        (one for one in payloads if isinstance(one, dict) and one.get("phase") == "setup"), None
    )
    if setup is None:
        return None
    named = setup.get("parts", [])
    if not isinstance(named, list) or not all(
        isinstance(part, dict) and isinstance(part.get("id"), str) for part in named
    ):
        raise ValueError("the parts of a run do not read")
    return {part["id"] for part in named}


@dataclass(frozen=True, slots=True)
class _Said:
    """What a plugin says of itself in the version that is in use. Its own words are data: they are
    shown and compared, and none of them keeps it or puts it away."""

    purpose: str = ""
    cost: int | None = None
    asks_for_a_secret: bool = False


def _declared(version: Path, manifest: Mapping[str, Any]) -> _Said:
    listed = next((file for file in manifest["files"] if file["path"] == "organ.json"), None)
    if listed is None:
        return _Said()
    try:
        written = (version / "organ.json").read_bytes()
        if hashlib.sha256(written).hexdigest() != listed["sha256"]:
            return _Said()
        found = json.loads(written)
    except (OSError, ValueError):
        return _Said()
    if not isinstance(found, dict):
        return _Said()
    purpose, cost, grants = (
        found.get(name) for name in ("purpose", "prompt_cost_tokens", "permissions")
    )
    names: Iterable[Any] = (
        grant.get("permission")
        for grant in (grants if isinstance(grants, list) else [])
        if isinstance(grant, dict)
    )
    return _Said(
        purpose if isinstance(purpose, str) else "",
        cost if type(cost) is int and cost >= 0 else None,
        "secret_use" in names,
    )


def _moment(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(UTC)
