"""The search in steps (plan §9.1, H7): words first, meaning when words are not enough, a closer
look when the best answers are close. The embedding model of these tests is a small table of
subjects, so they show how the steps work and nothing about the quality of a real model."""

from __future__ import annotations

import math
from array import array
from collections.abc import Iterator
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.contract_types import SearchCase
from harness_eval.graders.contracts import load_greek_search
from harness_memory.errors import MemoryFailure
from harness_memory.search import Limits, Retriever, Vectors
from harness_memory.search.embedding import Vector, unit
from harness_memory.search.vectors import PIECES, pieces_of
from harness_memory.vault.forget import Forgetter
from harness_memory.vault.index import Json
from harness_protocol.decode import decode
from harness_protocol.memory_generated import MemoryHit
from tests.harness_memory.memory_support import PROJECT, Lab, claim

CONTRACT = Path(__file__).parents[3] / "evals/contracts/greek-search.json"
SUBJECTS = {
    "αμάξι": 0, "αυτοκίνητο": 0, "όχημα": 0, "car": 0, "vehicle": 0,
    "βροχή": 1, "καιρός": 1, "rain": 1, "umbrella": 1, "ομπρέλα": 1,
    "λογαριασμός": 2, "πληρωμή": 2, "invoice": 2, "τιμολόγιο": 2,
    "μπαταρία": 3, "battery": 3, "φόρτιση": 3,
}  # fmt: skip


# stands in: a model for embeddings that a person has downloaded. It gives the same numbers always.
class Subjects:
    """A model that knows a few words and which of them mean the same."""

    def __init__(self, name: str = "subjects-1") -> None:
        self.name = name
        self.is_there = True
        self.is_broken = False
        self.asked: list[str] = []

    def ready(self) -> bool:
        return self.is_there

    def embed(self, texts: list[str]) -> list[Vector]:
        if self.is_broken:
            raise MemoryFailure("ERR_EMBEDDER", "no answer (TimeoutError)")
        self.asked += texts
        return [self._vector(text) for text in texts]

    def _vector(self, text: str) -> Vector:
        numbers = [0.0] * 4 + [0.35]
        for word in "".join(c if c.isalnum() else " " for c in text.casefold()).split():
            if word in SUBJECTS:
                numbers[SUBJECTS[word]] += 1.0
        return unit(numbers)


def _is_a_hit(hit: Json) -> None:
    """The hit is what the contract says."""
    decode(MemoryHit, hit)


class Desk:
    """A lab with a search."""

    def __init__(self, lab: Lab) -> None:
        self.lab = lab
        self.model = Subjects()
        self.vectors = Vectors(lab.home)
        self.search = Retriever(lab.vault, self.vectors, self.model)

    def day(self, name: str, body: str, **header: str) -> None:
        self.lab.file(f"10_episodic/{name}.md", f"title: {name}\n", body, **header)

    def ids(self, query: str, mode: str = "auto") -> list[str]:
        answer = self.search.search(PROJECT, query, mode=mode)
        return [hit["note_id"].removeprefix("note-") for hit in answer.hits]


@pytest.fixture
def desk(lab: Lab) -> Iterator[Desk]:
    made = Desk(lab)
    yield made
    made.vectors.close()


def test_words_that_are_there_are_enough_and_ask_no_model(desk: Desk) -> None:
    desk.day("a", "Το αμάξι θέλει φόρτιση")
    desk.search.learn()
    desk.model.asked.clear()
    answer = desk.search.search(PROJECT, "αμαξι")
    assert (answer.mode, len(answer.hits), answer.remarks) == ("keyword", 1, [])
    assert answer.hits[0]["search_mode"] == "keyword" and answer.top_score >= 0.7
    assert desk.model.asked == []


def test_other_words_for_the_same_are_found_by_meaning_and_say_so(desk: Desk) -> None:
    desk.day("car", "Το αυτοκίνητο είναι στο συνεργείο")
    desk.day("rain", "Αύριο βροχή, πάρε ομπρέλα")
    assert desk.search.learn() == 0
    answer = desk.search.search(PROJECT, "vehicle")
    assert answer.mode == "hybrid"
    (hit,) = answer.hits
    assert hit["note_id"] == "note-car" and hit["search_mode"] == "hybrid"
    assert hit["score"]["reason"].startswith("alike in meaning (0.")
    assert hit["score"]["lexical"] == 0.0 and hit["score"]["semantic"] > 0.8
    assert hit["passage"] == "Το αυτοκίνητο είναι στο συνεργείο"
    _is_a_hit(hit)


