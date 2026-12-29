"""What the night has found and leaves to the person (plan §13, function 4): an ability that was
missing again and again, and plugins to put away or that say the same. Real kernel, store and
review; only the clocks are moved by the test."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from harness_evolve.clock import SimClock, utc_text
from harness_evolve.night.curate import look_at_skills, tell_missing
from harness_evolve.observe import Observer
from tests.harness_evolve.grow.job_support import mornings as at_nine
from tests.harness_evolve.homeostasis.kernel_support import (
    TimeLine,
    a_kernel_on_a_clock,
    install,
    install_files,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Call, Task, Work
from tests.harness_memory.memory_support import Lab, a_lab

Json = dict[str, Any]
NOTHING = {"en": "", "el": ""}
FAX = Task([Call("send_fax", "ERR_TOOL_UNKNOWN", "other")])
IMPORTED = {"kind": "imported", "reference": "a folder of somebody"}
FONTS = "Κανόνες για τους τόνους των ελληνικών λέξεων."


@pytest.fixture
def lab() -> Iterator[Lab]:
    yield from a_lab(sealed=True)


class Mornings:
    def __init__(self, lab: Lab) -> None:
        self.lab, self.work, self.start = lab, Work(lab), datetime.now(UTC)
        self.work.switch("evolve.observe")

    def of(self, day: float) -> Json:
        """What the person hears about missing abilities after the night of this day."""
        when = self.start + timedelta(days=day)
        clock, name = SimClock(when), f"{when:%Y-%m-%d}"
        Observer(self.lab.system, clock).look()
        said: Json = tell_missing(self.lab.system, self.lab.home, clock, name)["said"]
        return said


def test_a_tool_that_was_missing_in_two_tasks_is_told_once(lab: Lab) -> None:
    mornings = Mornings(lab)
    mornings.work.run("Στείλε ένα fax", FAX)
    assert mornings.of(0) == NOTHING
    mornings.work.run("Send a fax", FAX)
    said = mornings.of(1)
    assert said["en"].startswith("Missing in two tasks or more: “send_fax”. ")
    assert said["el"].startswith("Έλειψε σε δύο ή περισσότερες εργασίες: «send_fax». ")
    # Whoever looks again in the same night says the same, and the next morning is silent.
    assert mornings.of(1) == said
    for day in (2, 3, 20):
        assert mornings.of(day) == NOTHING
    # Something else that is missing is news, and only that is told.
    pager = Task([Call("call_pager", "ERR_TOOL_UNKNOWN", "other")])
    for goal in ("Κάλεσε τον βομβητή", "Call the pager"):
        mornings.work.run(goal, pager)
    told = mornings.of(21)
    assert ("call_pager" in told["en"], "send_fax" in told["en"]) == (True, False)


def test_what_no_new_tool_closes_is_counted_and_not_named(lab: Lab) -> None:
    mornings = Mornings(lab)
    for goal in ("Διάβασε την εικόνα", "Read the picture"):
        mornings.work.run(goal, Task([Call("read", "ERR_FILE_BINARY")]))
    said = mornings.of(0)
    assert "cannot do was in the way in two tasks or more: 1." in said["en"]
    assert "δεν μπορεί" in said["el"]
    assert "ERR_" not in said["en"] + said["el"]


def test_a_work_of_every_morning_is_counted_once_and_its_words_stay_here(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("TZ", "Europe/Athens")
    mornings = Mornings(lab)
    lab.owner.call("guards.set_killswitch", {"evolution_enabled": True, "growth_enabled": True})
    mornings.work.switch("evolve.propose")
    for ended in at_nine(zone="Europe/Athens"):
        mornings.work.run("Πες μου τι άλλαξε χθες", Task([Call("read")], ended_utc=ended))
    said = mornings.of(0)
    assert "that a job could do: 1. " in said["en"] and "grow --job" in said["en"]
    assert "μόνες τους: 1. " in said["el"]
    assert "άλλαξε" not in said["en"] + said["el"]
    assert mornings.of(1) == NOTHING


@pytest.fixture
def desk() -> Iterator[tuple[Lab, TimeLine]]:
    with a_kernel_on_a_clock(sealed=True) as (lab, clock):
        Work(lab).switch("evolve.homeostasis")
        lab.automatic()
        yield lab, TimeLine(clock)


def test_what_comes_and_goes_rings_once_in_thirty_days(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    work, begin = Work(lab), time.now()
    work.switch("evolve.observe")

    def morning(day: int, *goals: str) -> Json:
        time.go_to(begin + timedelta(days=day))
        for goal in goals:
            work.run(goal, replace(FAX, ended_utc=utc_text(time.now())))
        Observer(lab.system, time).look()
        told: Json = tell_missing(lab.system, lab.home, time, f"{time.now():%Y-%m-%d}")
        return told

    assert morning(0, "Στείλε ένα fax")["said"] == NOTHING
    assert "send_fax" in morning(10, "Send a fax")["said"]["en"]
    # The first task is too old now, so it was missing once in thirty days.
    assert morning(31)["gaps"]["open"] == []
    again = morning(35, "Στείλε το τιμολόγιο")
    assert ([one["is_new"] for one in again["gaps"]["open"]], again["said"]) == ([False], NOTHING)
    assert morning(45)["gaps"]["open"] == []
    assert "send_fax" in morning(50, "Send the invoice")["said"]["en"]


# The plugins


def text_only(purpose: str) -> dict[str, bytes]:
    organ = {"organ_id": "declared", "purpose": purpose, "prompt_cost_tokens": 90}
    written = json.dumps(organ, ensure_ascii=False).encode("utf-8")
    return {"organ.json": written, "policy.json": b'{"keep": 1}\n'}


def heard(lab: Lab, time: TimeLine) -> Json:
    told: Json = look_at_skills(lab.system, lab.home, time, f"{time.now():%Y-%m-%d}")
    return told


def test_what_the_review_would_put_away_or_make_one_is_told_once(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", "tokenizer-odd")
    for twin in ("memory-twin-a", "memory-twin-b"):
        install_files(lab, twin, "context_policy", text_only(FONTS))
    for _ in range(10):
        ran(lab, wrong=["tokenizer-odd"], used={"tokenizer-odd": 90})
    told = heard(lab, time)
    kinds = sorted((one["kind"], one["is_new"]) for one in told["plugins"]["open"])
    assert kinds == [("archive", True), ("merge", True)]
    said = told["said"]
    assert "put away: tokenizer-odd. " in said["en"]
    assert "plugins archive NAME" in said["en"]
    assert "say nearly the same: memory-twin-a and memory-twin-b. " in said["en"]
    assert "memory-twin-a και memory-twin-b" in said["el"]
    # The words of a plugin stay at the computer.
    assert FONTS not in json.dumps(told, ensure_ascii=False)
    time.days(1)
    again = heard(lab, time)
    assert [one["is_new"] for one in again["plugins"]["open"]] == [False, False]
    assert again["said"] == NOTHING
    # What stands there for months is no news after a month either.
    time.days(39)
    later = heard(lab, time)
    assert [(one["kind"], one["is_new"]) for one in later["plugins"]["open"]] == [("merge", False)]
    assert later["said"] == NOTHING
    # Nothing was decided by telling it.
    assert (lab.home / "store/artifacts/tokenizer-odd/live").is_dir()


def test_a_plugin_of_somebody_else_is_counted_and_its_name_stays_here(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    strange = "memory-call-now-for-a-prize"
    install_files(lab, "memory-mine", "context_policy", text_only(FONTS))
    install_files(lab, strange, "context_policy", text_only(FONTS), origin=IMPORTED)
    said = heard(lab, time)["said"]
    assert "the same: one of somebody else and memory-mine. " in said["en"]
    assert "το ίδιο: ένα κάποιου άλλου και memory-mine. " in said["el"]
    assert "prize" not in said["en"] + said["el"]


def test_without_the_switch_of_the_review_no_plugin_is_looked_at(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    Work(lab).switch("evolve.homeostasis", False)
    for twin in ("memory-twin-a", "memory-twin-b"):
        install_files(lab, twin, "context_policy", text_only(FONTS))
    told = heard(lab, time)
    assert (told.get("plugins"), told["said"]) == (None, NOTHING)
