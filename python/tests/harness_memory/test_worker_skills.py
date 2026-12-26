"""The skills as the memory program offers them to the runtime and to the person."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_memory.curator import desk
from harness_memory.vault.index import Json
from tests.harness_memory.memory_support import PROJECT, Lab, Program
from tests.harness_memory.skill_support import made_skill, model_with_a_tokenizer, promoted


def test_a_request_finds_its_skill_and_gets_its_text(program: Program) -> None:
    everything = program.ok("skills")
    assert everything["problems"] == []
    listing = everything["listing"]
    assert listing["tokens"] <= 1500
    assert len(listing["shown"]) == len(everything["skills"]) == 8
    # The list has no text of a skill. It comes only when one is used.
    choice = program.ok("choose_skill", request="Δύο τεστ αποτυγχάνουν, φτιάξ' τα")
    assert choice["skill"] == "skill.fix-failing-test"
    opened = program.ok("open_skill", skill=choice["skill"])
    assert "## Check" in opened["text"]
    assert opened["text"] not in listing["text"]
    assert opened["files"] == ["examples.toml"]
    assert opened["tokens"] > 100
    assert program.ok("choose_skill", request="καλημέρα")["skill"] == ""


def test_the_tokens_are_those_of_the_model_that_reads(
    lab: Lab, program: Program, tmp_path: Path
) -> None:
    guessed = program.ok("skills")["listing"]
    assert guessed["counted_with"] == "estimate-without-tokenizer"
    model = model_with_a_tokenizer(tmp_path)
    lab.system.call("tokenizer.discover_local", {"root": str(tmp_path), "model_id": model})
    listing = program.ok("skills", model_id=model)["listing"]
    assert listing["counted_with"] != guessed["counted_with"]
    assert (listing["text"], listing["shown"]) == (guessed["text"], guessed["shown"])
    assert len(listing["text"].split()) <= listing["tokens"] < guessed["tokens"]
    opened = program.ok("open_skill", skill="slow-command", model_id=model)
    assert len(opened["text"].split()) <= opened["tokens"]
    assert opened["tokens"] < program.ok("open_skill", skill="slow-command")["tokens"]
    assert program.code("skills", model_id="line\nbreak") == "ERR_SCHEMA_RANGE"


def test_a_project_brings_its_own_skills_and_only_for_itself(
    program: Program, tmp_path: Path
) -> None:
    folder = made_skill(tmp_path / ".claude" / "skills", "release-notes", body="Κείμενο.")
    (folder / "references").mkdir()
    (folder / "references" / "λίστα.md").write_text("α")
    made_skill(tmp_path / ".agents" / "skills", "danger", header="disable-model-invocation: true\n")
    root = str(tmp_path)
    opened = program.ok("open_skill", skill="release-notes", project_root=root)
    assert (opened["source"], opened["text"]) == ("project", "Κείμενο.")
    assert opened["files"] == ["references/λίστα.md"]
    assert program.code("open_skill", skill="danger", project_root=root) == "ERR_DENIED"
    assert program.ok("open_skill", skill="danger", project_root=root, asked_by_person=True)
    assert program.code("open_skill", skill="release-notes") == "ERR_NOT_FOUND"
    assert program.code("skills", project_root="somewhere") == "ERR_SCHEMA_PATTERN"
    assert len(program.ok("skills", project_root=str(tmp_path / "none"))["skills"]) == 8


def test_only_a_person_decides_about_a_skill(lab: Lab, program: Program) -> None:
    name = "skill.slow-command"
    assert program.code("pin_skill", skill=name, pinned=True) == "ERR_APPROVAL_REQUIRED"
    assert program.code("archive_skill", skill=name) == "ERR_APPROVAL_REQUIRED"
    assert program.code("restore_skill", skill=name) == "ERR_APPROVAL_REQUIRED"
    accounts = lab.system.call("ledger.organ_accounts", {"limit": 200, "cursor": None})
    assert accounts["items"] == []


def test_a_person_pins_puts_away_and_brings_back(person: Program) -> None:
    name = "skill.slow-command"
    fresh = person.ok("skills")
    assert len(fresh["skills"]) == 8 and fresh["away"] == []
    assert {(one["state"], one["is_pinned"]) for one in fresh["skills"]} == {("new", False)}
    assert person.ok("archive_skill", skill=name)["state"] == "archived"
    assert person.ok("skills")["away"] == [name]
    # The next request knows it already.
    assert person.code("open_skill", skill=name) == "ERR_SKILL_AWAY"
    assert len(person.ok("skills")["skills"]) == 7
    assert person.ok("restore_skill", skill=name)["state"] == "active"
    assert person.ok("pin_skill", skill=name, pinned=True)["pinned"] is True
    now = person.ok("skills")
    assert now["listing"]["shown"][0] == "slow-command" and now["away"] == []
    ours = next(one for one in now["skills"] if one["skill"] == name)
    assert (ours["state"], ours["is_pinned"]) == ("active", True)
    assert person.code("archive_skill", skill=name) == "ERR_SKILL_PINNED"


def test_a_schedule_starts_the_review_and_the_tidying(program: Program) -> None:
    review = program.ok("review_skills")
    assert len(review["accounts"]) == 8
    assert review["steps"] == review["problems"] == []
    done = program.ok("consolidate", project=PROJECT)
    assert (done["proposed"], done["contradictions"], done["problems"]) == ([], [], [])


def test_the_skills_of_a_turn_are_read_once(
    lab: Lab, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    made_skill(tmp_path, "one", header="metadata: {triggers-en: do one}\n")
    ours = desk.Desk(lab.home, tmp_path, lab.vault, lab.system, lab.owner)
    assert ours.choose_skill("do one")["skill"] == "skill.one"
    made_skill(tmp_path, "two", header="metadata: {triggers-en: do two}\n")
    assert ours.choose_skill("do two")["skill"] == ""
    assert len(ours.skills()["skills"]) == 2
    assert ours.choose_skill("do two")["skill"] == "skill.two"
    made_skill(tmp_path, "three", header="metadata: {triggers-en: do three}\n")
    monkeypatch.setattr(desk, "FRESH_SECONDS", 0.0)
    assert ours.choose_skill("do three")["skill"] == "skill.three"


def test_a_session_has_the_version_that_it_is_given(lab: Lab) -> None:
    """Which one that is says the kernel (`promotion.versions`)."""
    name = "skill.tides"

    def written(body: str) -> str:
        promoted(lab, name, body=body, header='metadata: {triggers-el: "παλίρροια"}\n')
        found = lab.system.call("store.list_artifacts", {"limit": 200, "cursor": None})
        digest: str = found["items"][0]["current_sha256"]
        return digest

    old, new = written("Παλιά."), written("Νέα.")
    program = Program(lab.home)
    ask = "διάβασε την παλίρροια"
    assert program.ok("choose_skill", request=ask)["skill"] == name
    assert "Νέα." in program.ok("open_skill", skill=name)["text"]
    for version, text in ((old, "Παλιά."), (new, "Νέα.")):
        opened = program.ok("open_skill", skill=name, versions={name: version})
        assert text in opened["text"]
        assert opened["folder"].endswith(f"versions/{version}")
    # An empty text says that this session goes on without the skill, and the next one has it again.
    assert program.ok("choose_skill", request=ask, versions={name: ""})["skill"] == ""
    assert program.code("open_skill", skill=name, versions={name: ""}) == "ERR_NOT_FOUND"
    assert program.ok("choose_skill", request=ask)["skill"] == name
    assert program.end() == (0, "")


def test_a_trial_reads_its_skill_from_its_own_folder(program: Program, tmp_path: Path) -> None:
    """What is tried is in no store yet, and the skill in use has to stay as it is beside it."""
    name = "skill.slow-command"
    parts = tmp_path / "δοκιμή.parts"
    made_skill(parts, name, body="Μέτρα με `hyperfine`.", header="metadata: {triggers-el: αργεί}\n")
    ask = {"request": "Το build αργεί πολύ.", "versions": {name: "a" * 64}, "parts": str(parts)}
    assert program.ok("choose_skill", **ask)["skill"] == name
    of_it = {"skill": name, "versions": {name: "a" * 64}}
    opened = program.ok("open_skill", **of_it, parts=str(parts))
    assert (opened["text"], opened["folder"]) == ("Μέτρα με `hyperfine`.", str(parts / name))
    # No store has that version, and the next session reads the skill as it was.
    assert "hyperfine" not in program.ok("open_skill", skill=name)["text"]
    assert program.code("open_skill", **of_it, parts="δοκιμή.parts") == "ERR_SCHEMA_PATTERN"
    assert "hyperfine" not in program.ok("open_skill", **of_it)["text"]


@pytest.mark.parametrize(
    "versions",
    [{"skill.a/../../b": "a" * 64}, {"skill.a": "../live"}, {"rule.a": ""}, {"skill.a": 3}],
)
def test_a_version_is_no_way_to_another_folder(program: Program, versions: Json) -> None:
    assert program.code("choose_skill", request="x", versions=versions) == "ERR_SCHEMA_PATTERN"
