"""What the review does, with the real kernel (plan §10.7, H3, §10.6, §0)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import pytest
from harness_evolve.homeostasis import HOMEOSTASIS, Homeostasis, Review
from harness_evolve.homeostasis.account import Problem, read
from harness_memory.curator import Curator, Sources
from tests.harness_evolve.homeostasis.kernel_support import (
    SKILL,
    Json,
    TimeLine,
    a_kernel_on_a_clock,
    a_run_at_work,
    install,
    install_files,
    live_folder,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"
DECLARED = "memory-policy"
PURPOSE = "Κανόνες για τους τόνους των ελληνικών λέξεων."
OTHER_PURPOSE = "Ένα εντελώς άλλο θέμα: το ημερολόγιο των συναντήσεων της ομάδας."


def text_only(purpose: str = PURPOSE) -> dict[str, bytes]:
    """A plugin of text only: its ring is 2A, and it runs nothing."""
    organ = {"organ_id": DECLARED, "purpose": purpose, "prompt_cost_tokens": 90}
    return {
        "organ.json": json.dumps(organ, ensure_ascii=False).encode("utf-8"),
        "policy.json": b'{"keep": 1}\n',
    }


@dataclass
class Desk:
    lab: Lab
    time: TimeLine

    def homeostasis(self) -> Homeostasis:
        return Homeostasis(self.lab.system, self.lab.home, self.time, owner=self.lab.owner)

    def review(self) -> Review:
        return self.homeostasis().review()

    def records(self) -> dict[str, Json]:
        rows = self.lab.system.call("ledger.organ_accounts", {"limit": 200})["items"]
        return {str(row["organ_id"]): row for row in rows}

    def idle(self, *organs: str, runs: int = 10) -> None:
        for _ in range(runs if organs else 0):
            ran(self.lab, *organs)

    def away(self) -> list[str]:
        found: list[str] = self.lab.system.call("store.list_organs", {"limit": 200})["items"]
        return found

    def weak(self, *organs: str) -> Review:
        """Sixty days ago they were seen for the first time, thirty days ago they were found
        unused, and today they still are."""
        self.time.days(-60)
        self.review()
        for _ in range(2):
            self.time.days(30.01)
            self.idle(*organs)
            done = self.review()
        return done


@pytest.fixture
def desk() -> Iterator[Desk]:
    with a_kernel_on_a_clock(sealed=True) as (lab, clock):
        Work(lab).switch(HOMEOSTASIS, True)
        lab.automatic(False)
        yield Desk(lab, TimeLine(clock))


def _steps(done: Review) -> list[tuple[str, str, str, str]]:
    return [(step.organ_id, step.before, step.after, step.reason) for step in done.steps]


def _proposals(done: Review) -> list[tuple[str, str, str]]:
    return [(one.organ_id, one.kind, one.reason) for one in done.proposals]


def _said(done: Review, organ: str) -> tuple[Any, Any]:
    shown = next(row for row in done.accounts if row["organ_id"] == organ)
    return shown["action"], shown["reason"]


def test_while_the_switch_is_off_a_review_changes_nothing(desk: Desk) -> None:
    install(desk.lab, "tokenizer_template", ORGAN)
    desk.time.days(-60)
    desk.review()
    desk.time.days(60)
    desk.idle(ORGAN)
    before = desk.records()
    Work(desk.lab).switch(HOMEOSTASIS, False)
    done = desk.review()
    assert (done.switched_on, done.steps) == (False, [])
    # It is still told what the rules say.
    assert _said(done, ORGAN) == ("mark_stale", "unused")
    assert [row["applied"] for row in done.accounts] == [False]
    assert desk.records() == before


def test_a_new_plugin_is_recorded_and_rests(desk: Desk) -> None:
    install(desk.lab, "tokenizer_template", ORGAN)
    desk.idle(ORGAN)
    done = desk.review()
    assert (_said(done, ORGAN), done.steps) == (("keep", "new"), [])
    record = desk.records()[ORGAN]
    assert (record["state"], record["organ_kind"]) == ("active", "tokenizer")
    # Called again at once, it changes nothing.
    assert (desk.review().steps, desk.records()[ORGAN]) == ([], record)


def test_a_weak_plugin_comes_back_at_its_next_use(desk: Desk) -> None:
    install(desk.lab, "tokenizer_template", ORGAN)
    install_files(desk.lab, "tools-pdf", "mcp_policy", text_only(OTHER_PURPOSE))
    desk.time.days(-60)
    desk.review()
    desk.time.days(60)
    desk.idle(ORGAN, "tools-pdf")
    # What tools there are stands in the prompt, and can be found without it. Nothing else can.
    assert _steps(desk.review()) == [
        (ORGAN, "active", "stale", "unused"), ("tools-pdf", "active", "lazy", "unused"),
    ]  # fmt: skip
    assert desk.records()["tools-pdf"]["state"] == "lazy"
    ran(desk.lab, used={ORGAN: 90})
    assert _steps(desk.review()) == [(ORGAN, "stale", "active", "used_again")]
    assert desk.records()[ORGAN]["state"] == "active"


def test_a_plugin_of_text_goes_through_the_gate_and_comes_back(desk: Desk) -> None:
    """Ring 0 of this kernel is sealed, and the owner lets automatic changes through."""
    lab = desk.lab
    lab.automatic()
    install_files(lab, DECLARED, "context_policy", text_only())
    live = live_folder(lab, DECLARED)
    before = {path.name: path.read_bytes() for path in live.iterdir()}
    done = desk.weak(DECLARED)
    assert (done.automatic, done.proposals) == (True, [])
    assert _steps(done) == [(DECLARED, "stale", "archived", "unused_long")]
    assert (desk.away(), live.exists()) == ([DECLARED], False)
    assert desk.records()[DECLARED]["state"] == "archived"
    assert _said(desk.review(), DECLARED) == ("keep", "archived")
    desk.homeostasis().restore(DECLARED)
    assert {path.name: path.read_bytes() for path in live.iterdir()} == before
    # Its thirty days begin again.
    assert _said(desk.review(), DECLARED) == ("keep", "new")


def test_what_runs_code_becomes_a_proposal(desk: Desk) -> None:
    desk.lab.automatic()
    install(desk.lab, "tokenizer_template", ORGAN)
    done = desk.weak(ORGAN)
    assert (_proposals(done), done.steps) == ([(ORGAN, "archive", "runs_code")], [])
    assert done.proposals[0].numbers["offered"] == 10
    assert (desk.away(), desk.records()[ORGAN]["state"]) == ([], "stale")


def test_without_the_gate_a_plugin_of_text_is_a_proposal(desk: Desk) -> None:
    install_files(desk.lab, DECLARED, "context_policy", text_only())
    done = desk.weak(DECLARED)
    assert done.automatic is False
    assert _proposals(done) == [(DECLARED, "archive", "gate_closed")]
    assert desk.away() == []


def test_what_somebody_has_edited_is_not_put_away(desk: Desk) -> None:
    desk.lab.automatic()
    install_files(desk.lab, DECLARED, "context_policy", text_only())
    policy = live_folder(desk.lab, DECLARED) / "policy.json"
    policy.chmod(0o600)
    policy.write_text('{"keep": 2}\n')
    done = desk.weak(DECLARED)
    assert (_proposals(done), done.steps) == ([(DECLARED, "archive", "edited")], [])
    assert (desk.away(), policy.read_text()) == ([], '{"keep": 2}\n')


@pytest.mark.parametrize("damage", ["{", '{"evolution_enabled": "yes"}', None])
def test_a_stopped_evolution_changes_nothing(desk: Desk, damage: str | None) -> None:
    lab = desk.lab
    lab.automatic()
    install_files(lab, DECLARED, "context_policy", text_only())
    desk.time.days(-60)
    desk.review()
    desk.time.days(60)
    desk.idle(DECLARED)
    if damage is None:
        off: Json = {"evolution_enabled": False, "growth_enabled": True}
        lab.owner.call("guards.set_killswitch", off)
    else:
        # A file that cannot be read means off.
        (lab.home / "config/killswitch.json").write_text(damage)
    done = desk.review()
    assert (done.evolves, done.automatic, done.steps) == (False, False, [])
    # The numbers are kept meanwhile, and the state is as it was.
    record = desk.records()[DECLARED]
    assert (record["state"], _said(done, DECLARED)) == ("active", ("mark_stale", "unused"))
    lab.automatic()
    assert _steps(desk.review()) == [(DECLARED, "active", "stale", "unused")]
    # What is used again comes back, whatever the switch says.
    lab.owner.call("guards.set_killswitch", {"evolution_enabled": False, "growth_enabled": False})
    ran(lab, used={DECLARED: 9})
    assert _steps(desk.review()) == [(DECLARED, "stale", "active", "used_again")]


def test_a_pinned_plugin_is_never_put_away(desk: Desk) -> None:
    desk.lab.automatic()
    install_files(desk.lab, DECLARED, "context_policy", text_only())
    desk.review()
    desk.lab.owner.call("ledger.pin_organ", {"organ_id": DECLARED, "pinned": True})
    done = desk.weak(DECLARED)
    assert (_said(done, DECLARED), done.steps) == (("keep", "pinned"), [])
    assert (desk.away(), desk.records()[DECLARED]["pinned"]) == ([], True)


def test_a_run_at_work_keeps_its_plugins_and_no_other(desk: Desk) -> None:
    lab = desk.lab
    lab.automatic()
    install_files(lab, DECLARED, "context_policy", text_only())
    install_files(lab, "memory-idle", "context_policy", text_only(OTHER_PURPOSE))
    desk.time.days(-31)
    desk.review()
    desk.time.days(31)
    desk.idle(DECLARED, "memory-idle")
    with a_run_at_work(lab, DECLARED):
        done = desk.review()
        assert _said(done, DECLARED) == ("keep", "at_work")
        assert _steps(done) == [("memory-idle", "active", "stale", "unused")]
    assert _steps(desk.review()) == [(DECLARED, "active", "stale", "unused")]


def test_one_that_often_fails_is_shown_and_not_touched(desk: Desk) -> None:
    lab = desk.lab
    lab.automatic()
    install_files(lab, DECLARED, "context_policy", text_only())
    for number in range(10):
        ran(lab, used={DECLARED: 90}, kind="task_fail" if number < 5 else "task_done")
    done = desk.review()
    assert (_proposals(done), done.steps) == ([(DECLARED, "archive", "often_wrong")], [])
    numbers = done.proposals[0].numbers
    assert (numbers["uses"], numbers["errors"]) == (10, 5)
    assert desk.away() == []


def test_a_rule_that_never_has_room_is_proposed_to_go(desk: Desk) -> None:
    rule = "rule.commits"
    files = {"RULE.md": "Κράτα το μήνυμα μικρό.\n".encode()}
    install_files(desk.lab, rule, "prompt_module", files)
    desk.idle(rule, runs=5)
    done = desk.review()
    assert (_proposals(done), done.steps) == ([(rule, "undo", "never_had_room")], [])
    # The kernel keeps accounts of plugins, and a rule is none.
    assert desk.records() == {}


def test_a_merge_is_only_a_proposal(desk: Desk) -> None:
    desk.lab.automatic()
    for organ in ("memory-one", "memory-two"):
        install_files(desk.lab, organ, "context_policy", text_only())
    done = desk.review()
    assert _proposals(done) == [("memory-one", "merge", "alike")]
    assert done.proposals[0].with_ == ("memory-two",)
    assert (done.steps, desk.away()) == ([], [])


def test_a_script_named_as_text_is_still_executable(desk: Desk) -> None:
    files = text_only() | {"notes.txt": b"console.log('hi')\n"}
    install_files(desk.lab, DECLARED, "context_policy", files, frozenset({"notes.txt"}))
    desk.lab.automatic()
    assert _proposals(desk.weak(DECLARED)) == [(DECLARED, "archive", "runs_code")]


def test_the_curator_and_homeostasis_never_both_act_on_one_plugin(desk: Desk) -> None:
    lab = desk.lab
    install(lab, "tokenizer_template", ORGAN)
    install_files(lab, "skill.greek", "skill", SKILL)
    desk.review()
    assert list(desk.records()) == [ORGAN]
    empty = lab.home / "defaults" / "skills"
    empty.mkdir(parents=True)
    curator = Curator(Sources(lab.home, empty, lab.system), lab.system, lab.owner)
    # The curator has the skills, and leaves the tokenizer alone.
    assert [one.skill for one in curator.review(desk.time.now()).accounts] == ["skill.greek"]
    before = desk.records()
    desk.review()
    assert desk.records() == before


def test_the_owners_list_keeps_a_plugin(desk: Desk) -> None:
    lab = desk.lab
    install_files(lab, DECLARED, "context_policy", text_only())
    install_files(lab, "memory-other", "context_policy", text_only(OTHER_PURPOSE))
    kept = json.dumps({"protected": [DECLARED]})
    (lab.home / "config" / "homeostasis.json").write_text(kept)
    desk.time.days(-35)
    desk.review()
    desk.time.days(35)
    desk.idle(DECLARED, "memory-other")
    done = desk.review()
    assert [step.organ_id for step in done.steps] == ["memory-other"]
    assert _said(done, DECLARED) == ("keep", "owner_keeps")


@pytest.mark.parametrize("written", ["{not json", '{"protected": "all"}', '["a"]', '{"keep": []}'])
def test_a_damaged_list_decides_nothing(desk: Desk, written: str) -> None:
    install_files(desk.lab, DECLARED, "context_policy", text_only())
    install_files(desk.lab, "memory-twin", "context_policy", text_only())
    (desk.lab.home / "config" / "homeostasis.json").write_text(written)
    done = desk.review()
    assert (done.steps, done.proposals, desk.records()) == ([], [], {})
    assert done.problems == [Problem("list_damaged", "config/homeostasis.json")]
    # The person still sees what there is, and still decides.
    assert _said(done, DECLARED) == ("keep", "list_damaged")
    assert [row["applied"] for row in done.accounts] == [False, False]
    desk.homeostasis().approve_archive(DECLARED)
    assert desk.away() == [DECLARED]


def test_a_damaged_account_decides_nothing_and_blocks_no_person(desk: Desk) -> None:
    """The kernel gives no account then. The way back needs none."""
    install_files(desk.lab, DECLARED, "context_policy", text_only())
    install_files(desk.lab, "memory-other", "context_policy", text_only(OTHER_PURPOSE))
    desk.review()
    with sqlite3.connect(desk.lab.home / "state" / "ledger.sqlite", timeout=5) as ledger:
        ledger.execute(
            "UPDATE organ_metrics SET state_since_utc = 'χθες' WHERE organ_id = ?",
            ("memory-other",),
        )
    desk.idle(DECLARED)
    done = desk.review()
    assert (done.steps, len(done.accounts)) == ([], 2)
    assert done.problems == [Problem("accounts_damaged", "ledger.organ_accounts", "ERR_INTERNAL")]
    assert [row["applied"] for row in done.accounts] == [False, False]
    desk.homeostasis().approve_archive(DECLARED)
    assert desk.away() == [DECLARED]
    desk.homeostasis().restore(DECLARED)
    assert desk.away() == []


def test_a_pin_in_the_archive_stops_no_review(desk: Desk) -> None:
    """The kernel lets the owner pin what is put away, and then takes no more word about it."""
    install_files(desk.lab, DECLARED, "context_policy", text_only())
    install_files(desk.lab, "memory-other", "context_policy", text_only(OTHER_PURPOSE))
    ran(desk.lab, used={DECLARED: 9})
    desk.review()
    desk.homeostasis().approve_archive(DECLARED)
    desk.lab.owner.call("ledger.pin_organ", {"organ_id": DECLARED, "pinned": True})
    # Its use has left the thirty days, so its numbers are other ones now.
    desk.time.days(31)
    desk.idle("memory-other")
    done = desk.review()
    assert _said(done, DECLARED) == ("keep", "archived")
    assert _steps(done) == [("memory-other", "active", "stale", "unused")]


def test_a_weak_plugin_that_was_improved_is_not_put_away_for_its_past(desk: Desk) -> None:
    lab = desk.lab
    lab.automatic()
    install_files(lab, DECLARED, "context_policy", text_only())
    desk.time.days(-59)
    desk.review()
    desk.time.days(30.01)
    desk.idle(DECLARED)
    assert _steps(desk.review()) == [(DECLARED, "active", "stale", "unused")]
    better = text_only() | {"policy.json": b'{"keep": 2}\n'}
    install_files(lab, DECLARED, "context_policy", better)
    desk.time.days(30.01)
    desk.idle(DECLARED)
    done = desk.review()
    assert (_said(done, DECLARED), done.steps, desk.away()) == (("keep", "new"), [], [])


def test_a_clock_that_jumps_moves_one_step(desk: Desk) -> None:
    lab = desk.lab
    lab.automatic()
    install_files(lab, DECLARED, "context_policy", text_only())
    desk.time.days(-400)
    desk.review()
    desk.time.days(400)
    desk.idle(DECLARED)
    assert _steps(desk.review()) == [(DECLARED, "active", "stale", "unused")]
    assert (_said(desk.review(), DECLARED), desk.away()) == (("keep", "waits"), [])
    # The clock goes back, and the count begins again there.
    desk.time.days(-20)
    assert _said(desk.review(), DECLARED) == ("keep", "clock_went_back")
    since = desk.records()[DECLARED]["state_since_utc"]
    assert since.startswith((desk.time.now() - timedelta(0)).strftime("%Y-%m-%d"))


def test_the_averages_of_an_account_are_not_made_up(desk: Desk) -> None:
    """Appendix A keeps numbers. What nobody has measured is null in the review, and in the account
    it stays the last number that was measured."""
    lab = desk.lab
    install_files(lab, DECLARED, "context_policy", text_only())
    ran(lab, used={DECLARED: 70}, wall_ms=400)
    desk.review()
    before = desk.records()[DECLARED]
    assert (before["avg_prompt_tokens"], before["avg_wall_ms"]) == (70, 400)
    desk.time.days(31)
    unmeasured: Json = {"used": [{"part_id": DECLARED, "tokens": None}], "offered": []}
    lab.system.call(
        "ledger.record_telemetry",
        {
            "origin_id": "user", "session_hash": "ab" * 32, "project_id": "p", "model_id": "m",
            "provider_id": "l", "kind": "task_done", "artifact_versions": {},
            "metadata": {"organs": unmeasured},
        },
    )  # fmt: skip
    done = desk.review()
    numbers = next(row for row in done.accounts if row["organ_id"] == DECLARED)["numbers"]
    measured = [numbers[name] for name in ("uses", "avg_prompt_tokens", "avg_wall_ms")]
    assert measured == [1, None, None]
    after = desk.records()[DECLARED]
    assert (after["avg_prompt_tokens"], after["avg_wall_ms"]) == (70, 400)


def test_a_review_writes_no_run_of_its_own(desk: Desk) -> None:
    """The observer reads runs only. A review writes none, so it cannot count as use of a plugin."""
    install(desk.lab, "tokenizer_template", ORGAN)
    since: Json = {"since_utc": "2000-01-01T00:00:00.000Z", "limit": 1000}

    def told() -> tuple[list[Json], list[Json]]:
        runs = desk.lab.system.call("run.list", {"limit": 500})["runs"]
        return desk.lab.system.call("ledger.query_telemetry", since), runs

    before = told()
    desk.weak()
    assert told() == before
    assert read(desk.lab.system, desk.lab.home, desk.time.now()).accounts[0].uses == 0
