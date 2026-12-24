"""Tidying the notes while nobody works (§9.1, H7): it proposes, waits for the person, and gives
way."""

from __future__ import annotations

import time
from itertools import pairwise
from typing import Any

import pytest
from harness_memory.curator import Consolidation, Consolidator, Words
from harness_memory.vault import Vault
from harness_memory.vault.index import Json
from tests.harness_memory.memory_support import PROJECT, Lab

DEPLOY = "Το deploy γίνεται με το script release.sh από το main.\nΠρώτα περνούν όλα τα τεστ."


class Machine:
    """The system client on a machine whose state the test decides. The rest is the real kernel."""

    def __init__(self, lab: Lab, *waits: str, after: int = 0) -> None:
        self._system = lab.system
        self._waits = list(waits)
        self._after = after
        self.looks = 0

    def call(self, method: str, params: Json | None = None, *, deadline_ms: int = 30_000) -> Any:
        if method != "kernel.resource_status":
            return self._system.call(method, params, deadline_ms=deadline_ms)
        self.looks += 1
        is_busy = self.looks > self._after
        return {"machine": {"background_waits_for": self._waits if is_busy else []}}


def tidy(lab: Lab, project: str = PROJECT) -> Consolidation:
    return Consolidator(lab.vault, Machine(lab)).run(project)


def bodies(lab: Lab) -> dict[str, str]:
    folder = lab.home / "memory"
    return {str(path.relative_to(folder)): path.read_text() for path in folder.rglob("*.md")}


def proposal(lab: Lab, done: Consolidation) -> tuple[Json, dict[str, Any], str]:
    assert len(done.proposed) == 1, done
    seen = lab.vault.inspect(done.proposed[0])
    return seen.note, dict(seen.members), seen.body.strip()


# Two notes that say the same


def confirmed(lab: Lab, path: str, body: str, title: str = "Deploy", **header: str) -> None:
    """A note that the person wrote and said yes to."""
    lab.file(path, body=body, title=title, **header)
    lab.vault.refresh()
    lab.yes(f"note-{path.rsplit('/', 1)[-1].removesuffix('.md')}")


def two_notes(lab: Lab, one: str = DEPLOY, other: str = "") -> None:
    confirmed(lab, "20_semantic/one.md", one, valid_from="2026-11-01")
    other = other or DEPLOY.upper() + "\nΜετά ενημερώνουμε το CHANGELOG."
    confirmed(lab, "20_semantic/two.md", other, valid_from="2026-11-20")


def test_two_notes_that_say_nearly_the_same_become_one_proposal(lab: Lab) -> None:
    two_notes(lab, one=DEPLOY + "\nΤο script θέλει καθαρό git.")
    before = bodies(lab)
    done = tidy(lab)
    note, members, body = proposal(lab, done)
    assert (done.skipped, done.looked_at, done.contradictions, done.problems) == ("", 2, [], [])
    # It waits, and until somebody says yes the old ones count.
    assert note["probation"] is True
    assert members["origin"] == "curator_job"
    assert members["replaces"] == ["note-two", "note-one"]
    lines = body.splitlines()
    assert lines[-1] == "Το script θέλει καθαρό git."
    assert len(lines) == 4
    assert {path: text for path, text in bodies(lab).items() if path in before} == before
    assert sorted(lab.found("script")) == ["one", "two"]
    # The same look again proposes nothing new.
    assert tidy(lab).proposed == []
    lab.yes(note["note_id"])
    assert lab.found("script") == [note["note_id"].removeprefix("note-")]
    # Nothing was deleted: the old files say that they are over.
    assert set(before) < set(bodies(lab))


def test_what_the_person_refused_is_not_proposed_again(lab: Lab) -> None:
    two_notes(lab)
    note, _, _ = proposal(lab, tidy(lab))
    lab.vault.reject(note["note_id"], note["content_sha256"], "όχι")
    assert tidy(lab).proposed == []
    assert sorted(lab.found("script")) == ["one", "two"]


