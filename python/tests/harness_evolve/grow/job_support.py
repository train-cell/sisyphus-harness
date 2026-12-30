"""A person who asks for the same every morning, for the tests of the jobs on offer (`grow/job.py`).

It stands beside `grow_support.py` and not in it: the bytes of that file are part of the settings of
the stored story G1 (`python/harness_experiments/pilot/gaps.py`)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from harness_evolve.clock import utc_text
from tests.harness_evolve.observe.evolve_support import TEMPLATE, Call, Task
from tests.harness_evolve.propose.propose_support import Desk

ZONE = "Europe/Athens"
GOAL = "Πες μου τι άλλαξε χθες"
CLASSES = ["read", "search", "shell", "edit", "write", "cron", "mcp"]
CAPS = {"max_tokens": 200_000, "max_cost_usd": 1.0}
# A helper may do no more than the run above it, which has the usual contract.
OF_A_HELPER = {
    name: TEMPLATE[name] for name in ("editable_scope", "tool_classes", "caps", "privacy")
}
LOCAL = {"local_only": True, "allowed_providers": ["local"]}


def mornings(
    count: int = 3, *, hour: int = 9, minutes: Sequence[int] = (4, 0, 11), zone: str = ZONE
) -> list[str]:
    """When tasks of the last days ended, the oldest first: at about nine on the clock there."""
    today = datetime.now(ZoneInfo(zone)).replace(hour=hour, minute=0, second=0, microsecond=0)
    ends = [
        today - timedelta(days=ago) + timedelta(minutes=minutes[ago % len(minutes)])
        for ago in range(count, 0, -1)
    ]
    return [utc_text(end.astimezone(UTC)) for end in ends]


def asked(
    made: Desk, goal: str = GOAL, ends: Sequence[str] | None = None, **more: Any
) -> list[str]:
    """The person asks for it in a new conversation on each of these days, and the run looks."""
    contract = {"tool_classes": CLASSES, "caps": CAPS, "privacy": LOCAL, "mode": "ask"}
    contract |= {"editable_scope": ["src"]} | more.pop("contract", {})
    changed = more.pop("changed", ())
    return [
        made.work.run(
            goal,
            Task([Call("read")], ended_utc=ended, changed=changed),
            contract=contract,
            **more,
        )
        for ended in ends or mornings()
    ]
