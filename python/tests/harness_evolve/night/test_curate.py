"""What the curator does in a night (§9.1, §9.3): the look at the skills and the tidying of the
notes, with the real kernel, store and vault. Only the clock of the engine is moved by the test."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.clock import SimClock
from harness_evolve.night.curate import FOLDER, limit_nearly_used, look_at_skills, tidy_notes
from harness_memory.curator import Curator, Sources
from harness_memory.curator.desk import DEFAULTS
from tests.harness_evolve.observe.evolve_support import Task, Work, used
from tests.harness_memory.memory_support import PATIENCE_S, Lab, a_lab
from tests.harness_memory.skill_support import promoted
from tests.harness_memory.test_curator import job

DAY = timedelta(days=1)
PYTHON_FOLDER = Path(__file__).resolve().parents[3]
DEPLOY = "Το deploy γίνεται με το script release.sh από το main.\nΠρώτα περνούν όλα τα τεστ."
Json = dict[str, Any]


@pytest.fixture
def lab() -> Iterator[Lab]:
    for made in a_lab(sealed=True):
        made.automatic()
        yield made


class Nights:
    """The nights of a home, each one some days after the first."""

    def __init__(self, lab: Lab, *, counts: bool = True) -> None:
        self.lab = lab
        self.work = Work(lab)
        self.start = datetime.now(UTC)
        if counts:
            self.work.switch("skills.fitting")
            self.work.switch("evolve.observe")

    def review(self, day: float) -> Json:
        when = self.start + day * DAY
        name = f"{when:%Y-%m-%d}"
        return look_at_skills(self.lab.system, self.lab.home, SimClock(when), name)

    def tidy(self, day: float) -> Json:
        when = self.start + day * DAY
        return tidy_notes(self.lab.system, self.lab.home, SimClock(when), f"{when:%Y-%m-%d}")

    def curator(self) -> Curator:
        system = self.lab.system
        return Curator(Sources(self.lab.home, DEFAULTS, system), system, self.lab.owner)


def moved(told: Json) -> dict[str, str]:
    return {step["skill"].removeprefix("skill."): step["now"] for step in told["skills"]["steps"]}


def everything_in(folder: Path) -> dict[str, tuple[bytes, int]]:
    files = sorted(path for path in folder.rglob("*") if path.is_file())
    return {
        str(path.relative_to(folder)): (path.read_bytes(), path.stat().st_mode & 0o7777)
        for path in files
    }


# The skills


def test_where_nobody_counts_nothing_is_put_away_and_nobody_is_told_anything(lab: Lab) -> None:
    live = promoted(lab, "skill.poems", name="poems")
    nights = Nights(lab, counts=False)
    for day in (0, 14, 31, 47, 400):
        told = nights.review(day)
        assert (moved(told), told["said"]) == ({}, {"en": "", "el": ""})
        assert told["skills"]["uncounted"]["switch"] == "evolve.observe"
        assert not [one for one in told["skills"]["proposals"] if one["kind"] == "archive"]
    assert live.is_dir()


def test_an_unused_skill_is_marked_put_away_and_comes_back_byte_for_byte(lab: Lab) -> None:
    live = promoted(
        lab, "skill.poems", name="poems", body="# Ποιήματα\r\n", more={"references/λ.md": "α\n"}
    )
    for name in ("locked", "needed"):
        promoted(lab, f"skill.{name}", name=name, body=f"# {name}\n")
    before = everything_in(live.parent)
    nights = Nights(lab)
    nights.review(0)
    nights.curator().pin("skill.locked", True, nights.start)
    # It runs once a year, so its last run says nothing.
    job(lab, {"goal": "κάθε χρόνο", "skills": ["needed"]})

    assert moved(nights.review(29)) == {}
    marked = nights.review(31)
    assert moved(marked)["poems"] == "stale"
    assert not {"locked", "needed"} & moved(marked).keys()
    assert live.is_dir()
    assert "Not used for 14 days: " in marked["said"]["en"]
    assert "Χωρίς χρήση για 14 μέρες: " in marked["said"]["el"]

    away = nights.review(47)
    assert moved(away)["poems"] == "archived"
    assert not {"locked", "needed"} & moved(away).keys()
    assert not live.exists()
    assert "Put away, because nobody used it for 30 days: " in away["said"]["en"]
    assert "skills restore NAME" in away["said"]["en"]
    # The next morning says nothing of it any more.
    assert nights.review(48)["said"] == {"en": "", "el": ""}

    nights.curator().restore("skill.poems", nights.start + 49 * DAY)
    assert everything_in(live.parent) == before
    assert "poems" not in moved(nights.review(50))


def test_what_is_left_to_the_person_is_said_once(lab: Lab) -> None:
    lab.automatic(False)
    promoted(lab, "skill.poems", name="poems")
    nights = Nights(lab)
    for day in (0, 31):
        nights.review(day)
    asked = nights.review(47)
    assert moved(asked) == {}
    assert "yours to decide: " in asked["said"]["en"]
    assert "poems" in asked["said"]["en"] + str(asked["skills"]["proposals"])
    # It is still proposed, and nobody hears it each morning.
    again = nights.review(48)
    archive = [one for one in again["skills"]["proposals"] if one["kind"] == "archive"]
    assert archive and not any(one["is_new"] for one in archive)
    assert again["said"] == {"en": "", "el": ""}


def test_what_somebody_else_has_put_away_is_not_told_as_the_work_of_the_night(lab: Lab) -> None:
    promoted(lab, "skill.poems", name="poems")
    nights = Nights(lab, counts=False)
    nights.review(0)
    lab.system.call("store.archive_organ", {"artifact_id": "skill.poems"})
    told = nights.review(1)
    assert moved(told) == {"poems": "archived"}
    assert told["said"] == {"en": "", "el": ""}


def test_a_look_that_is_repeated_in_the_same_night_forgets_nothing(lab: Lab) -> None:
    nights = Nights(lab)
    nights.review(0)
    first = nights.review(31)
    assert first["said"]["en"] != ""
    second = nights.review(31)
    assert (moved(second), second["said"]) == (moved(first), first["said"])
    # Eight skills come with the harness, and one sentence does not name them all.
    assert " and 3 more. " in first["said"]["en"]
    assert " και 3 ακόμα. " in first["said"]["el"]


def test_a_task_that_has_just_ended_is_counted_first(lab: Lab) -> None:
    promoted(lab, "skill.poems", name="poems")
    nights = Nights(lab)
    nights.work.run("ένα ποίημα", Task(used=used({"skill.poems": 5})))
    # Nobody has to have looked before: what stands in the way is only that the counting is new.
    told = nights.review(0)
    assert told["skills"]["uncounted"]["code"] == "lately"
    assert nights.curator().accounts()["skill.poems"]["last_used_utc"] is not None


def test_while_the_owner_has_switched_changes_off_nothing_is_marked(lab: Lab) -> None:
    nights = Nights(lab)
    nights.review(0)
    wish: Json = {"evolution_enabled": False, "growth_enabled": False}
    lab.owner.call("guards.set_killswitch", wish)
    told = nights.review(60)
    assert told["skills"]["skipped"] == "the owner has switched changes off"
    assert told["said"] == {"en": "", "el": ""}
    states = {account["state"] for account in nights.curator().accounts().values()}
    assert states == {"active"}


# The notes


def confirmed(lab: Lab, name: str, body: str, valid_from: str) -> None:
    lab.file(f"20_semantic/{name}.md", body=body, title="Deploy", valid_from=valid_from)
    lab.vault.refresh()
    lab.yes(f"note-{name}")


def test_notes_that_say_the_same_wait_as_one_and_the_morning_says_so_once(lab: Lab) -> None:
    confirmed(lab, "one", DEPLOY, "2026-11-01")
    confirmed(lab, "two", DEPLOY.upper(), "2026-11-20")
    before = everything_in(lab.home / "memory")
    nights = Nights(lab, counts=False)
    told = nights.tidy(0)
    assert (told["notes"]["skipped"], told["notes"]["projects"]) == ("", 1)
    [note] = told["notes"]["proposed"]
    assert lab.vault.inspect(note).note["probation"] is True
    assert "made of what stood there twice: 1." in told["said"]["en"]
    assert "Deploy" not in json.dumps(told, ensure_ascii=False)
    # Nothing of the person was changed.
    now = everything_in(lab.home / "memory")
    assert {path: now[path] for path in before} == before
    # A second look in this night still knows it, and the next night has nothing new.
    assert nights.tidy(0)["notes"]["proposed"] == [note]
    assert nights.tidy(1)["said"] == {"en": "", "el": ""}


def test_a_project_that_exists_only_since_the_person_wrote_its_first_note_is_looked_at(
    lab: Lab,
) -> None:
    lab.file("20_semantic/one.md", body=DEPLOY, title="Deploy")
    told = Nights(lab, counts=False).tidy(0)
    assert (told["notes"]["projects"], told["notes"]["looked_at"]) == (1, 1)


def test_a_note_that_the_person_has_deleted_is_no_second_one_any_more(lab: Lab) -> None:
    confirmed(lab, "one", DEPLOY, "2026-11-01")
    confirmed(lab, "two", DEPLOY.upper(), "2026-11-20")
    (lab.home / "memory" / "20_semantic" / "two.md").unlink()
    told = Nights(lab, counts=False).tidy(0)
    assert (told["notes"]["proposed"], told["notes"]["problems"]) == ([], [])


def test_notes_that_contradict_each_other_are_told_once(lab: Lab) -> None:
    confirmed(lab, "one", "The port of the project is 4470.", "2026-11-01")
    confirmed(lab, "two", "The port of the project is 4471.", "2026-11-20")
    nights = Nights(lab, counts=False)
    told = nights.tidy(0)
    assert told["notes"]["contradictions"] == [["note-one", "note-two"]]
    assert f"contradict each other: 1. Their names stand in {FOLDER}/" in told["said"]["en"]
    again = nights.tidy(1)
    assert again["notes"]["contradictions"] == [["note-one", "note-two"]]
    assert again["said"] == {"en": "", "el": ""}
    # What the night has found out about the skills stays beside it.
    nights.review(1)
    assert _kept(lab, nights, 1)["notes"]["contradictions"] == [["note-one", "note-two"]]


def test_the_tidying_leaves_the_night_to_others_when_a_limit_is_nearly_used_up(lab: Lab) -> None:
    confirmed(lab, "one", DEPLOY, "2026-11-01")
    confirmed(lab, "two", DEPLOY.upper(), "2026-11-20")
    nights = Nights(lab, counts=False)
    run_id = nights.work.begin("μια δουλειά")
    limits = lab.home / "config" / "limits.json"
    limits.parent.mkdir(exist_ok=True)

    def allowed(day: Json) -> None:
        limits.write_text(json.dumps({"day": day}))
        limits.chmod(0o600)

    allowed({"max_tokens": 1_000, "max_cost_usd": 0})
    # Where no money is allowed at all, none can be nearly used up.
    assert limit_nearly_used(lab.system) == ""
    ask: Json = {"run_id": run_id, "lease_epoch": 0, "attempt": 1, "provider_id": "local"}
    lab.system.call("guards.reserve", ask | {"tokens_high": 849, "cost_usd_high": 0.0})
    assert limit_nearly_used(lab.system) == ""
    lab.system.call("guards.reserve", ask | {"attempt": 2, "tokens_high": 1, "cost_usd_high": 0.0})
    told = nights.tidy(0)
    assert told["notes"]["skipped"] == "/day/max_tokens is nearly used up"
    assert told["said"] == {"en": "", "el": ""}
    # The computer is free again, and there is a lot left.
    lab.owner.call("run.cancel", {"run_id": run_id, "reason": "user_cancelled"})
    allowed({"max_tokens": 10_000})
    assert len(nights.tidy(0)["notes"]["proposed"]) == 1


def test_the_tidying_gives_way_to_whoever_needs_the_computer(lab: Lab) -> None:
    confirmed(lab, "one", DEPLOY, "2026-11-01")
    confirmed(lab, "two", DEPLOY.upper(), "2026-11-20")
    lab.is_busy(True)
    told = Nights(lab, counts=False).tidy(0)
    assert "load" in told["notes"]["skipped"]
    assert told["notes"]["proposed"] == []


# As the program of the night starts them


def _kept(lab: Lab, nights: Nights, day: float) -> Json:
    name = f"{nights.start + day * DAY:%Y-%m-%d}"
    found: Json = json.loads((lab.home / FOLDER / f"{name}.json").read_text())
    return found


def _run(home: Path, *words: str) -> tuple[int, Json | None, str]:
    done = subprocess.run(
        [sys.executable, "-m", "harness_evolve", *words, "--app-home", str(home)],
        cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
    )  # fmt: skip
    return done.returncode, json.loads(done.stdout or "null"), done.stderr


@pytest.mark.parametrize("part", ["skills", "notes"])
def test_each_part_is_a_command_that_writes_down_what_it_did(lab: Lab, part: str) -> None:
    code, told, errors = _run(lab.home, part, "--night", "2026-12-28")
    assert (code, errors) == (0, "")
    assert told is not None
    assert told[part]["skipped"] == ""
    place = lab.home / FOLDER / "2026-12-28.json"
    assert json.loads(place.read_text()) == told
    # A name of a night is a day, and never a way out of the folder.
    code, told, errors = _run(lab.home, part, "--night", "../../config/models")
    assert (code, told) == (1, None)
    assert "ERR_NIGHT" in errors


def test_a_record_that_nobody_can_read_only_says_something_twice(lab: Lab) -> None:
    confirmed(lab, "one", "The port of the project is 4470.", "2026-11-01")
    confirmed(lab, "two", "The port of the project is 4471.", "2026-11-20")
    nights = Nights(lab, counts=False)
    first = nights.tidy(0)
    place = lab.home / FOLDER / f"{nights.start:%Y-%m-%d}.json"
    place.write_text("{ half")
    assert nights.tidy(1)["said"]["en"].startswith(first["said"]["en"].split(" Their")[0])