@pytest.mark.parametrize(
    ("one", "other"),
    [
        ("Ο server του έργου ακούει στη θύρα 4470 μόνο τοπικά", "Ο server του έργου ακούει στη θύρα"
         " 4471 μόνο τοπικά"),
        ("Τα logs του worker κρατιούνται στον δίσκο", "Τα logs του worker δεν κρατιούνται στον"
         " δίσκο"),
        ("The port is 4470.", "The port is 4471."),
        ("The nightly job is enabled on the build machine", "The nightly job is disabled on the"
         " build machine"),
        ("Η βάση δεδομένων του έργου είναι η Postgres στο ίδιο μηχάνημα", "Η βάση δεδομένων του"
         " έργου είναι η MySQL στο ίδιο μηχάνημα"),
        ("Every file of the code in this project uses tabs for the indentation", "Every file of the"
         " code in this project uses spaces for the indentation"),
    ],
)  # fmt: skip
def test_notes_that_contradict_each_other_are_shown_and_never_merged(
    lab: Lab, one: str, other: str
) -> None:
    same = "\nΟι ρυθμίσεις του είναι στο αρχείο config.toml, δίπλα στο README του έργου."
    two_notes(lab, one=one + same, other=other + same)
    done = tidy(lab)
    assert done.proposed == []
    assert [sorted(pair) for pair in done.contradictions] == [["note-one", "note-two"]]


@pytest.mark.parametrize(
    "header",
    [
        {"pinned": "true"},
        {"valid_to": "2026-11-15", "ended": "παλιό"},
        {"valid_from": "2099-01-01"},
        {"ai": "false"},
        {"project": "proj-beta"},
        {"id": "note-not-confirmed"},
    ],
)
def test_what_is_pinned_waiting_over_hidden_or_of_another_project_is_left_alone(
    lab: Lab, header: dict[str, str]
) -> None:
    two_notes(lab)
    assert (lab.home / "memory" / "20_semantic" / "one.md").is_file()
    lab.file(
        "20_semantic/one.md",
        # A decision belongs to the text, so a claim that nobody saw has another one.
        body=DEPLOY + " Αμέσως." if "id" in header else DEPLOY,
        title="Deploy",
        **{"valid_from": "2026-11-01", **header},
    )
    done = tidy(lab)
    assert (done.proposed, done.contradictions, done.skipped) == ([], [], "")


def test_code_and_lists_of_the_older_note_come_along_whole(lab: Lab) -> None:
    code = "```sh\n# πρώτα\npnpm test && ./release.sh --all\n```"
    two_notes(
        lab,
        one=f"# Deploy\n{DEPLOY} Θέλει καθαρό git.\n\n{code}\n- [ ] ρώτα τη Μαρία",
        other=DEPLOY,
    )
    _, _, body = proposal(lab, tidy(lab))
    last = DEPLOY.splitlines()[-1] + " Θέλει καθαρό git."
    assert body == f"{DEPLOY}\n{last}\n{code}\n- [ ] ρώτα τη Μαρία"


def test_what_both_notes_say_is_no_contradiction_and_no_word_is_lost(lab: Lab) -> None:
    both = "Ο parser είναι στο src/parser.rs.\nΟ writer είναι στο src/writer.rs."
    more = "Το πακέτο βγαίνει κάθε Τρίτη από το main με το script release.sh"
    two_notes(lab, one=f"{both}\n{more} εκτός Αυγούστου.", other=f"{both}\n{more}.")
    _, _, body = proposal(lab, tidy(lab))
    assert body == f"{both}\n{more}.\n{more} εκτός Αυγούστου."


def test_an_end_is_not_lost(lab: Lab) -> None:
    for name, start in (("one", "2026-11-01"), ("two", "2026-11-20")):
        body = f"{DEPLOY} {name}"
        confirmed(lab, f"20_semantic/{name}.md", body, valid_from=start, valid_to="2099-01-15")
    note, _, _ = proposal(lab, tidy(lab))
    assert note["valid_to"] == "2099-01-16T00:00:00.000Z"
    lab.vault.reject(note["note_id"], note["content_sha256"], "όχι")
    # One that ends earlier than the other is left alone.
    confirmed(lab, "20_semantic/one.md", DEPLOY + " Νέο.", valid_to="2098-01-15")
    done = tidy(lab)
    assert (done.proposed, done.contradictions) == ([], [])


