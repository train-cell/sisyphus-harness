"""The decision for one plugin, by stated rules, with its numbers beside it (plan §10.7, H3).

A plugin is kept unless the numbers of its 30 days say that nobody needs it. A number that is
unknown keeps the plugin: unknown is never zero. Weak plugins move one step at a time. First they
are deferred, or marked as stale where nothing can be deferred. Only when they stay unused for 30
more days do they go into the archive, and then only through the gate or with the yes of a person.
A plugin that is used and fails, or that a person corrects, is shown to a person with its numbers:
a run can fail for many reasons, so nothing follows from that by itself.

A reason is a code. Whoever shows it to a person has the words in Greek and in English
(`packages/cli/src/plugins/words.ts`).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any, Final, Literal

from harness_evolve.homeostasis.account import Account

Action = Literal[
    "keep", "defer", "mark_stale", "activate", "archive", "propose_archive", "propose_undo"
]


class Reason(StrEnum):
    ARCHIVED = "archived"
    DISABLED = "disabled"
    PINNED = "pinned"
    OFTEN_WRONG = "often_wrong"
    AT_WORK = "at_work"
    HOLDS_SECRET = "holds_secret"
    OWNER_KEEPS = "owner_keeps"
    SCHEDULED = "scheduled"
    CLOCK_WENT_BACK = "clock_went_back"
    USED = "used"
    USED_AGAIN = "used_again"
    RARE_AND_DEAR = "rare_and_dear"
    NEW = "new"
    NOT_REPORTED = "not_reported"
    FEW_CHANCES = "few_chances"
    UNUSED = "unused"
    WAITS = "waits"
    UNUSED_LONG = "unused_long"
    RUNS_CODE = "runs_code"
    GATE_CLOSED = "gate_closed"
    NEVER_HAD_ROOM = "never_had_room"
    EDITED = "edited"
    MISSED = "missed"
    DAMAGED = "damaged"
    LIST_DAMAGED = "list_damaged"


# A new plugin, or one that has just come back, rests this long before anything is said of it.
REST: Final = timedelta(days=30)
# A weak plugin waits this long, and is put away only if it is still unused.
WAITS_FOR: Final = timedelta(days=30)
# Runs that had a plugin at hand, before its non-use says anything.
MIN_OFFERED: Final = 5
# So many uses, and from this share of them on that failed or were corrected, a person looks.
MIN_USES_TO_BLAME: Final = 10
OFTEN_WRONG: Final = 0.5
# Tokens that all prompts together have paid for one use, when few runs use it.
DEAR_TOKENS_PER_USE: Final = 5_000
RARE: Final = 0.1
# Two clocks may differ by a little. A state that starts later than this is a clock that went back.
AHEAD: Final = timedelta(hours=1)
# The kinds that can be out of the prompt and still be found by a run (`tool_search`).
DEFERS: Final = frozenset({"toolpack"})
WEAK: Final = frozenset({"lazy", "stale"})


@dataclass(frozen=True, slots=True)
class Decision:
    organ_id: str
    action: Action
    reason: Reason
    numbers: Mapping[str, Any]


def decide(
    account: Account,
    now: datetime,
    *,
    automatic: bool,
    protected: frozenset[str] | None = frozenset(),
) -> Decision:
    """What to do with one plugin now. `automatic` is True only when the gate allows automatic
    changes; `protected` is the owner's list, or None when it does not read."""
    action, reason = _said(account, now, automatic=automatic, protected=protected)
    return Decision(account.organ_id, action, reason, numbers_of(account, now))