def test_words_and_meaning_together_are_before_either_alone(desk: Desk) -> None:
    desk.day("both", "Το αμάξι και ο λογαριασμός του")
    desk.day("meaning", "Το όχημα είναι εδώ")
    desk.day("words", "Ο αμάξι-1 είναι ένας κωδικός: rain rain rain rain")
    desk.search.learn()
    answer = desk.search.search(PROJECT, "αμάξι", mode="hybrid")
    names = [hit["note_id"].removeprefix("note-") for hit in answer.hits]
    assert names[0] == "both" and set(names) == {"both", "meaning", "words"}
    assert " and alike in meaning" in answer.hits[0]["score"]["reason"]
    for hit in answer.hits:
        score = hit["score"]
        assert 0.0 <= score["fused"] <= 1.0
        _is_a_hit(hit)


def test_without_a_model_the_words_still_work_and_the_answer_says_so(lab: Lab) -> None:
    lab.file("10_episodic/a.md", body="Το αμάξι είναι εδώ")
    plain = Retriever(lab.vault)
    found = plain.search(PROJECT, "αμάξι")
    assert len(found.hits) == 1 and found.remarks == []
    for answer in (
        plain.search(PROJECT, "vehicle"),
        plain.search(PROJECT, "αμάξι", mode="hybrid"),
        plain.search(PROJECT, "αμάξι", mode="deep"),
    ):
        assert answer.mode == "keyword"
        assert "no embedding model is set up" in answer.remarks[0]


def test_a_model_that_is_lost_leaves_the_words_and_the_answer_says_so(desk: Desk) -> None:
    desk.day("a", "Το αμάξι είναι εδώ")
    desk.search.learn()
    desk.model.is_there = False
    answer = desk.search.search(PROJECT, "αμάξι", mode="hybrid")
    assert (answer.mode, len(answer.hits)) == ("keyword", 1)
    assert answer.remarks == ["Only words were searched: the embedding server does not answer."]
    desk.model.is_there, desk.model.is_broken = True, True
    answer = desk.search.search(PROJECT, "αμάξι", mode="deep")
    assert (answer.mode, len(answer.hits)) == ("keyword", 1)
    assert "TimeoutError" in answer.remarks[0]
    desk.model.is_there = False
    assert desk.search.learn() == 0


def test_a_closer_look_finds_the_piece_that_fits(desk: Desk) -> None:
    long = "Άσχετο κείμενο για τον κήπο και τα λουλούδια. " * 12
    desk.day("deep", f"{long}\n\nΗ μπαταρία κρατάει δύο μέρες.\n\n{long}\n\nrain car")
    desk.day("flat", "rain car battery invoice")
    desk.search.learn()
    answer = desk.search.search(PROJECT, "battery φόρτιση", mode="deep")
    assert answer.mode == "deep"
    by_id = {hit["note_id"]: hit for hit in answer.hits}
    assert by_id["note-deep"]["passage"] == "Η μπαταρία κρατάει δύο μέρες."
    assert by_id["note-deep"]["score"]["semantic"] > by_id["note-flat"]["score"]["semantic"]
    for hit in answer.hits:
        assert hit["search_mode"] == "deep"
        _is_a_hit(hit)


def test_the_search_goes_deep_by_itself_only_when_the_best_are_close(desk: Desk) -> None:
    desk.day("one", "Το αυτοκίνητο")
    desk.search.learn()
    assert desk.search.search(PROJECT, "vehicle").mode == "hybrid"
    desk.day("two", "Το όχημα")
    desk.search.learn()
    assert desk.search.search(PROJECT, "vehicle").mode == "deep"


