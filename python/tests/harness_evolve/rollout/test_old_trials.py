"""Trials that are open for longer than thirty days (plan §10.6). So long the kernel knows a command
again. After that it neither makes the reservation of the trial a second time nor says what the
first one was. The kernel, its ledger and its store are the real ones, on a moved clock.

And trials of others: whoever makes one change ends no trial of another one."""

from __future__ import annotations

import json
import signal
import sqlite3
import subprocess
import sys
import textwrap
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.clock import utc_text
from harness_evolve.economics.amounts import Amount
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.grow import Grown, NoGrowth
from harness_evolve.observe.cases import Case
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.part import POLICY, part_of
from harness_evolve.propose.proposal import Searched
from harness_evolve.propose.runs import asks_for
from harness_evolve.propose.standing import switches_id
from harness_evolve.prove import Prover, Tasks, Tried
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.grow.brought_support import bringer, of_the_template
from tests.harness_evolve.grow.grow_support import able, without_check
from tests.harness_evolve.grow.job_support import asked, mornings
from tests.harness_evolve.grow.test_job import offer
from tests.harness_evolve.grow.test_stop import again, killed
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk, a_case, held_tokens, runs_of
from tests.harness_evolve.propose.test_search_left import MODEL, Stopped, a_question
from tests.harness_evolve.prove.prove_support import (
    THREE_TURNS,
    Bench,
    a_bench,
    a_setting,
    tasks_at,
)
from tests.harness_evolve.rollout.rollout_support import GOOD, RULE, SETTING, Road, a_road
from tests.harness_evolve.rollout.test_drift import CHECKS, PAIRS, PYTHON_FOLDER, Course, course
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["course"]
DAY_MS = 24 * 60 * 60 * 1000
# One day more than the kernel remembers a command (`harness-ledger`, `retention.rs`).
FORGOTTEN = 31
# One day more than a comparison may take.
PAST = 15


@dataclass
class Later:
    """The clocks of the kernel and of the engine, moved together."""

    road: Road
    file: Path
    day: int = 0

    @property
    def desk(self) -> Desk:
        return self.road.desk

    def days(self, number: int) -> None:
        self.day += number
        for clock in (self.desk.clock, self.desk.work.clock):
            clock.advance(timedelta(days=number))
        self.file.write_text(str(self.day * DAY_MS))

    def begins_anew(self) -> None:
        """The computer goes off and on. At its start the kernel forgets the old commands. It does
        so once a day too, when nobody asks anything."""
        assert self._remembered() > 0
        with self.desk.work.lab.stopped():
            pass
        assert self._remembered() == 0

    def _remembered(self) -> int:
        [[number]] = self.ledger("SELECT count(*) FROM commands WHERE command_id LIKE 'distill-%'")
        return int(number)

    def booked(self) -> list[tuple[str, int]]:
        """Every reservation of the engine and what became of it."""
        rows = self.ledger("SELECT kind, tokens FROM budget_entries WHERE run_id LIKE 'evolve-%'")
        return [(str(kind), int(tokens)) for kind, tokens in rows]

    def ledger(self, sql: str) -> list[Any]:
        path = self.desk.home / "state" / "ledger.sqlite"
        with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as ledger:
            return ledger.execute(sql).fetchall()

    def held_in_the_month(self) -> int:
        ask: Json = {"provider_id": "unknown", "tokens_high": 0, "cost_usd_high": 0}
        month = self.desk.owner.call("guards.owner_budget", ask)["month"]
        return int(month["reserved_tokens"] + month["uncertain_tokens"])


@pytest.fixture
def later(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Later]:
    file = tmp_path / "clock"
    file.write_text("0")
    # A debug build of the kernel moves its clock by the number in this file.
    monkeypatch.setenv("HARNESS_CLOCK", str(file))
    for road in a_road():
        road.desk.switches(True, True)
        yield Later(road, file)


