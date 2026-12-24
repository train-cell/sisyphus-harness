"""The 30-day account of one plugin (plan §10.7, H3, Appendix A `organ_metrics`).

An account is data. Its numbers come from the kernel: the uses from `ledger.organ_usage`, the
runs that offered a plugin from `ledger.query_telemetry`, the ring from `store.get_manifest`. A
number that nobody could give stays None and is never taken for zero.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import get_args

from harness_protocol.organ_generated import OrganKind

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