def test_the_search_goes_deep_when_the_best_two_contradict_each_other(desk: Desk) -> None:
    about = "about: χρώμα\n"
    desk.lab.file("10_episodic/a.md", f"title: Το αμάξι\n{about}", "Το αμάξι είναι μπλε.")
    desk.lab.file("10_episodic/b.md", f"title: Χρώμα\n{about}", "Είναι κόκκινο, το αμάξι.")
    desk.search.learn()
    far = Retriever(desk.lab.vault, desk.vectors, desk.model, Limits(close=0.0))
    answer = far.search(PROJECT, "αμάξι")
    assert answer.mode == "deep" and len(answer.contradictions) == 1


def test_answers_that_contradict_each_other_are_shown_and_none_is_chosen(desk: Desk) -> None:
    ids = []
    for body in ("Η θύρα είναι 4470.", "Η θύρα είναι 4400."):
        note = desk.lab.vault.remember(claim(body, about="Θύρα του API")).note
        desk.lab.yes(note["note_id"])
        ids.append(note["note_id"])
    for mode in ("auto", "deep"):
        answer = desk.search.search(PROJECT, "θύρα", mode=mode)
        assert sorted(hit["note_id"] for hit in answer.hits) == sorted(ids)
        assert answer.contradictions == [sorted(ids)]
        assert "Do not choose one" in answer.remarks[-1]


# Nothing hidden comes in by meaning


def test_a_vector_never_shows_what_the_index_does_not(desk: Desk) -> None:
    desk.day("seen", "Το αυτοκίνητο")
    desk.day("over", "Το όχημα", valid_to="2026-12-02")
    desk.day("foreign", "Το όχημα", project="proj-beta")
    desk.lab.file("20_semantic/waits.md", body="Το όχημα")
    desk.lab.file("10_episodic/hidden.md", "ai: false\n", "Το όχημα")
    desk.lab.file("10_episodic/private/p.md", body="Το όχημα")
    desk.search.learn()
    assert sorted(desk.vectors.known(PROJECT, desk.model.name)) == ["note-seen"]
    assert all("όχημα" not in text or "foreign" in text for text in desk.model.asked)
    assert desk.ids("vehicle") == ["seen"]
    # A vector that is there by mistake shows nothing either.
    vector = desk.model.embed(["όχημα"])[0]
    for name in ("over", "foreign", "waits", "hidden", "p", "unknown"):
        desk.vectors.put(PROJECT, desk.model.name, (f"note-{name}", "0" * 64), [(0, 5, vector)])
    for mode in ("auto", "hybrid", "deep"):
        assert desk.ids("vehicle", mode) == ["seen"], mode


def test_a_revocation_counts_at_once_and_takes_the_vector_with_it(desk: Desk) -> None:
    desk.day("car", "Το αυτοκίνητο")
    desk.day("other", "Το αμάξι")
    desk.search.learn()
    shown = ["note-other", "note-car", "note-none"]
    assert desk.search.still_there(PROJECT, shown) == ["note-other", "note-car"]
    path = desk.lab.home / "memory/10_episodic/car.md"
    path.write_text(path.read_text().replace("---\nid", "---\nai: false\nid"))
    assert desk.ids("vehicle") == ["other"]
    # A conversation that was shown the note learns that it may not use it any more.
    assert desk.search.still_there(PROJECT, shown) == ["note-other"]
    assert desk.search.still_there("proj-beta", shown) == []
    desk.search.learn()
    assert sorted(desk.vectors.known(PROJECT, desk.model.name)) == ["note-other"]


def test_a_forgotten_note_leaves_no_vector(desk: Desk) -> None:
    desk.day("car", "Το αυτοκίνητο")
    desk.search.learn()
    vector = desk.model.embed(["car\n\nΤο αυτοκίνητο\n"])[0].tobytes()
    assert vector in desk.vectors.path.read_bytes()
    Forgetter(desk.lab.vault, desk.vectors.drop).forget("note-car")
    for path in desk.vectors.path.parent.iterdir():
        assert vector not in path.read_bytes(), path
    assert desk.ids("vehicle") == []


