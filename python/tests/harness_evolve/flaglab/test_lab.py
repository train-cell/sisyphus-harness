"""Whole searches: a real kernel, the arena with its graders, the store, and an arm of its own
process whose answer depends on the switches that it is given (`played_switches.py`)."""

from __future__ import annotations

import json
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.authoring import write_task
from harness_evolve.propose.standing import FILE, TRIED, measured_in, switches_id
from harness_evolve.prove import PLACE
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_eval.arena.arena_kit import question_draft
from tests.harness_evolve.observe.evolve_support import Json, Task, a_work
from tests.harness_evolve.propose.propose_support import Desk, held_tokens, runs_of, used_tokens
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).parents[3]
PLAYED = Path(__file__).with_name("played_switches.py")
MODEL = "small"
FILTERS, CACHE, RECIPES = "context.output_filters", "context.read_cache", "router.recipes"
EVIDENCE = "context.evidence_lines"
DEFERRAL, SHORTLIST = "tools.deferral", "tools.shortlist"
TASKS = 5
A_SET = TASKS * 3


@dataclass
class Room:
    desk: Desk
    folder: Path
    started: list[subprocess.Popen[str]] = field(default_factory=list)

    @property
    def suite(self) -> Path:
        return self.folder / "suite"

    def write_tasks(self, **more: Any) -> None:
        for number in range(TASKS):
            name = f"open-{number}"
            draft = question_draft(name) | {"family": name} | more
            draft["prompt"] = f"{draft['prompt']}\nThis is question {number}.\n"
            place = self.suite / "tasks" / name
            if place.is_dir():
                shutil.rmtree(place)
            write_task(place, draft)

    def does(self, **what: Any) -> None:
        """What the arm does from now on."""
        said = {
            "suite": str(self.suite),
            "tokens": [],
            "loses": [],
            "never_fires": [],
            "says": "well",
            "slow_s": 0,
        }
        (self.folder / "what.json").write_text(json.dumps(said | what), encoding="utf-8")

    def command(self, *more: str, arm: Json | None = None) -> list[str]:
        told: Json = {
            "name": "now",
            "version": "played-1",
            "adapter": "generic",
            "command": [sys.executable, str(PLAYED), PLACE, str(self.folder / "what.json")],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": MODEL,
            "local": True,
        }
        place = self.folder / "arm.json"
        place.write_text(json.dumps(told | (arm or {})), encoding="utf-8")
        words = ("flags", "--app-home", str(self.desk.home), "--arm", str(place))
        return [
            *(sys.executable, "-m", "harness_evolve", *words),
            *("--suite", str(self.suite), *more),
        ]

    def lab(self, *more: str, arm: Json | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            self.command(*more, arm=arm),
            cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=3600,
        )  # fmt: skip

    def begun(self, *more: str, arm: Json | None = None) -> subprocess.Popen[str]:
        going = subprocess.Popen(
            self.command(*more, arm=arm),
            cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )  # fmt: skip
        self.started.append(going)
        return going

    def wait_for(self, ends: int, *, and_one_more: bool = False) -> None:
        """Until so many attempts are over. `and_one_more`: another one has begun."""
        end = time.monotonic() + PATIENCE_S
        while True:
            events = Counter(line["event"] for line in self.lines())
            if events["end"] >= ends and events["start"] - events["end"] >= and_one_more:
                return
            assert time.monotonic() < end
            time.sleep(0.02)

    def found(self, *more: str) -> Json:
        done = self.lab(*more)
        assert done.returncode == 0, done.stderr
        said: Json = json.loads(done.stdout)
        return said

    def ends(self) -> list[Json]:
        """The ends of all attempts, in all runs of all searches, each with the name of its run."""
        return [one for one in self.lines() if one["event"] == "end"]

    def lines(self) -> list[Json]:
        places = sorted((self.desk.home / "evals" / "trials").glob("search-*/*/attempts.jsonl"))
        return [
            json.loads(line) | {"run": place.parent.name}
            for place in places
            for line in place.read_text(encoding="utf-8").split("\n")[:-1]
        ]


