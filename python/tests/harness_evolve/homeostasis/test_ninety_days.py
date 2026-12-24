"""Ninety simulated days on the real kernel (plan §10.7, H3; brief M5.4 tests on SimClock): a plugin
used once a month, one that costs prompt tokens on each request and is never used, one that is
stale, two that do the same, a clock that jumps back, and a session that is running."""

from __future__ import annotations

import json
import time as wall
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import timedelta

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis import HOMEOSTASIS, Homeostasis, Review
from tests.harness_evolve.homeostasis.kernel_support import (
    TimeLine,
    a_kernel_on_a_clock,
    install,
    install_files,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import Lab

MONTHLY = "tokenizer-monthly"
STALE = "tokenizer-stale"
COSTING = "memory-costly"
TWIN_A = "memory-twin-a"
TWIN_B = "memory-twin-b"
DAYS = 90
# The brief's bound for ninety simulated days.
UNDER_S = 2.0
PURPOSE = "Κανόνες για τους τόνους των ελληνικών λέξεων."


@dataclass
class Days:
    """What each review said, by the day it was made."""

    steps: list[tuple[int, str, str, str]] = field(default_factory=list)
    proposals: set[tuple[int, str, str]] = field(default_factory=set)
    reasons: dict[tuple[int, str], str] = field(default_factory=dict)


@pytest.fixture
def desk() -> Iterator[tuple[Lab, TimeLine]]:
    with a_kernel_on_a_clock() as (lab, clock):
        Work(lab).switch(HOMEOSTASIS, True)
        yield lab, TimeLine(clock)


def _declared(purpose: str, cost: int) -> dict[str, bytes]:
    organ = {"organ_id": "declared", "purpose": purpose, "prompt_cost_tokens": cost}
    return {
        "organ.json": json.dumps(organ, ensure_ascii=False).encode("utf-8"),
        "policy.json": b'{"keep": 1}\n',
    }


def _record(lab: Lab, organ: str) -> dict[str, object]:
    rows: list[dict[str, object]] = lab.system.call("ledger.organ_accounts", {"limit": 200})[
        "items"
    ]
    found: dict[str, object] = next(row for row in rows if row["organ_id"] == organ)
    return found


def _review(lab: Lab, time: TimeLine, day: int, seen: Days) -> Review:
    done = Homeostasis(lab.system, lab.home, time, owner=lab.owner).review()
    for step in done.steps:
        seen.steps.append((day, step.organ_id, step.before, step.after))
    for proposal in done.proposals:
        seen.proposals.add((day, proposal.organ_id, proposal.kind))
    for shown in done.accounts:
        seen.reasons[(day, str(shown["organ_id"]))] = str(shown["reason"])
    return done


def _shown(done: Review, organ: str) -> dict[str, object]:
    return next(shown for shown in done.accounts if shown["organ_id"] == organ)


def _reason(done: Review, organ: str) -> str:
    return str(_shown(done, organ)["reason"])


def _install_all(lab: Lab, time: TimeLine) -> None:
    install(lab, "tokenizer_template", MONTHLY)
    install(lab, "tokenizer_template", STALE)
    install_files(lab, COSTING, "context_policy", _declared(PURPOSE, 90))
    install_files(lab, TWIN_A, "context_policy", _declared(PURPOSE, 40))
    install_files(lab, TWIN_B, "context_policy", _declared(PURPOSE, 40))
    _review(lab, time, 0, Days())


def _simulate(lab: Lab, time: TimeLine) -> tuple[Days, float]:
    """Ninety days: a run each day, a review each day, and the events of the plan. Returns what the
    reviews said, and the wall time of the ninety days."""
    start = time.now()
    seen = Days()
    began = wall.perf_counter()
    _install_all(lab, time)
    for day in range(1, DAYS + 1):
        time.go_to(start + timedelta(days=day))
        # Every day a request offers the costly plugin and the stale one; the monthly one is used on
        # the first day of each month and offered on each request.
        offered = [COSTING, STALE]
        if day % 30 == 0:
            ran(lab, organs={"offered": [MONTHLY], "used": {MONTHLY: 90}})
        else:
            ran(lab, organs={"offered": [*offered, MONTHLY]})
        if day == 45:
            # A clock that jumps back, to before the day the costly plugin was put away: the count
            # begins again, so nothing is put away on the strength of a clock that went back.
            time.go_to(start + timedelta(days=25))
            jumped = _review(lab, time, day, seen)
            assert _shown(jumped, COSTING)["action"] == "keep"
            assert "clock went back" in _reason(jumped, COSTING)
            time.go_to(start + timedelta(days=day))
        if day == 85:
            lab.session(surface="tui", says="")
        _review(lab, time, day, seen)
        if day == 85:
            # A session is running: the review keeps the plugins, and says so.
            assert "running" in seen.reasons[(day, COSTING)]
            assert "running" in seen.reasons[(day, STALE)]
    return seen, wall.perf_counter() - began


def test_ninety_days_on_the_real_kernel_keep_decide_and_propose(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    seen, _ = _simulate(lab, time)

    # The costly, never-used plugin is put away in two steps: lazy on day 30, then a proposal for a
    # person. The clock went back on day 45, so the lazy count began again on day 25: the proposal
    # comes on day 55, not on day 60.
    assert (30, COSTING, "active", "lazy") in seen.steps
    first = min(
        day for day, organ, kind in seen.proposals if organ == COSTING and kind == "archive"
    )
    assert first == 55
    assert _record(lab, COSTING)["state"] == "lazy"
    # The stale template is an executable: a proposal for a person, never an automatic archive.
    assert any(organ == STALE and kind == "archive" for _, organ, kind in seen.proposals)
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []
    # The monthly plugin is used on day 30, 60 and 90: it is kept, active, and never put away.
    assert not [step for step in seen.steps if step[1] == MONTHLY]
    assert _record(lab, MONTHLY)["state"] == "active"
    # Two plugins that do the same: a proposal to merge, made by the review, never applied.
    assert any(kind == "merge" and organ in (TWIN_A, TWIN_B) for _, organ, kind in seen.proposals)
    assert _record(lab, TWIN_A)["state"] == "active"
    assert _record(lab, TWIN_B)["state"] == "active"


def test_ninety_days_take_under_two_seconds(desk: tuple[Lab, TimeLine]) -> None:
    """Open: on the debug kernel, with the machine loaded, ninety days take about 2.4 s (each
    review makes about sixteen calls to the kernel). The bound of the brief is not met yet."""
    lab, time = desk
    _, elapsed = _simulate(lab, time)
    assert elapsed < UNDER_S, f"ninety days took {elapsed:.2f} s"


def test_a_plugin_that_a_running_session_uses_is_not_archived(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    start = time.now()
    install(lab, "tokenizer_template", STALE)
    seen = Days()
    # The first review records the plugin as new, from this moment.
    _review(lab, time, 0, seen)
    # Offered and never used: after thirty days it is put away (lazy), then proposed for archive.
    time.go_to(start + timedelta(days=35))
    for _ in range(10):
        ran(lab, organs={"offered": [STALE]})
    _review(lab, time, 35, seen)
    time.go_to(start + timedelta(days=70))
    for _ in range(10):
        ran(lab, organs={"offered": [STALE]})
    before = _review(lab, time, 70, seen)
    assert any(kind == "archive" for _, organ, kind in seen.proposals if organ == STALE)
    assert before.steps == []
    # A session starts and uses the plugin. It is kept, and no archive is made.
    lab.session(surface="tui", says="")
    during = _review(lab, time, 70, seen)
    assert "running" in _reason(during, STALE)
    assert during.steps == []
    with pytest.raises(EvolveFailure, match="ERR_IN_USE"):
        Homeostasis(lab.system, lab.home, time, owner=lab.owner).approve_archive(STALE)
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []


def test_the_money_is_not_known_without_a_price(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install_files(lab, COSTING, "context_policy", _declared(PURPOSE, 90))
    for _ in range(6):
        ran(lab, organs={"offered": [COSTING]})
    done = _review(lab, time, 0, Days())
    shown = next(row for row in done.accounts if row["organ_id"] == COSTING)
    assert shown["money_usd_30d"] is None
    numbers = shown["numbers"]
    assert isinstance(numbers, dict)
    assert numbers["prompt_tokens_30d"] == numbers["offered"] * 90
