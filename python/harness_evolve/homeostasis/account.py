"""The 30-day account of one plugin (plan §10.7, H3, Appendix A `organ_metrics`).

An account is data. Its numbers come from the kernel: the uses from `ledger.organ_usage`, the
runs that offered a plugin from `ledger.query_telemetry`, the ring from `store.get_manifest`. A
number that nobody could give stays None and is never taken for zero.
"""

from __future__ import annotations

import json
from collections import Counter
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

# The seven kinds that homeostasis looks after, read from the contract of organ.schema.json.
# `skill_hook` belongs to the curator (plan §9.3), so it is left out here.
OTHER_KINDS: tuple[str, ...] = tuple(kind for kind in get_args(OrganKind) if kind != "skill_hook")


@dataclass(frozen=True, slots=True)
class Account:
    """What the review knows about one plugin, over the last 30 days."""

    organ_id: str
    kind: str
    provenance: str
    # From the ring that the kernel computed: ring_2b and ring_1 run, so they are executable.
    executable: bool
    ring: str | None
    # False for an archived plugin, whose folder is in the archive.
    live: bool
    state: str
    state_since: datetime
    pinned: bool
    installed_sha256: str
    # Real uses in the window, and the runs that failed among them.
    uses: int
    errors: int
    wrong: int
    missed: int
    # Real runs in the window that offered the plugin, used it or missed it.
    offered: int
    # Real runs in the window that reported on any plugin at all.
    observed: int
    # False when the telemetry of the window was read only in part.
    complete: bool
    # Tokens that the plugin adds to each prompt, as its manifest declares them.
    prompt_cost_tokens: int | None
    # Tokens added on the runs that used it, as they were measured.
    avg_prompt_tokens: int | None
    last_used: datetime | None
    used_by_job_within_400d: bool
    holds_secret_use: bool
    purpose: str
    # Plugins of the same kind that say nearly the same, by their words.
    overlap: tuple[str, ...] = field(default=())
    avg_wall_ms: int | None = None
    # Money of the prompt tokens, only with a price from the owner. It is never added to tokens.
    money_usd_30d: float | None = None


@dataclass(frozen=True, slots=True)
class Reading:
    """Every plugin that homeostasis looks after, as the kernel showed it at one moment."""

    accounts: list[Account]
    # False when the telemetry of the window was read only in part: then no number is known.
    complete: bool
    # A session that is active may use any plugin, and its use is not reported yet.
    running: bool
    # What could not be read, named as it is, so that nothing is dropped without a word.
    problems: list[str] = field(default_factory=list)
    # The account that the kernel holds for each plugin, as it was read.
    records: dict[str, Mapping[str, Any]] = field(default_factory=dict)


WINDOW: Final = timedelta(days=30)
# A scheduled job that used a plugin this long ago keeps it (the same as the curator's for skills).
SCHEDULED_FOR: Final = timedelta(days=400)
TELEMETRY_LIMIT: Final = 5000
# The origins of work that a person or a scheduled job started. A trial or a test is no use.
WORK: Final = ("user", "cron_run")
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
_CONTRACT: Final = frozenset(get_args(OrganKind))
assert set(ORGAN_OF_ARTIFACT.values()) <= _CONTRACT, "an organ kind is not in organ.schema.json"


def read(
    system: Caller, app_home: Path, now: datetime, *, price_per_mtok: float | None = None
) -> Reading:
    """The accounts of all plugins that homeostasis looks after, as the kernel has them now."""
    since = utc_text(now - WINDOW)
    usage = _by_id(system.call("ledger.organ_usage", {"since_utc": since}))
    long_usage = _by_id(
        system.call("ledger.organ_usage", {"since_utc": utc_text(now - SCHEDULED_FOR)})
    )
    events = system.call("ledger.query_telemetry", {"since_utc": since, "limit": TELEMETRY_LIMIT})
    complete = len(events) < TELEMETRY_LIMIT
    offered, observed = _offers(events)
    records = {row["organ_id"]: row for row in pages(system, "ledger.organ_accounts")}
    archived = set(pages(system, "store.list_organs"))
    sessions = system.call("ledger.session_list", {})["sessions"]
    running = any(session["status"] == "active" for session in sessions)
    found = Reading([], complete, running, records=dict(records))
    seen: set[str] = set()
    for entry in pages(system, "store.list_artifacts"):
        organ_id = str(entry["artifact_id"])
        seen.add(organ_id)
        try:
            manifest = system.call(
                "store.get_manifest",
                {"artifact_id": organ_id, "sha256": entry["current_sha256"]},
            )
        except KernelError as problem:
            found.problems.append(f"{organ_id}: its manifest cannot be read: {problem.code}")
            continue
        kind = ORGAN_OF_ARTIFACT.get(str(manifest["kind"]))
        if kind is None or kind == "skill_hook":
            continue
        declared = _declared(app_home, organ_id)
        record = records.get(organ_id)
        ring = str(manifest["ring"])
        found.accounts.append(
            _account(
                organ_id=organ_id,
                kind=kind,
                provenance=str(manifest["origin"]["kind"]),
                ring=ring,
                live=True,
                record=record,
                installed=str(entry["current_sha256"]),
                usage=usage.get(organ_id, {}),
                long_usage=long_usage.get(organ_id, {}),
                offered=offered[organ_id],
                observed=observed,
                complete=complete,
                declared=declared,
                now=now,
                price=price_per_mtok,
            )
        )
    for organ_id in sorted(set(records) - seen):
        record = records[organ_id]
        if organ_id not in archived or record["organ_kind"] == "skill_hook":
            continue
        found.accounts.append(
            _account(
                organ_id=organ_id,
                kind=str(record["organ_kind"]),
                provenance=str(record["provenance"]),
                ring=None,
                live=False,
                record=record,
                installed=str(record["installed_sha256"]),
                usage=usage.get(organ_id, {}),
                long_usage=long_usage.get(organ_id, {}),
                offered=offered[organ_id],
                observed=observed,
                complete=complete,
                declared=None,
                now=now,
                price=price_per_mtok,
            )
        )
    return found