@pytest.fixture
def room(tmp_path: Path) -> Iterator[Room]:
    """A person who has done four large tasks with this model, and five small ones to try it on."""
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        made = Room(desk, tmp_path)
        made.write_tasks()
        made.does()
        for number in range(4):
            work.run(f"Εργασία {number}", Task(model=MODEL, tokens=60_000_000))
        work.look()
        yield made
        for one in made.started:
            if one.poll() is None:
                one.kill()
                one.communicate(timeout=PATIENCE_S)


def word_of(said: Json) -> dict[str, str]:
    return {one["flag_id"]: one["word"] for one in said["switches"]}


def test_one_that_helps_is_proposed_and_what_is_dead_or_breaks_a_task_is_named(room: Room) -> None:
    room.does(
        tokens=[[[FILTERS], 0.5]], loses=[[[CACHE], ["open-1", "open-3"]]], never_fires=[RECIPES]
    )
    said = room.found("--only", ",".join((FILTERS, CACHE, RECIPES)), "--language", "el")
    assert word_of(said) == {FILTERS: "helps", CACHE: "harms", RECIPES: "never_fired"}
    assert said["never_fired"] == [RECIPES]
    assert (said["kept"], said["against_now"]) == ([FILTERS], "helps")
    assert said["attempts_without_account"] == 0

    # What is proposed is a part of the store with the whole set, and nothing is in use yet.
    [candidate] = room.desk.candidates()
    assert candidate["candidate"]["candidate_id"] == said["candidate_id"]
    assert candidate["candidate"]["artifact_id"] == switches_id(MODEL)
    contract = candidate["contract"]
    assert contract["change"] == f"Διακόπτες όπως μετρήθηκαν για ένα μοντέλο: ανοίγουν: {FILTERS}"
    assert len(contract["expected_fixes"]) == TASKS
    sha256 = candidate["candidate"]["candidate_sha256"]
    stored = room.desk.home / "store" / "artifacts" / switches_id(MODEL) / "versions" / sha256
    assert measured_in({FILE: (stored / FILE).read_bytes()}, MODEL) == {
        flag: flag == FILTERS for flag in TRIED
    }
    assert not (stored.parents[1] / "live").exists()

    # The money of the search is charged, the one of the comparison is held for the gate.
    assert used_tokens(room.desk) == said["used"]["tokens"]
    held, unknown = held_tokens(room.desk)
    assert held > 0
    assert unknown == 0
    # The kernel has heard of every comparison and of each of its attempts.
    counted = """SELECT COUNT(*), COUNT(DISTINCT experiment_id)
        FROM arena_results JOIN arena_runs USING (arena_run_id) WHERE finished_utc IS NOT NULL"""
    with sqlite3.connect(f"file:{room.desk.home}/state/ledger.sqlite?mode=ro", uri=True) as ledger:
        [(results, experiments)] = ledger.execute(counted).fetchall()
    # The usual values are no comparison. Then: all alone, without the one that helps, and last.
    assert (results, experiments) == (said["attempts"] - A_SET, 3)
    # While the change waits, the same question is not asked again.
    again = room.lab("--only", ",".join((FILTERS, CACHE, RECIPES)), "--language", "el")
    assert json.loads(again.stdout)["code"] == "busy", again.stderr