@pytest.mark.parametrize("stands", ["awaiting_approval", "canary"])
def test_a_trial_that_the_kernel_has_forgotten_ends_and_nothing_is_booked_twice(
    later: Later, stands: str
) -> None:
    road, desk = later.road, later.desk
    made = road.proposed()
    whole = held_tokens(desk)[0]
    road.decided(made)
    road.way()
    later.days(10)
    if stands == "canary":
        road.yes(made)
        road.session(lambda _: GOOD)
        road.way()
        road.watched()
        road.way()
    later.days(FORGOTTEN - 10)
    later.begins_anew()

    [step] = road.way()
    assert (step.status, step.held) == (stands, None)
    assert set(runs_of(desk).values()) == {"accepted"}, "it goes on, and its trial is still open"

    if stands == "canary":
        road.tried(made)
        [step] = road.way()
        assert step.status == "promoted"
    else:
        no: Json = {"candidate_id": made.candidate_id, "reason": "δεν το θέλω"}
        desk.owner.call("promotion.reject", no)
        assert road.way() == []
    assert set(runs_of(desk).values()) == {"cancelled"}
    # Nobody can give the rest back, so all of it stays booked, once, in the month in which it was
    # set aside. This month has all of its money.
    assert later.booked() == [("uncertain", whole)]
    assert (held_tokens(desk), later.held_in_the_month()) == ((0, 0), 0)

    # The next step of the way and the next change find nothing that stands in their way.
    assert road.way() == []
    assert road.proposed(RULE, a_case("wrong_tool")).candidate_id != made.candidate_id


def may_last_longer(desk: Desk, case: Case, shown: Reproduction) -> Proposal | NoProposal:
    """The owner gives a trial up to sixty days."""
    desk.limits(max_days=60)
    return a_setting(desk, case, shown)


@pytest.fixture
def bench(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Bench]:
    tree = Tree(tmp_path / "tree")
    dev, frozen = tree.open_suites
    tasks_at(dev, "open", 2)
    tasks_at(frozen, "frozen", 1)
    tree.freeze()
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))
    yield from a_bench(tmp_path, tree.open_suites, may_last_longer)


