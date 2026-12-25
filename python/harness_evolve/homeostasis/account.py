"""The 30-day account of one plugin (plan §10.7, H3, Appendix A `organ_metrics`).

An account is data. Its numbers come from the kernel: what real work did with a part and how many
runs had it at hand from `ledger.organ_usage`, the ring from `store.get_manifest`, and the parts of
the runs that go on now from their first event. A number that nobody could give stays None.
"""

from __future__ import annotations

import hashlib
import json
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
    # Money of the prompt tokens, only with a price from the owner. It is never added to tokens.
    money_usd_30d: float | None = None


@dataclass(frozen=True, slots=True)
class Reading:
    """Every part that homeostasis looks after, as the kernel showed it at one moment."""

    accounts: list[Account] = field(default_factory=list)
    # What could not be read, named as it is, so that nothing is dropped without a word.
    problems: list[str] = field(default_factory=list)
    # The account that the kernel holds for each plugin, as it was read.
    records: dict[str, Mapping[str, Any]] = field(default_factory=dict)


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
_CONTRACT: Final = frozenset(get_args(OrganKind))
assert set(ORGAN_OF_ARTIFACT.values()) <= _CONTRACT, "an organ kind is not in organ.schema.json"

# A run that has just begun has not said yet what it works with.
JUST_BEGUN: Final = timedelta(hours=1)
OPEN_RUNS: Final = 500
FIRST_EVENTS: Final = 20


def read(
    system: Caller, app_home: Path, now: datetime, *, price_per_mtok: float | None = None
) -> Reading:
    """The accounts of all parts that homeostasis looks after, as the kernel has them now."""
    usage = _usage(system, now - WINDOW)
    long_usage = _usage(system, now - SCHEDULED_FOR)
    records = {row["organ_id"]: row for row in pages(system, "ledger.organ_accounts")}
    found = Reading(records=dict(records))
    at_work = _at_work(system, now)
    artifacts = app_home / "store" / "artifacts"
    seen: set[str] = set()
    for entry in pages(system, "store.list_artifacts"):
        organ_id, sha256 = str(entry["artifact_id"]), entry["current_sha256"]
        if sha256 is None:
            continue
        seen.add(organ_id)
        ask = {"artifact_id": organ_id, "sha256": sha256}
        try:
            manifest = system.call("store.get_manifest", ask)
        except KernelError as problem:
            found.problems.append(f"{organ_id}: its manifest cannot be read: {problem.code}")
            continue
        artifact_kind = str(manifest["kind"])
        kind = ORGAN_OF_ARTIFACT.get(artifact_kind)
        # The skills have their curator (§9.3).
        if artifact_kind == "skill" or (kind is None and artifact_kind != LEARNED):
            continue
        ring = str(manifest["ring"])
        runs = ring in ("ring_2b", "ring_1")
        said = _declared(artifacts / organ_id / "versions" / str(sha256), manifest)
        record = records.get(organ_id)
        # The store is believed: what is live there is not put away, whatever the account says.
        is_away = record is not None and record["state"] in ("archived", "disabled")
        found.accounts.append(
            Account(
                organ_id=organ_id,
                kind=kind,
                provenance=str(manifest["origin"]["kind"]),
                executable=runs,
                ring=ring,
                state=str(record["state"]) if record is not None and not is_away else "active",
                state_since=_moment(record["state_since_utc"])
                if record is not None and not is_away
                else now,
                pinned=record is not None and bool(record["pinned"]),
                installed_sha256=str(sha256),
                reported=bool(usage),
                at_work=at_work is None or organ_id in at_work,
                prompt_cost_tokens=said.cost,
                # What only is text got into use without anybody, so its own words give it nothing.
                holds_secret_use=said.asks_for_a_secret and runs,
                purpose=said.purpose,
                **_numbers(usage.get(organ_id, {}), long_usage.get(organ_id, {})),
                money_usd_30d=_money(usage.get(organ_id, {}), said.cost, price_per_mtok),
            )
        )
    for state, organ_id in _put_away(system):
        if organ_id in seen:
            continue
        # One that somebody has put away through the store has no account, and stands here too.
        gone = records.get(organ_id, {})
        found.accounts.append(
            Account(
                organ_id=organ_id,
                kind=gone.get("organ_kind"),
                provenance=str(gone.get("provenance", "")),
                executable=False,
                ring=None,
                state=state,
                state_since=_moment(gone["state_since_utc"]) if gone.get("state") == state else now,
                pinned=bool(gone.get("pinned")),
                installed_sha256=str(gone.get("installed_sha256", "")),
                reported=bool(usage),
                at_work=False,
                prompt_cost_tokens=None,
                holds_secret_use=False,
                purpose="",
                **_numbers(usage.get(organ_id, {}), long_usage.get(organ_id, {})),
            )
        )
    return found


def _numbers(use: Mapping[str, Any], long_use: Mapping[str, Any]) -> Json:
    last = use.get("last_used_utc")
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


def _money(use: Mapping[str, Any], cost: int | None, price: float | None) -> float | None:
    if price is None or cost is None:
        return None
    return int(use.get("offered", 0)) * cost * price / 1_000_000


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


def _at_work(system: Caller, now: datetime) -> frozenset[str] | None:
    """The parts of the runs that have not ended. None: a run is there that has not said yet what it
    works with, so it may be any of them."""
    runs = system.call("run.list", {"open": True, "limit": OPEN_RUNS})["runs"]
    if len(runs) >= OPEN_RUNS:
        return None
    parts: set[str] = set()
    for run in runs:
        ask = {"run_id": run["run_id"], "after_seq": 0, "limit": FIRST_EVENTS}
        payloads = [event["payload"] for event in system.call("run.events", ask)["events"]]
        setup = next((one for one in payloads if one.get("phase") == "setup"), None)
        if setup is not None:
            parts |= {str(part["id"]) for part in setup.get("parts", ()) if "id" in part}
        elif now - _moment(run["created_at"]) < JUST_BEGUN:
            return None
        # One that never began will take what is live when it does.
    return frozenset(parts)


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