def test_a_stopped_search_goes_on_where_it_was(room: Room) -> None:
    room.does(tokens=[[[FILTERS], 0.5]], slow_s=0.2)
    words = ("--only", FILTERS, "--report-only", "--text", "--language", "el")
    first = room.begun(*words)
    room.wait_for(A_SET + 4)
    first.send_signal(signal.SIGINT)
    _, problem = first.communicate(timeout=PATIENCE_S)
    assert (first.returncode, "goes on where it was" in problem) == (130, True), problem
    before = len(room.ends())
    assert set(runs_of(room.desk).values()) == {"accepted"}

    # While the owner has switched changes off, nothing goes on.
    room.desk.switches(False, False)
    off = room.lab(*words)
    assert len(room.ends()) == before
    assert off.returncode == 1 or "κλειστό" in off.stdout, (off.stdout, off.stderr)
    room.desk.switches(True, True)

    # Switched off in the middle, it says so before the next attempt, and nothing is lost.
    second = room.begun(*words)
    room.wait_for(before + 2)
    room.desk.switches(False, False)
    _, problem = second.communicate(timeout=PATIENCE_S)
    said = "the owner has switched changes off" in problem
    assert (second.returncode, said, "Traceback" in problem) == (1, True, False), problem
    room.desk.switches(True, True)

    done = room.lab(*words)
    assert done.returncode == 0, done.stderr
    assert "Διακόπτες του small" in done.stdout
    assert f"○ {FILTERS}" in done.stdout
    assert "βοηθά" in done.stdout
    assert f"flags set {FILTERS} on --model {MODEL}" in done.stdout
    # The usual values, the switch against nothing, nothing against the switch, and once more
    # against what is in use. Only the attempt that was stopped is made again.
    whole = A_SET * (1 + 3 + 3 + 3)
    ends = room.ends()
    assert len([one for one in ends if not one["result"]["interrupted"]]) == whole
    assert len(ends) <= whole + 1
    assert room.desk.candidates() == []
    assert held_tokens(room.desk) == (0, 0)
    assert set(runs_of(room.desk).values()) <= {"succeeded", "cancelled"}


def test_the_budget_ends_a_search_and_what_was_not_tried_is_named(room: Room) -> None:
    """Room for the usual values and for a few sets, and never more than was allowed."""
    room.does(tokens=[[[FILTERS], 0.5]])
    most = 4_100 * A_SET * 11
    said = room.found("--tokens", str(most), "--only", ",".join((FILTERS, CACHE, EVIDENCE)))
    assert said["used"]["tokens"] <= most
    assert "not_tried" in word_of(said).values()
    assert said["candidate_id"] is None or said["kept"] == [FILTERS]
    assert used_tokens(room.desk) == said["used"]["tokens"]


def test_when_not_even_one_set_fits_only_the_usual_values_are_known(room: Room) -> None:
    room.does(tokens=[[[FILTERS], 0.5]])
    small = room.found("--tokens", str(4_100 * A_SET * 5), "--only", FILTERS)
    assert small["attempts"] == A_SET
    assert (small["ended_early"] is not None, small["kept"]) == (True, None)
    assert small["code"] == "nothing_found"
    assert word_of(small) == {FILTERS: "not_tried"}


def test_no_attempt_begins_that_could_go_over_the_tokens(room: Room) -> None:
    """An attempt uses about 4,100 tokens and may use 200,000, as long as nobody knows what is
    usual. After eight of them the ninth could go over the budget."""
    said = room.found("--tokens", "230000", "--only", FILTERS)
    assert (len(room.ends()), said["ended_early"] is not None) == (8, True)
    assert used_tokens(room.desk) == said["used"]["tokens"] < 230_000


def test_an_arm_that_does_not_say_what_it_used_makes_no_switch_dead(room: Room) -> None:
    room.does(says="nothing", never_fires=[RECIPES])
    said = room.found("--only", RECIPES, "--report-only", "--tokens", str(4_100 * A_SET * 11))
    assert said["never_fired"] == []
    assert word_of(said) == {RECIPES: "no_difference"}
    assert said["attempts_without_account"] == said["attempts"] > 0