def test_notes_about_different_things_stay_apart(lab: Lab) -> None:
    two_notes(lab, other="Τα τιμολόγια βγαίνουν στο τέλος του μήνα από το λογιστήριο.")
    confirmed(lab, "30_procedural/same.md", DEPLOY)
    assert tidy(lab).proposed == []


# What dated notes say again and again


def test_what_two_conversations_noted_becomes_a_proposal_for_a_fact(lab: Lab) -> None:
    fact = "Τα τεστ του πυρήνα θέλουν πρώτα cargo build"
    lab.file("10_episodic/mon.md", body=f"# Δευτέρα\n- {fact}.\n- Έφτιαξα το login.",
             valid_from="2026-11-02", sessions="[s-1]")  # fmt: skip
    lab.file("10_episodic/tue.md", body="- ΤΑ ΤΕΣΤ του πυρήνα θέλουν πρώτα ένα cargo build!\n"
             "- Άλλαξα χρώματα.", valid_from="2026-11-03", sessions="[s-2]")  # fmt: skip
    before = bodies(lab)
    note, members, body = proposal(lab, tidy(lab))
    assert (note["layer"], note["probation"]) == ("semantic", True)
    assert "cargo build" in body
    assert "login" not in body
    assert members["derived_from"] == ["note-mon", "note-tue"]
    assert "replaces" not in members or members["replaces"] == []
    assert {path: text for path, text in bodies(lab).items() if path in before} == before
    assert tidy(lab).proposed == []
    # Once it is known it is not proposed in other words either.
    lab.yes(note["note_id"])
    lab.file("10_episodic/wed.md", body=f"- {fact} πάντα.", valid_from="2026-11-04")
    assert tidy(lab).proposed == []


@pytest.mark.parametrize(
    ("first", "second"),
    [
        # The same conversation, twice.
        ({"sessions": "[s-1]"}, {"sessions": "[s-1, s-2]"}),
        # The same moment.
        ({}, {"valid_from": "2026-11-02"}),
        ({}, {"probation": "true"}),
        # What was only true for a while.
        ({"valid_to": "2099-01-01"}, {}),
    ],
)
def test_one_observation_is_no_fact(
    lab: Lab, first: dict[str, str], second: dict[str, str]
) -> None:
    fact = "- Τα τεστ του πυρήνα θέλουν πρώτα cargo build."
    lab.file("10_episodic/mon.md", body=fact, **{"valid_from": "2026-11-02", **first})
    lab.file("10_episodic/tue.md", body=fact, **{"valid_from": "2026-11-03", **second})
    assert tidy(lab).proposed == []


def test_short_or_opposite_sentences_teach_nothing(lab: Lab) -> None:
    lab.file("10_episodic/mon.md", valid_from="2026-11-02",
             body="- Όλα καλά.\n- Ο worker της ουράς ξεκινά μόνος του κάθε πρωί.\n"
             "- Every release of this project goes from main to the staging server.")  # fmt: skip
    lab.file("10_episodic/tue.md", valid_from="2026-11-03",
             body="- Όλα καλά.\n- Ο worker της ουράς δεν ξεκινά μόνος του κάθε πρωί.\n"
             "- Every release of this project goes from main to the live server.")  # fmt: skip
    assert tidy(lab).proposed == []


# When it works and when it does not


def test_it_does_nothing_while_somebody_works(lab: Lab) -> None:
    two_notes(lab)
    before = bodies(lab)
    done = Consolidator(lab.vault, Machine(lab, "foreground", "battery")).run(PROJECT)
    assert (done.skipped, done.looked_at) == ("foreground, battery", 0)
    assert bodies(lab) == before


