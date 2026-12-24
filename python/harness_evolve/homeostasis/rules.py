"""The decision for one plugin, by stated rules, with its numbers beside it (plan §10.7, H3).

A plugin is kept unless the numbers of its 30 days say that nobody needs it. A number that is
unknown keeps the plugin: unknown is never zero. Weak plugins move one step at a time: first they
are deferred (out of the prompt until they are needed), and only when they stay unused for 30
more days are they archived, and then only through the gate or with the approval of a person.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal

from harness_evolve.homeostasis.account import Account

Action = Literal["keep", "defer", "activate", "archive", "propose_archive"]

# A new plugin, or one that has just come back, rests this long before anything is said of it.
REST: Final = timedelta(days=30)
# A deferred plugin stays deferred this long, and is archived only if it is still unused.
LAZY_FOR: Final = timedelta(days=30)
# Runs that offered a plugin, before its non-use says anything.
MIN_OFFERED: Final = 5
# A scheduled job that used a plugin in this time keeps it (as the curator does for skills).
SCHEDULED_FOR: Final = timedelta(days=400)
# Two clocks may differ by a little. A state that starts later than this is a clock that went back.
AHEAD: Final = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class Decision:
    organ_id: str
    action: Action
    reason: str
    numbers: Mapping[str, Any]


def decide(
    account: Account,
    now: datetime,
    *,
    automatic: bool,
    running: bool,
    protected: frozenset[str] = frozenset(),
) -> Decision:
    """What to do with one plugin now. `automatic` is True only when the gate allows automatic
    changes; `running` is True while a session is running; `protected` is the owner's list."""
    numbers = _numbers(account, now)

    def said(action: Action, reason: str) -> Decision:
        return Decision(account.organ_id, action, reason, numbers)

    if account.state == "archived":
        return said("keep", "archived: a person restores it to use it again")
    if account.state == "disabled":
        return said("keep", "disabled by a person")
    if account.pinned:
        return said("keep", "pinned by the owner")
    if running:
        return said("keep", "a running session may use it")
    why = _protected_why(account, protected)
    if why is not None:
        return said("keep", f"protected: {why}")
    if account.state_since > now + AHEAD:
        return said("keep", "the clock went back, so the count begins again")
    if account.uses > 0:
        if account.state == "lazy":
            return said("activate", f"used {account.uses} times in 30 days: back in the prompt")
        return said("keep", f"used {account.uses} times in 30 days")
    if not account.complete or account.observed == 0:
        return said("keep", "unknown: no run reported it in 30 days")
    if account.state == "active" and now - account.state_since < REST:
        return said("keep", "new: it rests until day 30")
    if account.offered < MIN_OFFERED:
        return said(
            "keep",
            f"no opportunity to judge: {account.offered} runs offered it, {MIN_OFFERED} are needed",
        )
    if account.state == "active":
        return said(
            "defer",
            f"offered in {account.offered} runs and used in none: out of the prompt until needed",
        )
    if account.state != "lazy":
        return said("keep", f"state {account.state}: nothing to decide")
    days = (now - account.state_since).days
    if now - account.state_since < LAZY_FOR:
        return said("keep", f"deferred {days} days: archived at day 30 if still unused")
    if automatic and not account.executable:
        return said("archive", f"deferred {days} days and unused: archived through the gate")
    return said("propose_archive", "executable, or no automatic gate: a person approves it")


def _protected_why(account: Account, owners: frozenset[str]) -> str | None:
    if account.holds_secret_use:
        return "it holds a secret: a security plugin"
    if account.organ_id in owners:
        return "the owner keeps it: backup or recovery"
    if account.used_by_job_within_400d:
        return "a scheduled job uses it"
    return None


def _numbers(account: Account, now: datetime) -> dict[str, Any]:
    offered = account.offered
    cost = account.prompt_cost_tokens
    lazy = account.state == "lazy"
    return {
        "uses": account.uses,
        "errors": account.errors,
        "offered": offered,
        "observed": account.observed,
        "rate": account.uses / offered if offered else None,
        "age_days": (now - account.state_since).days,
        "lazy_days": (now - account.state_since).days if lazy else None,
        # Prompt tokens are paid by every run that offered the plugin, used or not.
        "prompt_tokens_30d": offered * cost if cost is not None else None,
    }