@pytest.mark.parametrize("wish", ["forget", "hide"])
def test_a_note_that_leaves_while_its_vector_is_made_leaves_none(desk: Desk, wish: str) -> None:
    """The model takes seconds, and another program or the person works meanwhile."""
    desk.day("secret", "Το αυτοκίνητο έχει κωδικό 4471.")
    desk.day("other", "Η μπαταρία θέλει φόρτιση.")
    embed = desk.model.embed

    def slowly(texts: list[str]) -> list[Vector]:
        if "4471" in texts[0]:
            if wish == "forget":
                Forgetter(desk.lab.again(), desk.vectors.drop).forget("note-secret")
            else:
                desk.day("secret", "Το αυτοκίνητο έχει κωδικό 4471. #noai")
        return embed(texts)

    # watches: the model of these tests. Somebody writes a note while it works.
    desk.model.embed = slowly  # type: ignore[method-assign]
    desk.search.learn()
    assert set(desk.vectors.known(PROJECT, desk.model.name)) == {"note-other"}


def test_a_note_that_changed_is_not_shown_with_its_old_piece(desk: Desk) -> None:
    desk.day("auto", "Το αυτοκίνητο είναι κόκκινο")
    desk.search.learn()
    desk.day("auto", "Τώρα γράφει άλλα")
    assert desk.ids("vehicle") == []
    assert desk.search.learn() == 0
    assert desk.ids("vehicle") == []
    desk.day("auto", "Πάλι το αυτοκίνητο")
    desk.search.learn()
    assert desk.ids("vehicle") == ["auto"]


def test_a_note_that_changes_under_every_answer_is_not_shown(desk: Desk) -> None:
    desk.day("one", "Το αμάξι θέλει λάδια.")
    desk.day("two", "Το αμάξι είναι στο συνεργείο.")
    ask = desk.lab.vault.index.search
    asked: list[Json] = []

    def and_then_somebody_writes(project: str, query: str, **rest: Any) -> list[Json]:
        hits: list[Json] = ask(project, query, **rest)
        asked.append({})
        desk.day("one", f"Το αμάξι θέλει λάδια, {len(asked)} λίτρα.")
        return hits

    # watches: the real index. Somebody writes after each of its answers.
    desk.lab.vault.index.search = and_then_somebody_writes  # type: ignore[method-assign]
    assert desk.ids("αμάξι", mode="keyword") == ["two"]
    assert len(asked) == 3


def test_of_two_equal_notes_the_newer_is_first(desk: Desk) -> None:
    for name, day in (("a", "2026-12-02"), ("b", "2026-12-04"), ("c", "2026-12-03")):
        desk.day(name, "Το αμάξι θέλει λάδια.", valid_from=day)
    desk.search.learn()
    for mode in ("keyword", "hybrid", "deep"):
        assert desk.ids("όχημα" if mode != "keyword" else "αμάξι", mode=mode) == ["b", "c", "a"]


def test_vectors_of_another_model_are_never_compared(desk: Desk) -> None:
    desk.day("car", "Το αυτοκίνητο")
    desk.search.learn()
    other = Retriever(desk.lab.vault, desk.vectors, Subjects("subjects-2"))
    assert other.search(PROJECT, "vehicle").hits == []
    other.learn()
    assert len(other.search(PROJECT, "vehicle").hits) == 1


def test_a_little_is_learned_at_a_time_and_a_broken_file_is_made_again(desk: Desk) -> None:
    for number in range(5):
        desk.day(f"n{number}", "Το αυτοκίνητο")
    assert [desk.search.learn(most=2) for _ in range(4)] == [3, 1, 0, 0]
    desk.vectors.close()
    desk.vectors.path.write_bytes(b"this is no database" * 100)
    desk.vectors = Vectors(desk.lab.home)
    desk.search = Retriever(desk.lab.vault, desk.vectors, desk.model)
    assert desk.search.learn() == 0
    assert len(desk.ids("vehicle")) == 5


def test_a_question_without_words_and_a_wrong_mode_are_errors(desk: Desk) -> None:
    desk.day("a", "κάτι")
    with pytest.raises(Exception, match="at least one word"):
        desk.search.search(PROJECT, " … ; ")
    with pytest.raises(MemoryFailure) as failure:
        desk.search.search(PROJECT, "κάτι", mode="magic")
    assert failure.value.code == "ERR_SCHEMA_ENUM"