def _said(
    account: Account, now: datetime, *, automatic: bool, protected: frozenset[str] | None
) -> tuple[Action, Reason]:
    if account.state == "archived":
        return "keep", Reason.ARCHIVED
    if account.state == "disabled":
        return "keep", Reason.DISABLED
    if account.pinned:
        return "keep", Reason.PINNED
    if protected is None:
        # It protects nobody by name, so nothing is decided about anybody.
        return "keep", Reason.LIST_DAMAGED
    if account.damaged:
        return "keep", Reason.DAMAGED
    if account.kind is None:
        return _of_a_rule(account)
    if _is_often_wrong(account):
        return "propose_archive", Reason.OFTEN_WRONG
    if account.at_work:
        return "keep", Reason.AT_WORK
    why = _protected_why(account, protected)
    if why is not None:
        return "keep", why
    age = now - account.state_since
    if age < -AHEAD:
        return "keep", Reason.CLOCK_WENT_BACK
    is_weak = account.state in WEAK
    is_new = not is_weak and age < REST
    if account.uses > 0:
        if account.kind in DEFERS and not is_new and _is_rare_and_dear(account):
            return ("keep" if account.state == "lazy" else "defer"), Reason.RARE_AND_DEAR
        return ("activate", Reason.USED_AGAIN) if is_weak else ("keep", Reason.USED)
    if account.missed > 0:
        # No run took it, and the person says that one should have. So somebody needs it.
        return ("activate" if is_weak else "keep"), Reason.MISSED
    if is_new:
        return "keep", Reason.NEW
    if not account.reported:
        return "keep", Reason.NOT_REPORTED
    if account.offered < MIN_OFFERED:
        return "keep", Reason.FEW_CHANCES
    if not is_weak:
        return ("defer" if account.kind in DEFERS else "mark_stale"), Reason.UNUSED
    if age < WAITS_FOR:
        return "keep", Reason.WAITS
    if account.executable:
        return "propose_archive", Reason.RUNS_CODE
    return ("archive", Reason.UNUSED_LONG) if automatic else ("propose_archive", Reason.GATE_CLOSED)


def _of_a_rule(account: Account) -> tuple[Action, Reason]:
    """A learned rule is in every prompt that has room for it. What helps is shown by its trial, and
    harm by the sessions after it (§10.4). Here is only seen whether it ever gets a place."""
    if account.uses > 0:
        return "keep", Reason.USED
    if not account.reported:
        return "keep", Reason.NOT_REPORTED
    if account.offered < MIN_OFFERED:
        return "keep", Reason.FEW_CHANCES
    return "propose_undo", Reason.NEVER_HAD_ROOM


def _is_often_wrong(account: Account) -> bool:
    bad = account.errors + account.wrong
    return account.uses >= MIN_USES_TO_BLAME and bad >= OFTEN_WRONG * account.uses


def _is_rare_and_dear(account: Account) -> bool:
    tokens = _tokens_per_use(account)
    is_rare = account.offered >= MIN_OFFERED and account.uses < RARE * account.offered
    return is_rare and tokens is not None and tokens > DEAR_TOKENS_PER_USE


def _protected_why(account: Account, owners: frozenset[str]) -> Reason | None:
    if account.holds_secret_use:
        return Reason.HOLDS_SECRET
    if account.organ_id in owners:
        return Reason.OWNER_KEEPS
    return Reason.SCHEDULED if account.used_by_job_within_400d else None


def _prompt_tokens(account: Account) -> int | None:
    # Prompt tokens are paid by every run that had the plugin at hand, used or not. What a plugin
    # says of itself counts only as long as nobody has measured it.
    measured = account.avg_prompt_tokens
    cost = account.prompt_cost_tokens if measured is None else measured
    return None if cost is None else account.offered * cost


def _tokens_per_use(account: Account) -> float | None:
    total = _prompt_tokens(account)
    return None if total is None or account.uses == 0 else total / account.uses


def numbers_of(account: Account, now: datetime) -> dict[str, Any]:
    """What the decision stands on. None is unknown."""
    days = max(0, (now - account.state_since).days)
    return {
        "uses": account.uses,
        "errors": account.errors,
        "wrong": account.wrong,
        "missed": account.missed,
        "offered": account.offered,
        "rate": account.uses / account.offered if account.offered else None,
        "days_in_state": days,
        "prompt_tokens_30d": _prompt_tokens(account),
        "prompt_tokens_per_use": _tokens_per_use(account),
        "avg_prompt_tokens": account.avg_prompt_tokens,
        "avg_wall_ms": account.avg_wall_ms,
        "money_usd_30d": account.money_usd_30d,
    }
