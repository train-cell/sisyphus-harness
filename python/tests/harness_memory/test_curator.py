"""The account of each skill and what follows from it (§9.3, H9, H3): stale, put away, pinned,
brought back. The clock of these tests is moved by the test."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from harness_memory.curator import Catalog, Curator, Review, Sources
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json
from harness_protocol.client import KernelError
from tests.harness_memory.memory_support import Lab, a_lab
from tests.harness_memory.skill_support import made_skill, promoted, words_in

START = datetime.now(UTC).replace(microsecond=0)
DAY = timedelta(days=1)


@pytest.fixture
def lab() -> Iterator[Lab]:
    """The owner of this kernel can turn automatic changes on."""
    yield from a_lab(sealed=True)


def _use(skill: str, tokens: int) -> Json:
    return {"part_id": skill, "tokens": tokens}


class Bench:
    """A curator over the skills of one folder and of the store."""

    def __init__(self, lab: Lab, defaults: Path, *, is_on: bool = True) -> None:
        self.lab = lab
        lab.automatic(is_on)
        self.sources = Sources(lab.home, defaults, lab.system)
        self.curator = Curator(self.sources, lab.system, lab.owner)

    def after(self, days: float) -> Review:
        return self.curator.review(START + days * DAY)

    def state(self, skill: str) -> str:
        return str(self.curator.accounts()[skill]["state"])

    def catalog(self) -> Catalog:
        return Catalog(self.sources.read(), self.curator.accounts(), self.curator.put_away())

    def used(self, *skills: str, origin: str = "user", **more: Any) -> None:
        organs: Json = {"used": [_use(skill, 100) for skill in skills], **more}
        self.happened("task_done", organs, origin)

    def happened(self, kind: str, organs: Json, origin: str = "user") -> None:
        event: Json = {
            "origin_id": origin, "session_hash": "ab" * 32, "project_id": None, "model_id": "m",
            "provider_id": "p", "kind": kind, "failure_class": None, "gap_signature": None,
            "artifact_versions": {}, "prompt_tokens": None, "cached_tokens": None,
            "completion_tokens": None, "predicted_tokens": None, "wall_ms": 50, "ttft_ms": None,
            "decode_tps": None, "metadata": {"organs": organs},
        }  # fmt: skip
        self.lab.system.call("ledger.record_telemetry", event)


def steps(review: Review) -> list[tuple[str, str, str]]:
    return [(step.skill, step.before, step.now) for step in review.steps]


def everything_in(folder: Path) -> dict[str, tuple[bytes, int]]:
    files = sorted(path for path in folder.rglob("*") if path.is_file())
    return {
        str(path.relative_to(folder)): (path.read_bytes(), path.stat().st_mode & 0o7777)
        for path in files
    }


# The account


def test_the_account_has_use_errors_and_cost_of_real_work_only(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    made_skill(tmp_path, "two", "Writes invoices.", "Read the numbers.")
    bench = Bench(lab, tmp_path)
    bench.used("skill.one", "skill.two")
    bench.happened("task_fail", {"used": [_use("skill.one", 301)]})
    bench.happened("user_correction", {"wrong": ["skill.one"], "missed": ["skill.two"]})
    for origin in ("eval_run", "evolve_trial", "growth_trial", "curator_job", "replay", "test"):
        bench.used("skill.one", origin=origin)
    review = bench.after(0)
    one, two = review.accounts
    assert (one.skill, one.uses, one.errors, one.wrong, one.missed) == ("skill.one", 2, 1, 1, 0)
    assert (one.prompt_tokens, one.wall_ms, one.state) == (201, 50, "active")
    assert (two.uses, two.errors, two.wrong, two.missed) == (1, 0, 0, 1)
    assert one.last_used is not None
    stored = bench.curator.accounts()["skill.one"]
    assert (stored["invocations_30d"], stored["errors_30d"], stored["provenance"]) == (
        2, 1, "upstream",
    )  # fmt: skip
    assert (review.steps, review.proposals, review.problems) == ([], [], [])
    # What is 30 days old leaves the account, and the moment of the last use stays.
    later = bench.after(29.5).accounts[0]
    assert later.uses == 2
    much_later = bench.after(31).accounts[0]
    assert (much_later.uses, much_later.last_used) == (0, one.last_used)


def test_a_review_that_is_repeated_changes_nothing(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    promoted(lab, "skill.two")
    bench = Bench(lab, tmp_path)
    for day in (0, 14, 30):
        bench.after(day)
        before = bench.curator.accounts()
        again = bench.after(day)
        assert (steps(again), bench.curator.accounts()) == ([], before)


# The states


def test_an_unused_skill_gets_stale_and_is_then_put_away(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path)
    assert steps(bench.after(0)) == []
    assert steps(bench.after(13.99)) == []
    assert bench.catalog().listing(words_in).shown == ["one"]
    review = bench.after(14)
    assert steps(review) == [("skill.one", "active", "stale")]
    assert "14 days" in review.steps[0].reason
    # It costs no tokens any more, and whoever asks for it by name still gets it.
    assert bench.catalog().listing(words_in).shown == []
    assert bench.catalog().find("one").name == "one"
    assert steps(bench.after(29.99)) == []
    assert steps(bench.after(30)) == [("skill.one", "stale", "archived")]
    with pytest.raises(MemoryFailure, match="restore it"):
        bench.catalog().find("one")
    assert (tmp_path / "one" / "SKILL.md").is_file()
    assert steps(bench.after(300)) == []


def test_use_keeps_a_skill_and_wakes_a_stale_one(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path)
    bench.curator.review(START - 10 * DAY)
    bench.used("skill.one")
    # It was used now, so the 14 days count from now and not from the first look.
    assert steps(bench.after(13.9)) == []
    assert steps(bench.after(14.1)) == [("skill.one", "active", "stale")]
    assert steps(bench.after(14.2)) == []


def test_a_stale_skill_that_is_used_again_is_active_again(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path)
    bench.curator.review(START - 20 * DAY)
    assert steps(bench.curator.review(START - 5 * DAY)) == [("skill.one", "active", "stale")]
    bench.used("skill.one")
    review = bench.after(0.01)
    assert steps(review) == [("skill.one", "stale", "active")]
    assert "used again" in review.steps[0].reason


def test_a_change_of_the_text_counts_as_care(lab: Lab, tmp_path: Path) -> None:
    folder = made_skill(tmp_path, "one")
    live = promoted(lab, "skill.two")
    bench = Bench(lab, tmp_path)
    bench.after(0)
    bench.after(15)
    (folder / "SKILL.md").write_text("---\nname: one\ndescription: Other.\n---\n")
    (live / "SKILL.md").write_text("---\nname: two\ndescription: By hand.\n---\n")
    assert steps(bench.after(31)) == [
        ("skill.two", "stale", "active"),
        ("skill.one", "stale", "active"),
    ]
    assert steps(bench.after(44)) == []


def test_a_clock_that_jumps_puts_nothing_away(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path)
    bench.after(0)
    # Two months later, or a clock that is wrong: one step at most, whatever the number of looks.
    assert steps(bench.after(60)) == [("skill.one", "active", "stale")]
    assert steps(bench.after(60.5)) == []
    # The clock is right again.
    review = bench.after(1)
    assert steps(review) == [("skill.one", "stale", "active")]
    assert "clock" in review.steps[0].reason
    assert steps(bench.after(14.9)) == []
    assert steps(bench.after(15)) == [("skill.one", "active", "stale")]
    # A clock that runs a little behind is no jump.
    assert steps(bench.curator.review(START + 15 * DAY - timedelta(minutes=30))) == []


# What stays as it is


def test_what_is_pinned_is_left_alone(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    promoted(lab, "skill.two")
    bench = Bench(lab, tmp_path)
    for skill in ("skill.one", "skill.two"):
        assert bench.curator.pin(skill, True, START)["pinned"]
    for day in (14, 30, 90, 400):
        assert steps(bench.after(day)) == []
    with pytest.raises(MemoryFailure) as caught:
        bench.curator.archive("skill.two", START)
    assert caught.value.code == "ERR_SKILL_PINNED"
    with pytest.raises(KernelError) as by_kernel:
        lab.owner.call("store.archive_organ", {"artifact_id": "skill.two"})
    assert by_kernel.value.code == "ERR_CONTRACT_RULE"
    bench.curator.pin("skill.one", False, START)
    assert steps(bench.after(400)) == [("skill.one", "active", "stale")]
    # Whoever pins a stale one wants it back in the list.
    assert bench.curator.pin("skill.one", True, START + 400 * DAY)["state"] == "active"
    with pytest.raises(KernelError):
        bench.curator.pin("skill.none", True, START)


def job(lab: Lab, does: Json | str) -> str:
    """A job of the clock in the real kernel, once a year. It gives its number."""
    text = does if isinstance(does, str) else json.dumps(does, ensure_ascii=False)
    params: Json = {
        "project_id": "cron", "retention_class": "permanent", "data_hex": text.encode().hex(),
    }  # fmt: skip
    blob = lab.system.call("store.put_blob", params)
    made = lab.owner.call(
        "cron.register",
        {
            "name": f"δουλειά {blob['sha256'][:12]}",
            "trigger": {"kind": "cron_expression", "expression": "0 9 24 12 *"},
            "timezone": "UTC", "origin_kind": "human", "blueprint_sha256": blob["sha256"],
            "missed_run_policy": "skip", "permissions": [],
            "next_run_utc": "2099-12-24T09:00:00.000Z",
        },
    )  # fmt: skip
    return str(made["job_id"])


def test_what_a_job_needs_is_left_alone_even_when_it_runs_once_a_year(
    lab: Lab, tmp_path: Path
) -> None:
    for name in ("by-goal", "by_name", "by-id", "by-run", "of-a-job-that-is-off", "free"):
        made_skill(tmp_path, name)
    job(lab, {"goal": "Κάθε χρόνο: τρέξε /BY-GOAL για το έργο" + " μακρύ" * 9000})
    job(lab, {"goal": "x", "skills": ["By-Name", "skill.by-id", 7]})
    off = job(lab, {"goal": "use of-a-job-that-is-off"})
    lab.owner.call("cron.pause", {"job_id": off})
    job(lab, {"text": "a reminder"})
    bench = Bench(lab, tmp_path)
    bench.used("skill.by-run", origin="cron_run")
    bench.after(0)
    assert steps(bench.after(20)) == [
        ("skill.free", "active", "stale"),
        ("skill.of-a-job-that-is-off", "active", "stale"),
    ]


def test_a_job_that_runs_seldom_keeps_what_it_used_and_what_its_goal_calls_for(
    lab: Lab, tmp_path: Path
) -> None:
    made_skill(tmp_path, "mender", header="metadata: {triggers-en: failing test}\n")
    made_skill(tmp_path, "notes", header="metadata: {triggers-el: σημειώσεις έκδοσης}\n")
    # Its name is another one than its ID.
    made_skill(tmp_path, "yearly", folder="release_v2")
    made_skill(tmp_path, "free")
    jobs = [
        job(lab, {"goal": "Every two months: look after the build"}),
        # It never ran, and it names no skill. The words of its goal will choose one.
        job(lab, {"goal": "Κάθε Δεκέμβρη γράψε τις ΣΗΜΕΙΩΣΕΙΣ της έκδοσης"}),
        job(lab, {"goal": "Once a year: skill.release_v2, please"}),
        job(lab, {"goal": "/nobody-knows-this"}),
    ]
    bench = Bench(lab, tmp_path)
    bench.used("skill.mender", origin="cron_run")
    seen = [step for day in (0, 20, 40, 58, 80, 300) for step in steps(bench.after(day))]
    assert seen == [("skill.free", "active", "stale"), ("skill.free", "stale", "archived")]
    # A job may be described without a goal, and what jobs used counts all the same.
    for one in jobs:
        lab.owner.call("cron.pause", {"job_id": one})
    bare = job(lab, {"steps": ["1", "2"]})
    assert "skill.mender" not in {skill for skill, _, _ in steps(bench.after(301))}
    # A job that was switched off needs nothing any more.
    lab.owner.call("cron.pause", {"job_id": bare})
    assert ("skill.mender", "active", "stale") in steps(bench.after(301))


def test_a_skill_that_somebody_missed_is_not_put_away(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path)
    bench.curator.review(START - 20 * DAY)
    assert steps(bench.curator.review(START - 5 * DAY)) == [("skill.one", "active", "stale")]
    bench.happened("user_correction", {"missed": ["skill.one"]})
    review = bench.after(0.1)
    assert steps(review) == [("skill.one", "stale", "active")]
    assert "missing" in review.steps[0].reason
    assert steps(bench.after(29)) == []
    assert steps(bench.after(31)) == [("skill.one", "active", "stale")]


@pytest.mark.parametrize("broken", ["no json", "[1]", '"text"', '{"goal": 1'])
def test_nothing_is_put_away_while_a_job_cannot_be_read(
    lab: Lab, tmp_path: Path, broken: str
) -> None:
    made_skill(tmp_path, "one")
    job(lab, broken)
    bench = Bench(lab, tmp_path)
    bench.after(0)
    bench.after(14)
    review = bench.after(30)
    assert steps(review) == []
    assert review.proposals == []
    assert [problem.code for problem in review.problems] == ["ERR_SKILL_JOBS"]
    assert bench.state("skill.one") == "stale"


# Away and back


def test_a_skill_of_the_store_comes_back_with_every_byte(lab: Lab, tmp_path: Path) -> None:
    live = promoted(
        lab, "skill.one", name="one", body="# Κείμενο\r\n", more={"references/λίστα.md": "α\n"}
    )
    bench = Bench(lab, tmp_path)
    bench.after(0)
    bench.after(14)
    # The person changes it by hand after the last look and before it is put away by them.
    (live / "references" / "λίστα.md").write_text("β, με το χέρι\n")
    (live / "notes.txt").write_text("δικές μου σημειώσεις")
    (live / "notes.txt").chmod(0o600)
    before = everything_in(live.parent)
    bench.curator.archive("skill.one", START + 15 * DAY)
    assert not live.exists()
    assert bench.curator.put_away() == {"skill.one": "archived"}
    with pytest.raises(MemoryFailure) as caught:
        bench.catalog().find("skill.one")
    assert caught.value.code == "ERR_SKILL_AWAY"
    assert steps(bench.after(16)) == []
    # Something that stands in its place is not overwritten.
    live.parent.mkdir()
    (live.parent / "mine.txt").write_text("mine")
    with pytest.raises(KernelError):
        bench.curator.restore("skill.one", START + 17 * DAY)
    assert (live.parent / "mine.txt").read_text() == "mine"
    (live.parent / "mine.txt").unlink()
    live.parent.rmdir()
    account = bench.curator.restore("skill.one", START + 17 * DAY)
    assert account["state"] == "active"
    assert everything_in(live.parent) == before
    assert bench.catalog().find("one").source == "installed"
    assert steps(bench.after(30)) == []
    with pytest.raises(MemoryFailure, match="not put away"):
        bench.curator.restore("skill.one", START)


def test_a_review_puts_a_skill_of_the_store_away_by_itself(lab: Lab, tmp_path: Path) -> None:
    live = promoted(lab, "skill.one", name="one")
    before = everything_in(live.parent)
    bench = Bench(lab, tmp_path)
    for day, expected in ((0, []), (14, ["stale"]), (30, ["archived"]), (31, [])):
        assert [step.now for step in bench.after(day).steps] == expected
    assert not live.exists()
    bench.curator.restore("skill.one", START + 32 * DAY)
    assert everything_in(live.parent) == before


def test_without_the_switch_of_the_owner_the_curator_only_proposes(
    lab: Lab, tmp_path: Path
) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path, is_on=False)
    bench.after(0)
    # To be named less in the prompt takes nothing away from anybody.
    assert steps(bench.after(14)) == [("skill.one", "active", "stale")]
    for day in (30, 60):
        review = bench.after(day)
        assert steps(review) == []
        assert [(it.kind, it.skills) for it in review.proposals] == [("archive", ["skill.one"])]
        assert "yours to decide" in review.proposals[0].reason
    assert bench.curator.archive("skill.one", START + 60 * DAY)["state"] == "archived"
    assert bench.after(61).proposals == []


def test_a_skill_with_a_script_needs_a_person(lab: Lab, tmp_path: Path) -> None:
    live = promoted(
        lab, "skill.one", name="one", more={"scripts/run.sh": "echo hi\n"}, ring="ring_2b"
    )
    bench = Bench(lab, tmp_path)
    bench.after(0)
    bench.after(14)
    review = bench.after(30)
    assert (steps(review), [it.skills for it in review.proposals]) == ([], [["skill.one"]])
    assert "files that run" in review.proposals[0].reason
    assert live.is_dir()


def test_only_a_person_pins_and_puts_away_and_a_wrong_name_changes_nothing(
    lab: Lab, tmp_path: Path
) -> None:
    made_skill(tmp_path, "one")
    bench = Bench(lab, tmp_path)
    alone = Curator(bench.sources, lab.system)
    for alone_act in (partial(alone.pin, pinned=True), alone.archive, alone.restore):
        with pytest.raises(MemoryFailure) as caught:
            alone_act("skill.one", now=START)
        assert caught.value.code == "ERR_APPROVAL_REQUIRED"
    for act in (bench.curator.archive, bench.curator.restore):
        with pytest.raises(MemoryFailure) as caught:
            act("skill.none", START)
        assert caught.value.code == "ERR_NOT_FOUND"
    assert bench.curator.archive("skill.one", START)["state"] == "archived"
    assert bench.catalog().skills == []


def test_the_store_is_believed_when_the_account_is_behind(lab: Lab, tmp_path: Path) -> None:
    """A crash between the store and the account, or somebody who used the store itself."""
    promoted(lab, "skill.one", name="one")
    bench = Bench(lab, tmp_path)
    bench.after(0)
    lab.system.call("store.archive_organ", {"artifact_id": "skill.one"})
    review = bench.after(1)
    assert steps(review) == [("skill.one", "active", "archived")]
    assert steps(bench.after(1)) == []
    lab.system.call("store.restore_organ", {"artifact_id": "skill.one"})
    assert bench.catalog().find("one").id == "skill.one"
    assert bench.after(40).accounts[0].state == "active"
    assert bench.state("skill.one") == "active"


def test_what_the_owner_turned_off_is_off_until_the_owner_turns_it_on(
    lab: Lab, tmp_path: Path
) -> None:
    promoted(lab, "skill.one", name="one")
    bench = Bench(lab, tmp_path)
    bench.after(0)
    lab.owner.call("store.disable_organ", {"artifact_id": "skill.one"})
    assert steps(bench.after(1)) == [("skill.one", "active", "disabled")]
    assert steps(bench.after(1)) == []
    assert bench.catalog().skills == []
    assert bench.curator.restore("skill.one", START + DAY)["state"] == "active"
    assert bench.catalog().find("one").id == "skill.one"
    # The same at the store itself.
    lab.owner.call("store.disable_organ", {"artifact_id": "skill.one"})
    bench.after(2)
    lab.owner.call("store.enable_organ", {"artifact_id": "skill.one"})
    assert bench.after(3).accounts[0].state == "active"


@pytest.mark.parametrize(("off", "was"), [("disable", "disabled"), ("archive", "archived")])
def test_the_account_says_that_a_skill_was_away_also_when_no_review_has_seen_it(
    lab: Lab, tmp_path: Path, off: str, was: str
) -> None:
    promoted(lab, "skill.one", name="one")
    bench = Bench(lab, tmp_path)
    bench.after(0)
    lab.owner.call(f"store.{off}_organ", {"artifact_id": "skill.one"})
    back = bench.curator.restore("skill.one", START + DAY)
    assert (back["state"], back["state_before"]) == ("active", was)
    # A later look at it does not change that.
    assert bench.after(2).accounts[0].state == "active"
    assert bench.curator.accounts()["skill.one"]["state_before"] == was


def test_a_skill_that_is_pinned_while_it_is_away_comes_back_too(lab: Lab, tmp_path: Path) -> None:
    """The kernel takes no word that a pinned part is away, so nobody says it."""
    promoted(lab, "skill.one", name="one")
    bench = Bench(lab, tmp_path)
    bench.after(0)
    lab.owner.call("store.archive_organ", {"artifact_id": "skill.one"})
    lab.owner.call("ledger.pin_organ", {"organ_id": "skill.one", "pinned": True})
    back = bench.curator.restore("skill.one", START + DAY)
    assert (back["state"], back["pinned"]) == ("active", True)
    assert bench.curator.put_away() == {}


# Nearly the same


def test_skills_that_say_nearly_the_same_are_proposed_and_not_touched(
    lab: Lab, tmp_path: Path
) -> None:
    text = "Διάβασε το αρχείο, βρες τις αλλαγές και γράψε μια σύντομη περίληψη για τον χρήστη. " * 3
    made_skill(tmp_path, "one", "Summarizes changes.", text)
    made_skill(tmp_path, "two", "Summarizes changes.", text.upper() + "Τέλος.")
    made_skill(tmp_path, "three", "Writes invoices.", "Read the numbers and write an invoice.")
    bench = Bench(lab, tmp_path)
    bench.used("skill.one")
    before = everything_in(tmp_path)
    review = bench.after(0)
    assert [(it.kind, it.skills) for it in review.proposals] == [
        ("merge", ["skill.one", "skill.two"])
    ]
    assert "used 1 and 0 times" in review.proposals[0].reason
    assert everything_in(tmp_path) == before
    assert {account.state for account in review.accounts} == {"active"}
    # One of the two stays as it is, so nobody proposes to make one of them.
    bench.curator.pin("skill.two", True, START)
    assert bench.after(1).proposals == []
