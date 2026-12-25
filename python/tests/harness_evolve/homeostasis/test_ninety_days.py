"""Ninety simulated days on the real kernel (plan §10.7, H3): a plugin that is used once a month,
one that is in every prompt and that nobody uses, one that runs code and is not used either, two
that do the same, a clock that jumps back, and a run that is at work."""

from __future__ import annotations

import json
import time as wall
from collections.abc import Iterator
from contextlib import nullcontext
from dataclasses import dataclass, field
from datetime import timedelta

import pytest
from harness_evolve.homeostasis import HOMEOSTASIS, Homeostasis, Review
from tests.harness_evolve.homeostasis.kernel_support import (
    TimeLine,
    a_kernel_on_a_clock,
    a_run_at_work,
    install,
    install_files,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import Lab

MONTHLY = "tokenizer-monthly"
RUNS_CODE = "tokenizer-stale"
COSTLY = "memory-costly"
TWINS = ("memory-twin-a", "memory-twin-b")
DAYS = 90
AT_WORK = 57
BACK = 45
PURPOSE = "Κανόνες για τους τόνους των ελληνικών λέξεων."
OTHER_PURPOSE = "Keep the calendar of the weekly meetings with the team in the morning."


@dataclass
class Days:
    """What each review said, by the day it was made."""

    steps: list[tuple[int, str, str, str]] = field(default_factory=list)
    proposals: dict[tuple[str, str], list[int]] = field(default_factory=dict)
    reasons: dict[tuple[int, str], str] = field(default_factory=dict)
    seconds: float = 0

    def hears(self, day: int, done: Review) -> None:
        assert done.problems == []
        self.steps += [(day, one.organ_id, one.before, one.after) for one in done.steps]
        for one in done.proposals:
            self.proposals.setdefault((one.organ_id, one.kind), []).append(day)
        self.reasons |= {(day, row["organ_id"]): str(row["reason"]) for row in done.accounts}


def _text_only(purpose: str) -> dict[str, bytes]:
    organ = {"organ_id": "declared", "purpose": purpose, "prompt_cost_tokens": 90}
    written = json.dumps(organ, ensure_ascii=False).encode("utf-8")
    return {"organ.json": written, "policy.json": b'{"keep": 1}\n'}


@pytest.fixture
def desk() -> Iterator[tuple[Lab, TimeLine]]:
    with a_kernel_on_a_clock(sealed=True) as (lab, clock):
        Work(lab).switch(HOMEOSTASIS, True)
        lab.automatic()
        install(lab, "tokenizer_template", MONTHLY)
        install(lab, "tokenizer_template", RUNS_CODE)
        install_files(lab, COSTLY, "context_policy", _text_only(OTHER_PURPOSE))
        for twin in TWINS:
            install_files(lab, twin, "context_policy", _text_only(PURPOSE))
        yield lab, TimeLine(clock)


def _ninety_days(lab: Lab, time: TimeLine) -> Days:
    """Each day one run and one review. The time of the reviews alone is measured."""
    start = time.now()
    seen = Days()
    homeostasis = Homeostasis(lab.system, lab.home, time)

    def look(day: int) -> None:
        began = wall.perf_counter()
        done = homeostasis.review()
        seen.seconds += wall.perf_counter() - began
        seen.hears(day, done)

    look(0)
    for day in range(1, DAYS + 1):
        time.go_to(start + timedelta(days=day))
        at_hand = [COSTLY, RUNS_CODE]
        if day % 30 == 0:
            ran(lab, *at_hand, used={MONTHLY: 90} | dict.fromkeys(TWINS, 40))
        else:
            ran(lab, *at_hand, MONTHLY, *TWINS)
        if day == BACK:
            time.go_to(start + timedelta(days=25))
            look(-day)
            time.go_to(start + timedelta(days=day))
        with a_run_at_work(lab, COSTLY) if day == AT_WORK else nullcontext():
            look(day)
    return seen


def test_ninety_days_keep_mark_put_away_and_propose(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    seen = _ninety_days(lab, time)

    # On day 45 the clock went back to day 25, so the count of the weak ones began again there.
    assert seen.reasons[(-BACK, COSTLY)] == seen.reasons[(-BACK, RUNS_CODE)] == "clock_went_back"
    # In two steps, and nothing else has moved. The gate lets text go by itself.
    assert seen.steps == [
        (30, COSTLY, "active", "stale"),
        (30, RUNS_CODE, "active", "stale"),
        (55, COSTLY, "stale", "archived"),
    ]
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == [COSTLY]
    # What runs code waits for a person, from the day on which it could go.
    assert seen.proposals[(RUNS_CODE, "archive")] == list(range(55, DAYS + 1))
    # Used once a month is used.
    assert {seen.reasons[(day, MONTHLY)] for day in range(30, DAYS + 1)} == {"used"}
    # The two that do the same are proposed from the first day on, and never merged by themselves.
    merges = {day for (_, kind), days in seen.proposals.items() if kind == "merge" for day in days}
    assert merges >= set(range(DAYS + 1))
    rows = lab.system.call("ledger.organ_accounts", {"limit": 200})["items"]
    states = {row["organ_id"]: row["state"] for row in rows}
    assert states == {
        MONTHLY: "active", RUNS_CODE: "stale", COSTLY: "archived", **dict.fromkeys(TWINS, "active"),
    }  # fmt: skip
    print(f"{DAYS + 2} reviews took {seen.seconds:.2f} s")


def test_a_run_at_work_stops_the_archive_until_it_ends(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    review = Homeostasis(lab.system, lab.home, time).review
    review()
    for _ in range(2):
        time.days(30.01)
        for _ in range(5):
            ran(lab, COSTLY)
        with a_run_at_work(lab, COSTLY):
            assert review().steps == []
        [step] = review().steps
    assert (step.organ_id, step.after) == (COSTLY, "archived")