def test_a_text_is_cut_at_its_ends_and_nothing_is_lost() -> None:
    text = ("Μια πρόταση εδώ. Και άλλη μία.\n\n" * 60) + "λέξη " * 400 + "χ" * 3000
    cuts = pieces_of(text, 300)
    assert cuts[0][0] == 0 and all(a[1] == b[0] for a, b in pairwise(cuts))
    assert all(0 < stop - start <= 300 for start, stop in cuts) and len(cuts) <= PIECES
    assert text[: cuts[0][1]].endswith("\n\n")
    apart = pieces_of("Ένα.\n\nΔύο.\n\n\n\nΤρία.", apart=True)
    assert [stop - start for start, stop in apart] == [6, 6, 5]
    assert pieces_of("") == [(0, 0)] and pieces_of("μικρό") == [(0, 5)]


def test_the_limits_are_settings(desk: Desk) -> None:
    desk.day("car", "Το αυτοκίνητο και η βροχή")
    desk.search.learn()
    assert desk.ids("vehicle") == ["car"]
    desk.search.limits = Limits(floor=0.99)
    assert desk.ids("vehicle") == []


def test_a_vector_has_length_one() -> None:
    assert math.hypot(*unit([3, 4])) == pytest.approx(1.0)
    for wrong in ([], [0, 0], [float("nan")], [float("inf")], ["x"], [None]):
        with pytest.raises(MemoryFailure):
            unit(wrong)
    assert isinstance(unit([1.0]), array)


@pytest.mark.parametrize("mode", ["hybrid", "deep"])
def test_a_passage_shows_no_part_of_a_stored_secret(desk: Desk, mode: str) -> None:
    """A piece can end in the middle of a secret. Whoever hides the whole word afterwards does not
    find it any more, so what is left of it would be read."""
    # Made here, so that no secret stands in a file. It is a sentence, as a person chooses one.
    secret = " ".join(f"part{at}x" for at in range(1, 13))
    desk.lab.owner.call("trust.secret_set", {"name": "door", "value": secret})
    desk.day("near", f"Το αυτοκίνητο {'και κάτι ακόμα ' * 15} {secret} τέλος.")
    desk.day("far", f"Το αυτοκίνητο {'και κάτι ακόμα ' * 63} {secret} τέλος.")
    desk.day("open", "Το όχημα είναι εδώ.")
    desk.search.learn()
    answer = desk.search.search(PROJECT, "vehicle", mode=mode)
    said = {hit["note_id"].removeprefix("note-"): hit["passage"] for hit in answer.hits}
    assert set(said) == {"near", "far", "open"}
    assert "part" not in "".join(said.values()), said
    assert said["open"] == "Το όχημα είναι εδώ."
    # What the kernel shows of such a note is there still.
    assert said["near"].startswith("Το αυτοκίνητο και κάτι") and said["far"].startswith("Το αυτοκ")
    for hit in answer.hits:
        _is_a_hit(hit)


def test_many_large_notes_are_looked_at_for_secrets(lab: Lab) -> None:
    """Together they are larger than one message to the kernel."""
    secret = "-".join(f"part{at}x" for at in range(1, 5))
    lab.owner.call("trust.secret_set", {"name": "door", "value": secret})
    texts = ["λόγια " * 23_000 for _ in range(20)]
    texts[3] += secret
    texts[17] = f"{secret} {texts[17]}"
    assert lab.index.with_secrets(texts) == {3, 17}
    assert lab.index.with_secrets([]) == set()


# The words of the plan


@pytest.mark.parametrize("case", load_greek_search(CONTRACT).cases, ids=lambda case: case.id)
def test_each_case_of_the_contract_holds_in_the_real_index(lab: Lab, case: SearchCase) -> None:
    """`evals/contracts/greek-search.json` says what Greek words find. The kernel is asked here."""
    texts = case.documents or [case.document or ""]
    for number, text in enumerate(texts):
        lab.file(f"10_episodic/{number}.md", body=text)
    found = [texts[int(name)] for name in lab.found(case.query)]
    match case.expect:
        case "match" | "exact_path_match":
            assert found == texts
        case "no_match":
            assert found == []
        case "rank_first":
            assert sorted(found) == sorted(texts)
            assert found[0] == case.first