def test_an_arm_that_does_not_work_is_refused_and_the_search_begins_when_it_is_repaired(
    room: Room,
) -> None:
    words = ("--only", FILTERS, "--report-only", "--tokens", "2000000")
    room.does(says="other_model")
    done = room.lab(*words)
    assert (done.returncode, "ERR_ARM: the arm works with" in done.stderr) == (1, True), done.stderr
    done = room.lab(*words, arm={"command": ["/bin/sh", "-c", "echo no model >&2; exit 1", PLACE]})
    assert (done.returncode, "Its last words were: no model\n" in done.stderr) == (1, True)
    room.does()
    done = room.lab(*words, arm={"usage_dialect": "openai_chat"})
    assert (done.returncode, "ERR_ARM: nobody could count" in done.stderr) == (1, True), done.stderr

    # Three attempts were enough to see each of the last two.
    assert len(room.ends()) == A_SET + 3 + 3

    # It is still the same trial, and what did not work has cost something, too.
    said = room.found(*words)
    assert set(runs_of(room.desk).values()) == {"cancelled"}
    assert len(runs_of(room.desk)) == 3
    # An attempt that nobody could count is charged as the largest.
    assert 2_000_000 >= said["used"]["tokens"] == used_tokens(room.desk) > 6 * 200_000
    assert held_tokens(room.desk) == (0, 0)

    # Another question about this model has to wait for its day, and it holds no money.
    said = room.found(*words, "--seed", "2")
    assert said["code"] == "rests"
    assert held_tokens(room.desk) == (0, 0)
    told = room.lab(*words, "--seed", "3", "--text", "--language", "en").stdout
    assert told.startswith("No trial is allowed now: ")
    assert FILTERS not in told


def test_what_cannot_be_searched_is_refused_before_the_first_run(room: Room) -> None:
    for words, arm, code in (
        (("--only", "trust.auto_review"), {}, "ERR_FLAG: trust.auto_review is not tried: only you"),
        (("--only", "context.nothing"), {}, "ERR_FLAG: context.nothing is not tried: no switch"),
        ((), {"local": False}, "ERR_BUDGET: this model costs money"),
        (("--dollars", "0"), {"local": False}, "ERR_BUDGET: this model costs money"),
        ((), {"command": ["true"]}, "ERR_ARM: the command of the arm has no {part}"),
        (("--tokens", "0"), {}, "ERR_BUDGET"),
    ):
        done = room.lab(*words, arm=arm)
        assert (done.returncode, code in done.stderr) == (1, True), done.stderr
    room.desk.work.switch(PROPOSE, False)
    done = room.lab("--only", FILTERS)
    assert (done.returncode, "ERR_EVOLVE_OFF" in done.stderr) == (1, True), done.stderr
    assert (room.ends(), runs_of(room.desk)) == ([], {})


def test_what_is_proposed_is_the_set_that_was_measured(room: Room) -> None:
    """One switch does nothing without another one, which nobody has asked for by name. And one
    task is never solved, so nobody can promise that it gets better."""
    room.does(tokens=[[[DEFERRAL, SHORTLIST], 0.5]], loses=[[[], ["open-4"]]])
    said = room.found("--only", SHORTLIST)
    assert (said["kept"], said["against_now"]) == ([DEFERRAL, SHORTLIST], "helps")
    [candidate] = room.desk.candidates()
    sha256 = candidate["candidate"]["candidate_sha256"]
    stored = room.desk.home / "store" / "artifacts" / switches_id(MODEL) / "versions" / sha256
    measured = measured_in({FILE: (stored / FILE).read_bytes()}, MODEL)
    assert [flag for flag, is_on in measured.items() if is_on] == [DEFERRAL, SHORTLIST]
    fixes = json.dumps(candidate["contract"]["expected_fixes"])
    assert [f"open-{number}" in fixes for number in range(TASKS)] == [True] * 4 + [False]