def _account(
    *,
    organ_id: str,
    kind: str,
    provenance: str,
    ring: str | None,
    live: bool,
    record: Mapping[str, Any] | None,
    installed: str,
    usage: Mapping[str, Any],
    long_usage: Mapping[str, Any],
    offered: int,
    observed: int,
    complete: bool,
    declared: tuple[str, int | None, bool] | None,
    now: datetime,
    price: float | None,
) -> Account:
    purpose, cost, holds_secret = declared if declared is not None else ("", None, False)
    avg_tokens = usage.get("avg_prompt_tokens")
    money = None
    if price is not None and cost is not None:
        money = offered * cost * price / 1_000_000
    return Account(
        organ_id=organ_id,
        kind=kind,
        provenance=provenance,
        executable=ring in ("ring_2b", "ring_1"),
        ring=ring,
        live=live,
        state=str(record["state"]) if record is not None else "active",
        state_since=_moment(record["state_since_utc"]) if record is not None else now,
        pinned=bool(record["pinned"]) if record is not None else False,
        installed_sha256=installed,
        uses=int(usage.get("uses", 0)),
        errors=int(usage.get("errors", 0)),
        wrong=int(usage.get("wrong", 0)),
        missed=int(usage.get("missed", 0)),
        offered=offered,
        observed=observed,
        complete=complete,
        prompt_cost_tokens=cost,
        avg_prompt_tokens=avg_tokens,
        last_used=_moment(usage["last_used_utc"]) if usage.get("last_used_utc") else None,
        used_by_job_within_400d=bool(long_usage.get("last_used_by_cron_utc")),
        holds_secret_use=holds_secret,
        purpose=purpose,
        avg_wall_ms=usage.get("avg_wall_ms"),
        money_usd_30d=money,
    )


def _declared(app_home: Path, organ_id: str) -> tuple[str, int | None, bool] | None:
    """The purpose, the prompt cost and the use of a secret, as the plugin declares them. Its own
    words are data: they are read, and they decide nothing."""
    path = app_home / "store" / "artifacts" / organ_id / "live" / "organ.json"
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(found, dict):
        return None
    purpose = found.get("purpose")
    cost = found.get("prompt_cost_tokens")
    grants = found.get("permissions")
    names = {
        grant.get("permission")
        for grant in (grants if isinstance(grants, list) else [])
        if isinstance(grant, dict)
    }
    return (
        purpose if isinstance(purpose, str) else "",
        cost if type(cost) is int and cost >= 0 else None,
        "secret_use" in names,
    )


def _offers(events: Iterable[Mapping[str, Any]]) -> tuple[Counter[str], int]:
    """How many runs of a person or a job offered, used or refused each plugin, and how many runs
    reported on plugins at all. A run says so in `metadata.organs` (see `organs.rs`)."""
    offered: Counter[str] = Counter()
    observed = 0
    for event in events:
        if event.get("origin_id") not in WORK:
            continue
        metadata = event.get("metadata")
        organs = metadata.get("organs") if isinstance(metadata, dict) else None
        if not isinstance(organs, dict):
            continue
        observed += 1
        named: set[str] = set()
        for key in ("offered", "used", "wrong", "missed"):
            value = organs.get(key)
            if isinstance(value, (dict, list)):
                named |= {name for name in value if isinstance(name, str)}
        offered.update(named)
    return offered, observed


def _by_id(rows: Iterable[Mapping[str, Any]]) -> dict[str, Mapping[str, Any]]:
    return {str(row["organ_id"]): row for row in rows}


def _moment(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(UTC)