def test_the_proof_goes_on_with_the_money_that_the_kernel_has_forgotten(
    bench: Bench, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """After thirty of its sixty days somebody goes on with a trial. The money is there, so the
    proof comes as far as its first attempt. The arena has no moved clock, so none is made here."""
    desk, later = bench.desk, Later(Road(bench.desk), tmp_path / "clock")
    [(_, whole)] = later.booked()
    monkeypatch.setenv("HARNESS_CLOCK", str(later.file))
    later.days(FORGOTTEN)
    later.begins_anew()
    here = "this test ends before the first attempt"
    tasks = Tasks(desk.home, THREE_TURNS, bench.open_suites)
    arm = Tried(bench.arm())
    prover = Prover(desk.system, desk.home, desk.clock, arm, tasks=tasks, pauses=lambda: here)

    with pytest.raises(EvolveFailure, match=here):
        prover.prove(bench.candidate_id)

    assert set(runs_of(desk).values()) == {"accepted"}
    assert later.booked() == [("uncertain", whole)]


def test_a_search_that_the_kernel_has_forgotten_ends_too(later: Later) -> None:
    """It has two reservations: what it may use itself, and the comparison after it."""
    desk = later.desk
    case, most = a_question(desk), Amount.of(None, 1_000_000, 0.0)
    part = part_of(desk.system, desk.home, switches_id(MODEL), POLICY)

    def stops(_: str) -> Searched:
        raise Stopped

    with pytest.raises(Stopped):
        desk.proposer().search(case, part, most, stops, is_free=True, is_only_told=False)
    booked = later.booked()
    assert len(booked) == 2 and (1_000_000 in dict(map(reversed, booked)))  # type: ignore[arg-type]
    later.days(FORGOTTEN)
    later.begins_anew()

    desk.proposer().tidy()

    assert set(runs_of(desk).values()) == {"cancelled"}
    assert sorted(later.booked()) == sorted(("uncertain", tokens) for _, tokens in booked)
    assert (held_tokens(desk), later.held_in_the_month()) == ((0, 0), 0)


def test_a_comparison_of_a_month_that_the_kernel_has_forgotten_ends_too(
    course: Course, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    road = course.road
    suites = json.dumps([*map(str, course.open_suites)])
    given = (str(road.desk.home), json.dumps(course.arm()), suites, str(PAIRS))
    done = subprocess.run(
        [sys.executable, "-c", textwrap.dedent(CHECKS), *given, "arena.register_experiment",
         "before"],
        cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
    )  # fmt: skip
    assert done.returncode == -signal.SIGKILL, done.stderr
    assert held_tokens(road.desk)[0] > 0
    later = Later(road, tmp_path / "clock")
    monkeypatch.setenv("HARNESS_CLOCK", str(later.file))
    later.days(FORGOTTEN)
    later.begins_anew()

    # Other versions are live by now, so nobody goes on with it.
    undo: Json = {"candidate_id": course.made.candidate_id, "reason": "δεν το θέλω"}
    road.desk.owner.call("promotion.roll_back", undo)

    assert course.check()["due"] is None
    assert course.runs() == {"cancelled"}
    assert held_tokens(road.desk) == (0, 0)


# ---------- the trials of others ----------


Waits = Callable[[], None]


def grows(desk: Desk, folder: Path, waits: Waits) -> None:
    waits()
    able(desk)
    made = again(desk, folder)
    assert isinstance(made, Grown), made


def grows_what_the_kit_refuses(desk: Desk, folder: Path, waits: Waits) -> None:
    """After a stop, so that the next call has no trial in its hand."""
    able(desk)
    (folder / "entry.mjs").write_text(without_check("shape"))
    killed(desk.home, folder, "promotion.check_part", "before")
    waits()
    made = again(desk, folder)
    assert isinstance(made, NoGrowth) and made.code == "ERR_KIT", made


def brings_what_the_kit_refuses(desk: Desk, _: Path, waits: Waits) -> None:
    waits()
    entry = of_the_template()["entry.mjs"].decode()
    needed = 'if (args.numbers.length > 50) throw refuse("ERR_TOO_MANY");'
    assert needed in entry
    said = bringer(desk, of_the_template(entry=entry.replace(needed, ""))).bring()
    assert said["passed"] is False and said["candidate_id"] is not None, said


def offers_a_job(desk: Desk, _: Path, waits: Waits) -> None:
    """The person has asked for the same on the last three mornings."""
    waits()
    ends = [datetime.fromisoformat(one) + timedelta(days=PAST) for one in mornings()]
    asked(desk, ends=[*map(utc_text, ends)])
    made = offer(desk)
    assert isinstance(made, Grown), made


@pytest.mark.parametrize(
    "does", [grows, grows_what_the_kit_refuses, brings_what_the_kit_refuses, offers_a_job]
)
def test_whoever_makes_one_change_ends_no_trial_of_another_one(
    later: Later, tmp_path: Path, does: Callable[[Desk, Path, Waits], None]
) -> None:
    """The other one has the yes of the gate and waits for the one of the owner. Its time for the
    comparison is over, and it is still in the hands of a person."""
    road, desk = later.road, later.desk
    other = road.proposed(SETTING)
    assert isinstance(other, Proposal)
    road.decided(other)
    road.way()
    asks = asks_for(desk.system, other.candidate_id)
    assert asks is not None
    before = {name: state for name, state in runs_of(desk).items() if name.startswith(asks)}
    assert len(before) == 2 and set(before.values()) == {"accepted"}

    does(desk, tmp_path, lambda: later.days(PAST))

    after = runs_of(desk)
    assert {name: after[name] for name in before} == before
    [step] = road.way()
    assert (step.candidate_id, step.status) == (other.candidate_id, "awaiting_approval")