def test_a_search_that_is_killed_again_and_again_makes_no_attempt_and_no_change_twice(
    room: Room,
) -> None:
    """The budget has room for these three switches and not for one more, and what a killed attempt
    has cost does not change what is tried."""
    room.write_tasks(token_limit=20_000)
    room.does(tokens=[[[FILTERS], 0.5]], slow_s=0.1)
    only = (FILTERS, CACHE, EVIDENCE)
    words = ("--tokens", str(4_100 * A_SET * 25 // 2), "--only", ",".join(only))
    # The usual values, all of them alone, the one that helps against nothing, and the last one.
    whole = A_SET * (1 + 5 + 3 + 3)
    for ends in (0, A_SET, A_SET + 7, whole):
        going = room.begun(*words)
        while not runs_of(room.desk):
            time.sleep(0.01)
        room.wait_for(ends)
        going.send_signal(signal.SIGKILL)
        going.communicate(timeout=PATIENCE_S)
    said = room.found(*words)
    done = [
        (one["run"], one["result"]["arm"], record["task_id"], record["repetition"])
        for one in room.ends()
        if not one["result"]["interrupted"]
        for record in [one["result"]["record"]]
    ]
    assert (len(done), len(set(done))) == (whole, whole)
    assert (said["kept"], said["against_now"]) == ([FILTERS], "helps")
    [candidate] = room.desk.candidates()
    assert candidate["candidate"]["candidate_id"] == said["candidate_id"]
    assert len(runs_of(room.desk)) == 3
    assert used_tokens(room.desk) == said["used"]["tokens"] <= int(words[1])


def test_a_search_with_a_paid_model_never_uses_more_than_its_money(room: Room) -> None:
    trials = {"cooldown_hours": 0, "max_per_cluster": 20, "max_per_day": 20}
    room.desk.budget(day={"max_cost_usd": 1_000}, trials=trials)
    each: Json = {"input_per_mtok": 100, "cached_per_mtok": 100, "output_per_mtok": 100}
    each["writes_billed_as_input"] = True
    table = {"source": "an example", "as_of": "2026-12-25", "prices": {MODEL: each}}
    known = ("--prices", str(room.folder / "prices.json"))
    Path(known[1]).write_text(json.dumps(table), encoding="utf-8")
    words, paid = ("--only", FILTERS, "--report-only", "--allow-live"), {"local": False}
    # An attempt costs 40 cents, and none begins for which there may be too little.
    room.does(slow_s=0.1)
    done = room.lab(*words, *known, "--dollars", "3", arm=paid)
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert (said["attempts"], said["ended_early"] is not None) == (0, True)
    assert len(room.ends()) == 7
    assert 2.5 < said["used"]["cost_usd"] <= 3

    # When nobody knows what it costs, that is no reason to go on for nothing.
    done = room.lab(*words, "--dollars", "90", arm=paid)
    assert (done.returncode, "ERR_PRICE: nobody knows" in done.stderr) == (1, True), done.stderr
    assert len(room.ends()) == 7 + 3
    # The price is known now. One of which nobody knows it may have cost 20 dollars. With the one
    # that is killed there are four of them, and for a fifth there would be too little.
    for number in (1, 2):
        going = room.begun(*words, *known, "--dollars", "90", arm=paid)
        room.wait_for(7 + 3 + 3 * number, and_one_more=True)
        going.send_signal(signal.SIGKILL)
        going.communicate(timeout=PATIENCE_S)
    before = len(room.ends())
    said = json.loads(room.lab(*words, *known, "--dollars", "90", arm=paid).stdout)
    assert "money" in said["ended_early"]
    assert len(room.ends()) <= before + 1


def test_an_arm_that_says_that_it_needs_no_tokens_is_refused(room: Room) -> None:
    room.does(says="no_tokens")
    done = room.lab("--only", FILTERS, "--report-only")
    is_said = "ERR_ARM: the arm says that open-" in done.stderr
    assert (done.returncode, is_said) == (1, True), done.stderr