def test_it_stops_at_once_when_somebody_begins(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("harness_memory.curator.consolidate.LOOK_SECONDS", 0)
    two_notes(lab)
    for number in range(6):
        lab.file(
            f"10_episodic/{number}.md", body=f"- γραμμή {number} κάτι", valid_from="2026-11-02"
        )
    before = bodies(lab)
    whole = Machine(lab)
    Consolidator(Vault(lab.home, lab.index), whole).run("proj-nothing")
    for after in range(1, 9):
        machine = Machine(lab, "foreground", after=after)
        done = Consolidator(lab.vault, machine).run(PROJECT)
        assert done.skipped == "foreground"
        # It asked once more, was told, and never asked again.
        assert machine.looks == after + 1
        assert done.proposed == []
        assert bodies(lab) == before
    assert len(tidy(lab).proposed) == 1


def test_with_many_notes_it_looks_up_all_the_time(lab: Lab) -> None:
    """It ends at the first look that finds somebody (above), so what counts is the longest time
    between two looks. Processor time, because other programs of the machine are not its fault."""
    for number in range(1000):
        lines = "\n".join(
            f"- λέξη{number * line % 97} αλλαγή{line} του worker{number % 7} σε φάκελο{number % 11}"
            for line in range(12)
        )
        lab.file(f"10_episodic/n-{number}.md", body=lines, valid_from="2026-11-02")
    lab.vault.refresh()

    class Watched(Machine):
        def call(self, method: str, params: Json | None = None, **more: Any) -> Any:
            if method == "kernel.resource_status":
                looks.append(time.process_time())
            return super().call(method, params, **more)

    looks: list[float] = []
    assert Consolidator(lab.vault, Watched(lab)).run(PROJECT).looked_at == 1000
    looks.append(time.process_time())
    longest = max(later - earlier for earlier, later in pairwise(looks))
    print(f"{looks[-1] - looks[0]:.1f} s of work, longest without a look {longest:.2f} s")
    assert len(looks) > 5
    assert longest < 1


def test_the_kernel_says_what_the_machine_is_needed_for(lab: Lab) -> None:
    two_notes(lab)
    done = Consolidator(lab.vault, lab.system).run(PROJECT)
    known = {"foreground", "memory", "memory_unknown", "load", "load_unknown", "gpu", "battery",
             "battery_unknown", "heat"}  # fmt: skip
    if done.skipped:
        assert set(done.skipped.split(", ")) <= known
    else:
        assert len(done.proposed) == 1


def test_there_are_never_many_proposals_at_once(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> None:
    for number in range(8):
        word = "αβγδεζηθ"[number] * 6
        text = " ".join(f"{word}{letter}" for letter in "αβγδεζηθικλμ")
        for copy in ("one", "two"):
            day = f"2026-11-{10 + (copy == 'two')}"
            confirmed(lab, f"20_semantic/{copy}-{number}.md", text, word, valid_from=day)
    assert len(tidy(lab).proposed) == 5
    monkeypatch.setattr("harness_memory.curator.consolidate.WAITING", 5)
    done = tidy(lab)
    assert (done.proposed, done.skipped) == ([], "5 claims wait for a decision already")
    monkeypatch.undo()
    assert len(tidy(lab).proposed) == 3


def test_a_proposal_that_cannot_be_kept_does_not_stop_the_others(lab: Lab) -> None:
    # The same words in other lines: together they are longer than a note may be.
    letters = "αβγδεζηθικλμνξοπρστυ"
    words = [f"{one}{other}" * 50 for one in letters for other in letters[:10]]
    for name, step in (("one", 1), ("two", 7)):
        rows = (" ".join(words[(at + step * k) % 200] for k in range(6)) for at in range(170))
        confirmed(lab, f"20_semantic/{name}.md", "\n".join(rows))
    many = " ".join(f"άλλη{letter}" for letter in "αβγδεζηθικλμ")
    confirmed(lab, "20_semantic/three.md", many, "Τρία", valid_from="2026-11-01")
    confirmed(lab, "20_semantic/four.md", many, "Τρία", valid_from="2026-11-02")
    done = tidy(lab)
    assert len(done.proposed) == 1
    assert [(problem.where, problem.code) for problem in done.problems] == [
        ("note-two, note-one", "ERR_NOTE_FILE")
    ]


# The words behind all of it


def test_the_words_of_long_and_of_many_texts_are_all_there(lab: Lab) -> None:
    long = "ένα δύο " * 9_000 + "τέλος"
    texts = ["", "α", long, *["μία λέξη"] * 2500, "x" * 100_000, " ", "last_one"]
    read = Words(lab.system).of(texts)
    assert len(read) == len(texts)
    assert read[0] == read[-2] == []
    assert len(read[2]) == 18_001
    assert read[2][-1].text == "τελοσ"
    assert {len(words) for words in read[3:2503]} == {2}
    assert read[2503]
    assert [word.text for word in read[-1]] == ["last", "one"]
