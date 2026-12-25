"""Whole searches: a real kernel, the arena with its graders, the store, and an arm of its own
process whose answer depends on the switches that it is given (`played_switches.py`)."""

from __future__ import annotations

import json
import signal
import sqlite3
import subprocess
import sys
import time
from collections.abc import Iterator
from dataclasses import dataclass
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
TASKS = 5
A_SET = TASKS * 3


@dataclass
class Room:
    desk: Desk
    folder: Path

    @property
    def suite(self) -> Path:
        return self.folder / "suite"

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

    def found(self, *more: str) -> Json:
        done = self.lab(*more)
        assert done.returncode == 0, done.stderr
        said: Json = json.loads(done.stdout)
        return said

    def ends(self) -> list[Json]:
        """The ends of all attempts, in all runs of all searches."""
        places = sorted((self.desk.home / "evals" / "trials").glob("search-*/*/attempts.jsonl"))
        lines = [one for place in places for one in place.read_text(encoding="utf-8").split("\n")]
        return [one for one in map(json.loads, filter(None, lines)) if one["event"] == "end"]


@pytest.fixture
def room(tmp_path: Path) -> Iterator[Room]:
    """A person who has done four large tasks with this model, and five small ones to try it on."""
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        made = Room(desk, tmp_path)
        for number in range(TASKS):
            name = f"open-{number}"
            draft = question_draft(name) | {"family": name}
            draft["prompt"] = f"{draft['prompt']}\nThis is question {number}.\n"
            write_task(made.suite / "tasks" / name, draft)
        made.does()
        for number in range(4):
            work.run(f"Εργασία {number}", Task(model=MODEL, tokens=60_000_000))
        work.look()
        yield made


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
    first = subprocess.Popen(
        room.command(*words),
        cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )  # fmt: skip
    end = time.monotonic() + PATIENCE_S
    while len(room.ends()) < A_SET + 4:
        assert time.monotonic() < end and first.poll() is None
        time.sleep(0.1)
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
    most = 4_100 * A_SET * 8
    said = room.found("--tokens", str(most), "--only", ",".join((FILTERS, CACHE, EVIDENCE)))
    assert said["used"]["tokens"] <= most
    assert "not_tried" in word_of(said).values()
    assert said["candidate_id"] is None or said["kept"] == [FILTERS]
    assert used_tokens(room.desk) == said["used"]["tokens"]


def test_when_not_even_one_set_fits_only_the_usual_values_are_known(room: Room) -> None:
    room.does(tokens=[[[FILTERS], 0.5]])
    small = room.found("--tokens", str(4_100 * A_SET * 3), "--only", FILTERS)
    assert small["attempts"] == A_SET
    assert (small["ended_early"] is not None, small["kept"]) == (True, None)
    assert small["code"] == "nothing_found"
    assert word_of(small) == {FILTERS: "not_tried"}


def test_an_arm_that_does_not_say_what_it_used_makes_no_switch_dead(room: Room) -> None:
    room.does(says="nothing", never_fires=[RECIPES])
    said = room.found("--only", RECIPES, "--report-only", "--tokens", str(4_100 * A_SET * 8))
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
        ((), {"command": ["true"]}, "ERR_ARM: the command of the arm has no {part}"),
        (("--tokens", "0"), {}, "ERR_BUDGET"),
    ):
        done = room.lab(*words, arm=arm)
        assert (done.returncode, code in done.stderr) == (1, True), done.stderr
    room.desk.work.switch(PROPOSE, False)
    done = room.lab("--only", FILTERS)
    assert (done.returncode, "ERR_EVOLVE_OFF" in done.stderr) == (1, True), done.stderr
    assert (room.ends(), runs_of(room.desk)) == ([], {})
