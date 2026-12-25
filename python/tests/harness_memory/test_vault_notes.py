"""Remember, confirm, correct, forget, inspect and rebuild (plan §9.1, H7). With the real kernel."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest
from harness_memory.errors import MemoryFailure
from harness_memory.vault import header
from harness_memory.vault.forget import Forgetter
from harness_memory.vault.index import Index, Json
from harness_memory.vault.vault import Vault
from harness_protocol.client import KernelClient, KernelError
from tests.harness_memory.memory_support import PROJECT, Lab, Program, another_reader, claim


def _header(lab: Lab, note: Json) -> header.Header:
    text = (lab.home / "memory" / note["rel_path"]).read_text(encoding="utf-8")
    return header.read(header.split(text)[0])


# Remember


def test_a_fact_is_a_file_and_waits_and_the_person_confirms_what_was_read(lab: Lab) -> None:
    done = lab.vault.remember(
        claim(about="θύρα του API", tags=("δίκτυο",), revision="4e21a64", confidence=0.9)
    )
    assert done.is_new and "waits for you" in done.waits
    note = done.note
    assert note["rel_path"].startswith("20_semantic/θύρα-του-api-") and note["probation"]
    members = _header(lab, note)
    assert members["project"] == PROJECT and members["origin"] == "user"
    assert members["revision"] == "4e21a64" and members["confidence"] == "0.9"
    assert lab.found("θύρα") == [] and len(lab.found("θύρα", for_ai=False)) == 1

    (waiting,) = lab.vault.waiting(PROJECT)
    assert waiting.body == "Η θύρα του API είναι 4470.\n" and waiting.unknown_members == []
    lab.vault.confirm(waiting.note["note_id"], waiting.note["content_sha256"])
    assert len(lab.found("ΘΥΡΑ")) == 1
    assert lab.vault.waiting(PROJECT) == []


def test_a_note_of_the_day_counts_at_once_and_a_working_note_ends_after_a_week(lab: Lab) -> None:
    day = lab.vault.remember(claim(layer="episodic", valid_from="2026-12-01T10:00:00Z"))
    assert day.waits == "" and not day.note["probation"] and "valid_to" not in day.note
    work = lab.vault.remember(claim(layer="working", valid_from="2026-12-01T10:00:00Z"))
    assert work.note["valid_to"] == "2026-12-08T10:00:00.000Z"
    assert work.note["expired_reason"] == "a working note ends after a week"
    kept = lab.vault.remember(claim("άλλο", layer="working", pinned=True))
    assert "valid_to" not in kept.note
    until = lab.vault.remember(claim("ως τότε", layer="working", valid_to="2026-12-31"))
    assert until.note["valid_to"] == "2027-01-01T00:00:00.000Z", "the day itself still counts"


def test_the_same_claim_is_kept_once(lab: Lab) -> None:
    first = lab.vault.remember(claim())
    again = lab.again().remember(claim(body="  Η θύρα του API είναι 4470.\n"))
    assert (first.is_new, again.is_new) == (True, False)
    assert again.note["note_id"] == first.note["note_id"]
    assert len(list((lab.home / "memory/20_semantic").iterdir())) == 1
    # Another project, another layer or another text is another claim.
    for other in (claim(project="proj-beta"), claim(layer="episodic"), claim("Είναι 4471.")):
        assert lab.vault.remember(other).is_new


def test_a_file_that_a_person_changed_is_not_taken_for_the_old_claim(lab: Lab) -> None:
    first = lab.vault.remember(claim()).note
    path = lab.home / "memory" / first["rel_path"]
    path.write_text(path.read_text().replace("4470", "4400"))
    again = lab.vault.remember(claim())
    assert again.is_new and again.note["note_id"] != first["note_id"]
    assert "4400" in path.read_text()


def test_two_conversations_that_say_the_same_confirm_it(lab: Lab) -> None:
    one, two = lab.session(), lab.session("studio")
    assert "second session" in lab.vault.remember(claim(), session=one).waits
    assert "second session" in lab.vault.remember(claim(), session=one).waits
    assert lab.found("θύρα") == []
    done = lab.vault.remember(claim(), session=two)
    assert done.waits == "" and not done.is_new
    assert _header(lab, done.note)["sessions"] == [one, two]
    assert len(lab.found("θύρα")) == 1


def test_a_model_that_repeats_what_a_person_said_confirms_nothing(lab: Lab) -> None:
    one, two, three = lab.session(), lab.session(), lab.session()
    lab.vault.remember(claim(), session=one)
    # A person spoke in this conversation too, and the claim is the one of the model.
    done = lab.vault.remember(claim(origin="curator_job"), session=two)
    assert not done.is_new and done.waits.startswith("it waits for you")
    assert _header(lab, done.note)["sessions"] == [one]
    assert lab.found("θύρα") == []
    # Its words are no hindrance either: the person says it again.
    assert lab.vault.remember(claim(), session=three).waits == ""


def test_a_kernel_that_is_lost_at_the_decision_is_an_error(lab: Lab) -> None:
    lab.vault.remember(claim(), session=lab.session())
    broken = Vault(lab.home, Index(_Broken(lab.system, "memory.approve_probation", after=False)))
    two = lab.session()
    with pytest.raises(KernelError):
        broken.remember(claim(), session=two)
    # Both conversations are in the file, so the next time that somebody says it decides.
    assert lab.vault.remember(claim(), session=two).waits == ""


def test_conversations_that_contradict_each_other_confirm_nothing(lab: Lab) -> None:
    one, two = lab.session(), lab.session()
    lab.vault.remember(claim(about="θύρα"), session=one)
    lab.vault.remember(claim("Η θύρα είναι 4400.", about="Θυρα"), session=two)
    done = lab.vault.remember(claim(about="θύρα"), session=two)
    assert done.waits.startswith("it waits for you"), done
    assert lab.found("θύρα") == []


@pytest.mark.parametrize("surface", ["cron", "eval"])
def test_the_harness_does_not_confirm_itself(lab: Lab, surface: str) -> None:
    lab.vault.remember(claim(), session=lab.session())
    done = lab.vault.remember(claim(), session=lab.session(surface))
    assert done.waits.startswith("it waits for you")
    own = claim("από το πρόγραμμα", origin="cron_run")
    lab.vault.remember(own, session=lab.session())
    assert lab.vault.remember(own, session=lab.session()).waits.startswith("it waits for you")
    empty = claim("κανείς δεν είπε τίποτα")
    lab.vault.remember(empty, session=lab.session())
    done = lab.vault.remember(empty, session=lab.session(says=""))
    assert "nobody said anything" in done.waits
    invented = claim("άλλο ένα")
    lab.vault.remember(invented, session="sess-unknown-1")
    assert lab.vault.remember(invented, session="sess-unknown-2").waits != ""
    assert lab.found("θύρα") == []


def test_what_the_kernel_does_not_take_leaves_no_file(lab: Lab) -> None:
    folder = lab.home / "memory/20_semantic"
    for wrong, code in [
        (claim(origin="somebody"), "ERR_"),
        (claim(evidence=("κάτι",)), "ERR_"),
        (claim(title="τ" * 201), "ERR_SCHEMA_LENGTH"),
        (claim(project="δικό μου έργο"), "ERR_"),
        (claim("κάτι #noai"), "ERR_NOTE_HIDDEN"),
        (claim("x" * 300_000), "ERR_NOTE_FILE"),
        (claim(valid_from="χθες"), "ERR_NOTE_MEMBER"),
    ]:
        with pytest.raises(MemoryFailure) as failure:
            lab.vault.remember(wrong)
        assert failure.value.code.startswith(code), failure.value
        assert list(folder.iterdir()) == [], code
    assert lab.vault.problems() == []


# stands in: a connection that breaks at one call, before or after the kernel has done what it was
# asked. No test can hit that moment from outside. The other calls go to the real kernel.
class _Broken:
    def __init__(self, client: KernelClient, at: str, *, after: bool) -> None:
        self.client, self.at, self.after = client, at, after

    def call(self, method: str, params: Json | None = None, *, deadline_ms: int = 30_000) -> object:
        is_sync = method == "memory.index_sync" and self.at in (params or {})
        is_here = is_sync or method == self.at
        if is_here and not self.after:
            raise KernelError("ERR_KERNEL_UNAVAILABLE", "gone", outcome="unknown_outcome")
        answer = self.client.call(method, params, deadline_ms=deadline_ms)
        if is_here:
            raise KernelError("ERR_KERNEL_UNAVAILABLE", "gone", outcome="unknown_outcome")
        return answer


@pytest.mark.parametrize("after", [False, True])
def test_a_lost_kernel_is_an_error_and_never_a_success(lab: Lab, after: bool) -> None:
    broken = Vault(lab.home, Index(_Broken(lab.system, "notes", after=after)))
    with pytest.raises(KernelError):
        broken.remember(claim(layer="episodic"))
    assert list((lab.home / "memory/10_episodic").iterdir()) == []
    # Also when the kernel had taken it: the next look removes it, because it has no file.
    assert lab.found("θύρα") == []
    assert lab.vault.remember(claim(layer="episodic")).is_new
    assert len(lab.found("θύρα")) == 1


# Correct


@pytest.mark.parametrize("about", ["", "θύρα"])
def test_two_sessions_do_not_correct_what_the_person_confirmed(lab: Lab, about: str) -> None:
    old = lab.vault.remember(claim("Η θύρα είναι 4400.", about=about)).note["note_id"]
    lab.yes(old)
    program = Vault(lab.home, Index(lab.system))
    correction = claim("Η θύρα είναι 4470.")
    assert program.correct(old, correction, session=lab.session()).waits
    done = program.correct(old, correction, session=lab.session())
    assert "a person decides" in done.waits
    assert lab.found("θύρα") == [old.removeprefix("note-")]


def test_a_correction_ends_the_old_claim_and_what_was_made_from_it(lab: Lab) -> None:
    old = lab.vault.remember(claim("Η θύρα είναι 4400.", about="θύρα")).note
    lab.yes(old["note_id"])
    made = claim(
        "Άνοιξε τη θύρα 4400.", layer="procedural", title="Τείχος", derived_from=(old["note_id"],)
    )
    rule = lab.vault.remember(made).note
    lab.yes(rule["note_id"])
    assert len(lab.found("θύρα")) == 2

    named = lab.vault.name_of(claim("Η θύρα είναι 4470."), old["note_id"])
    done = lab.vault.correct(old["note_id"], claim("Η θύρα είναι 4470."))
    assert done.note["note_id"] == named != lab.vault.name_of(claim("Η θύρα είναι 4470."))
    assert done.waits, "a proposal ends nothing"
    assert len(lab.found("θύρα")) == 2
    assert _header(lab, done.note)["about"] == "θύρα"
    lab.yes(done.note["note_id"])
    assert lab.found("θύρα") == [done.note["note_id"].removeprefix("note-")]
    seen = lab.vault.inspect(old["note_id"])
    assert seen.note["replaced_by"] == done.note["note_id"]
    assert seen.made_from_it == [rule["note_id"]]
    with pytest.raises(MemoryFailure, match="stays in the project"):
        lab.vault.correct(old["note_id"], claim(project="proj-beta"))
    with pytest.raises(MemoryFailure) as failure:
        lab.vault.correct("note-unknown", claim())
    assert failure.value.code == "ERR_NOT_FOUND"


def test_a_rejected_claim_stays_away_and_is_still_there_to_look_at(lab: Lab) -> None:
    note = lab.vault.remember(claim()).note
    lab.vault.reject(note["note_id"], note["content_sha256"], "λάθος αριθμός")
    one, two = lab.session(), lab.session()
    lab.vault.remember(claim(), session=one)
    assert lab.vault.remember(claim(), session=two).note["expired_reason"] == "λάθος αριθμός"
    assert lab.found("θύρα") == []
    assert lab.vault.inspect(note["note_id"]).body == "Η θύρα του API είναι 4470.\n"


def test_without_a_person_nothing_is_decided(lab: Lab) -> None:
    alone = Vault(lab.home, Index(lab.system))
    note = alone.remember(claim()).note
    with pytest.raises(MemoryFailure) as failure:
        alone.confirm(note["note_id"], note["content_sha256"])
    assert failure.value.code == "ERR_APPROVAL_REQUIRED"
    with pytest.raises(MemoryFailure) as failure:
        alone.reject(note["note_id"], note["content_sha256"], "όχι")
    assert failure.value.code == "ERR_APPROVAL_REQUIRED"


# Look and rebuild


def test_a_person_sees_a_misspelled_member(lab: Lab) -> None:
    lab.file("10_episodic/x.md", "a1: false\nproyect: ω\n")
    assert lab.vault.inspect("note-x").unknown_members == ["a1", "proyect"]


def test_a_file_without_a_header_gets_one_and_keeps_its_text(lab: Lab) -> None:
    path = lab.home / "memory/10_episodic/σκέψη.md"
    path.write_text("# Μια σκέψη\n\nγια τον *κήπο*\n", encoding="utf-8")
    assert [problem.code for problem in lab.vault.problems()] == ["ERR_NOTE_HEADER"]
    note = lab.vault.adopt("10_episodic/σκέψη.md", PROJECT)
    assert note["title"] == "Μια σκέψη"
    assert path.read_text(encoding="utf-8").endswith("---\n# Μια σκέψη\n\nγια τον *κήπο*\n")
    assert len(lab.found("κηπο")) == 1
    half = lab.home / "memory/10_episodic/half.md"
    half.write_text("---\ntitle: Μισή  # σχόλιο\n---\nκήπος\n", encoding="utf-8")
    assert lab.vault.adopt("10_episodic/half.md", PROJECT)["title"] == "Μισή"
    assert "title: Μισή  # σχόλιο\n" in half.read_text(encoding="utf-8")
    with pytest.raises(MemoryFailure):
        lab.vault.adopt("10_episodic/none.md", PROJECT)
    old = lab.home / "memory/10_episodic/old.md"
    old.write_bytes("Παλιό αρχείο".encode("cp1253"))
    wrong = lab.home / "memory/10_episodic/wrong.md"
    wrong.write_text("---\nconfidence: πολύ\n---\nκήπος\n", encoding="utf-8")
    for path, code in ((old, "ERR_NOTE_FILE"), (wrong, "ERR_NOTE_MEMBER")):
        with pytest.raises(MemoryFailure) as failure:
            lab.vault.adopt(f"10_episodic/{path.name}", PROJECT)
        assert failure.value.code == code
    assert old.read_bytes() == "Παλιό αρχείο".encode("cp1253")


def _everything(lab: Lab) -> dict[str, list[Json]]:
    queries = ["θύρα", "θυρεσ api", "4470", "τείχος", "note-day", "4400"]
    return {
        f"{query} {for_ai}": lab.index.search(PROJECT, query, limit=50, for_ai=for_ai)
        for query in queries
        for for_ai in (True, False)
    }


def test_a_rebuilt_index_gives_the_same_answers(lab: Lab) -> None:
    old = lab.vault.remember(claim("Η θύρα είναι 4400.", about="θύρα")).note
    lab.yes(old["note_id"])
    lab.yes(lab.vault.correct(old["note_id"], claim()).note["note_id"])
    lab.file("30_procedural/wall.md", f"derived_from: [{old['note_id']}]\n", "Τείχος 4400")
    no = lab.vault.remember(claim("Η θύρα είναι 22.")).note
    lab.vault.reject(no["note_id"], no["content_sha256"], "όχι")
    lab.vault.remember(claim("Οι θύρες αλλάζουν.", title="Ιδέα"))
    lab.file("10_episodic/day.md", body="Μιλήσαμε για θύρες και τείχη.")
    lab.file("10_episodic/other.md", body="θύρα", project="proj-beta")
    lab.vault.refresh()
    before = _everything(lab)
    assert sum(len(hits) for hits in before.values()) > 10
    lab.vault.rebuild()
    assert _everything(lab) == before
    fresh = lab.again()
    fresh.rebuild()
    assert _everything(lab) == before


def test_a_rebuild_empties_the_index_and_fills_it_again(lab: Lab) -> None:
    lab.file("10_episodic/one.md")
    vault = lab.vault
    vault.refresh()
    asked: list[tuple[str, int]] = []

    # watches: which notes the real kernel is told about
    class Listening:
        def call(
            self, method: str, params: Json | None = None, *, deadline_ms: int = 30_000
        ) -> Any:
            if params is not None and "present" in params:
                asked.append((params["project_id"], len(params["present"])))
            return lab.system.call(method, params, deadline_ms=deadline_ms)

    vault.index = Index(Listening())
    vault.rebuild()
    assert asked[0] == (PROJECT, 0)
    assert lab.found("κείμενο") == ["one"]
    # Another program emptied the index, and this one does not know it.
    lab.index.sync(PROJECT, [])
    with pytest.raises(MemoryFailure) as failure:
        vault.inspect("note-one")
    assert failure.value.code == "ERR_NOT_FOUND"
    vault.rebuild()
    assert lab.found("κείμενο") == ["one"]


def test_a_project_without_files_leaves_the_index_also_for_a_new_process(lab: Lab) -> None:
    path = lab.file("10_episodic/only.md", body="θύρα", project="proj-beta")
    assert lab.found("θύρα", project="proj-beta") == ["only"]
    path.unlink()
    lab.again().refresh()
    assert lab.index.search("proj-beta", "θύρα", limit=5) == []


# Forget


def _files_with(home: Path, word: str) -> list[str]:
    return [
        str(path.relative_to(home))
        for path in home.rglob("*")
        if path.is_file() and word.encode() in path.read_bytes()
    ]


def test_a_forgotten_note_is_nowhere_and_the_person_learns_what_still_has_it(lab: Lab) -> None:
    word = "κωδικόςκήπου9147"
    note = lab.vault.remember(claim(f"Είναι {word}.", layer="episodic", title=word)).note
    made = lab.vault.remember(
        claim("Περίληψη", layer="episodic", title="Π", derived_from=(note["note_id"],))
    ).note
    backups = lab.home / "state/backups"
    backups.mkdir(exist_ok=True)
    ledger = lab.home / "state/ledger.sqlite"
    with sqlite3.connect(f"file:{ledger}?mode=ro", uri=True) as source:
        source.execute("VACUUM INTO ?", [str(backups / "with.sqlite")])
    (backups / "broken.sqlite").write_bytes(b"not a database, perhaps with the note")
    done = lab.forgetter.forget(note["note_id"])
    assert done.backups == ["state/backups/broken.sqlite", "state/backups/with.sqlite"]
    assert done.made_from_it == [made["note_id"]] and lab.dropped == [note["note_id"]]
    assert "2 older copies" in done.explanation() and "1 notes were made" in done.explanation()
    assert _files_with(lab.home, word) == ["state/backups/with.sqlite"]
    assert lab.found("note-" + note["note_id"][5:], for_ai=False) == []
    with pytest.raises(MemoryFailure) as failure:
        lab.forgetter.forget(note["note_id"])
    assert failure.value.code == "ERR_NOT_FOUND"
    clean = lab.forgetter.forget(made["note_id"])
    assert clean.backups == ["state/backups/broken.sqlite", "state/backups/with.sqlite"]


def test_a_wrong_claim_does_not_come_back_when_its_correction_is_forgotten(lab: Lab) -> None:
    old = lab.vault.remember(claim("Η θύρα είναι 4400.")).note
    lab.yes(old["note_id"])
    made = lab.vault.remember(
        claim("Άνοιξε την 4400 θύρα.", layer="episodic", derived_from=(old["note_id"],))
    ).note
    new = lab.vault.correct(old["note_id"], claim()).note
    lab.yes(new["note_id"])
    assert len(lab.found("θύρα")) == 1
    done = lab.forgetter.forget(new["note_id"])
    assert done.kept_ended == sorted([old["note_id"], made["note_id"]])
    assert lab.found("θύρα") == []
    assert "forgotten" in str(_header(lab, old)["ended"])
    lab.vault.rebuild()
    assert lab.found("θύρα") == []


def test_a_claim_that_ended_by_itself_is_left_alone_when_its_correction_is_forgotten(
    lab: Lab,
) -> None:
    old = lab.vault.remember(claim("Η θύρα είναι 4400.", valid_to="2026-12-02")).note
    lab.yes(old["note_id"])
    path = lab.home / "memory" / old["rel_path"]
    before = path.read_bytes()
    new = lab.vault.correct(old["note_id"], claim()).note
    lab.yes(new["note_id"])
    assert lab.forgetter.forget(new["note_id"]).kept_ended == []
    assert path.read_bytes() == before


def test_a_proposal_that_is_forgotten_changes_no_other_note(lab: Lab) -> None:
    old = lab.vault.remember(claim("Η θύρα είναι 4400.")).note
    lab.yes(old["note_id"])
    proposal = lab.vault.correct(old["note_id"], claim()).note
    assert lab.forgetter.forget(proposal["note_id"]).kept_ended == []
    assert lab.found("θύρα") == [old["note_id"].removeprefix("note-")]


@pytest.mark.parametrize("after", [False, True])
def test_a_forget_that_was_cut_off_is_finished(lab: Lab, after: bool) -> None:
    note = lab.vault.remember(claim(layer="episodic")).note
    broken = Vault(lab.home, Index(_Broken(lab.system, "forget", after=after)))
    with pytest.raises(KernelError):
        Forgetter(broken, lab.dropped.extend).forget(note["note_id"])
    assert lab.forgetter.finish_open() == 1
    assert lab.dropped == [note["note_id"]]
    assert lab.index.note(note["note_id"]) is None
    assert lab.forgetter.finish_open() == 0
    assert list((lab.home / "memory/10_episodic").iterdir()) == []


def test_a_reader_in_the_way_is_named_and_the_forget_is_finished_later(lab: Lab) -> None:
    word = "κωδικόςκήπου9147"
    note = lab.vault.remember(claim(f"Είναι {word}.", layer="episodic")).note["note_id"]
    made = claim("Περίληψη", layer="episodic", title="Π", derived_from=(note,))
    copy = lab.vault.remember(made).note["note_id"]
    with another_reader(lab.home):
        with pytest.raises(MemoryFailure, match="another program reads the database") as failure:
            lab.forgetter.forget(note)
        assert failure.value.code == "ERR_LOCKED"
        assert lab.dropped == [note] and lab.found("κήπου") == []
        assert _files_with(lab.home, word) != [], "the test shows what it is about"
        # The memory still starts, and the forget stays open.
        assert Program(lab.home).end() == (0, "")
        assert lab.forgetter.finish_open() == 0
    done = lab.forgetter.forget(note)
    assert done.made_from_it == [copy] and done.backups == []
    assert _files_with(lab.home, word) == []
    with pytest.raises(MemoryFailure, match="there is no note"):
        lab.forgetter.forget(note)


def test_a_start_looks_at_the_notes_only_when_a_forget_is_open(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The program also offers past conversations and skills, which need no vault that works."""
    note = lab.vault.remember(claim()).note["note_id"]
    lab.forgetter.forget(note)
    monkeypatch.setattr("harness_memory.vault.sync.NOTES_LIMIT", -1)
    assert lab.forgetter.finish_open() == 0
    lab.forgetter._mark(note, PROJECT)
    with pytest.raises(MemoryFailure, match="ERR_VAULT_FULL"):
        lab.forgetter.finish_open()


@pytest.mark.parametrize("name", ["", "../x", "note-unknown", "a/b", "note\n"])
def test_only_a_note_can_be_forgotten(lab: Lab, name: str) -> None:
    with pytest.raises(MemoryFailure) as failure:
        lab.forgetter.forget(name)
    assert failure.value.code == "ERR_NOT_FOUND"
