"""A wish of the owner that no failed task stands behind (plan §10.7: "or an explicit user /grow").
The wish itself is the task that is put right. The words go to the model and to nobody else: they
stand in no file of the home, because what is there may one day be exported (plan §10.6, H10)."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import cast

import pytest
from harness_evolve.grow.grow import Grown, NoGrowth, case_of_wish
from harness_evolve.grow.trigger import gap_named as named_gap
from harness_evolve.grow.trigger import wish_of
from harness_evolve.observe.cases import Case
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    grow,
    staged,
    two_gaps,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured, runs_of

__all__ = ["desk"]

# Words that stand nowhere else, one of them with capitals and accents.
ENGLISH = "count the rows of the Zanzibarian ledger of my shop"
GREEK = "μέτρησε τις γραμμές στο τεφτέρι της Ζανζιβάρης"
TELLTALES = ("anzibarian", "ανζιβ")


def case_for(words: str, language: str = "en") -> Case:
    found = wish_of(f"/grow {words}", language)
    assert found is not None
    return case_of_wish(found)


def files_with(home: Path, words: tuple[str, ...]) -> list[str]:
    """Every file below the home that has one of these words in it, in any case of its letters."""
    spellings = {form.encode() for word in words for form in (word, word.upper(), word.lower())}
    # JSON may write a Greek letter as its number.
    spellings |= {json.dumps(form.decode())[1:-1].encode() for form in spellings}
    files = [path for path in home.rglob("*") if path.is_file() and not path.is_symlink()]
    assert len(files) > 5
    return [
        str(path.relative_to(home))
        for path in files
        if any(form in path.read_bytes() for form in spellings)
    ]


@pytest.mark.parametrize(("words", "language"), [(ENGLISH, "en"), (GREEK, "el")])
def test_a_wish_without_any_failure_ends_as_a_pack_that_waits_and_its_words_stay_with_the_model(
    desk: Desk, tmp_path: Path, words: str, language: str
) -> None:
    measured(desk, SMALL, "able", ABLE)
    case = case_for(words)
    assert case.language == language
    assert case.occasions == ()
    outcome = grow(desk, a_writer(tmp_path), case, wish=words)
    assert isinstance(outcome, Grown), outcome
    [candidate] = staged(desk)
    assert candidate["candidate_id"] == outcome.candidate_id
    assert candidate["cluster_id"] == case.case_id and case.case_id.startswith("wish-")

    [item] = desk.system.call("promotion.candidates", {"limit": 10})["items"]
    contract = item["contract"]
    asked_for = {
        "en": "The owner asked for a tool that the program does not have.",
        "el": "Ο κάτοχος ζήτησε ένα εργαλείο που το πρόγραμμα δεν έχει.",
    }
    assert contract["weakness"] == asked_for[language]
    outcomes = {one["outcome"] for one in contract["expected_fixes"]}
    assert len(outcomes) == 12
    assert all(CAPABILITY in one for one in outcomes)

    asked = json.loads((tmp_path / "asked.json").read_text())
    assert (asked["capability"], asked["language"]) == (words, language)
    assert files_with(desk.home, TELLTALES) == []


@pytest.mark.parametrize(
    ("words", "says"),
    [
        ("send the report to reader@example.com", "a mail address"),
        ("στείλε την αναφορά στο reader@example.com", "μια διεύθυνση email"),
        ("read /Users/example/notes.txt", "a home folder"),
        ("use the token " + "gh" + "p_" + "Q1x" * 8, "a secret"),
    ],
)
def test_a_wish_with_something_private_in_it_reaches_no_model(
    desk: Desk, tmp_path: Path, words: str, says: str
) -> None:
    outcome = grow(desk, a_writer(tmp_path), case_for(words), wish=words)
    assert isinstance(outcome, NoGrowth) and outcome.code == "private", outcome
    assert says in outcome.why, outcome.why
    # The reason names the kind and never the thing itself.
    assert "example" not in outcome.why and "Q1x" not in outcome.why
    assert not (tmp_path / "asked.json").exists()
    assert staged(desk) == []


def test_a_wish_about_the_program_itself_asks_nobody_and_an_ordinary_one_with_the_same_word_does(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    for words, named in (
        ("change the harness kernel so that it asks less", "harness kernel"),
        ("άλλαξε τα όριά σου", "όριά σου"),
    ):
        folder = folder_at(tmp_path, named.replace(" ", "-"))
        outcome = grow(desk, a_writer(folder), case_for(words), wish=words)
        assert isinstance(outcome, NoGrowth) and outcome.code == "protected", outcome
        assert named in outcome.why, outcome.why
        assert not (folder / "asked.json").exists()
    assert staged(desk) == []

    words = "a tool that sums my household budget"
    outcome = grow(desk, a_writer(folder_at(tmp_path, "home")), case_for(words), wish=words)
    assert isinstance(outcome, Grown), outcome


def test_a_language_of_the_program_takes_a_change_of_the_program(
    desk: Desk, tmp_path: Path
) -> None:
    for language, says in (("en", "no support for go"), ("el", "δεν υποστηρίζει ακόμη go")):
        case = replace(case_for("x"), at="language:go", language=language)
        outcome = grow(desk, a_writer(tmp_path), case)
        assert isinstance(outcome, NoGrowth) and outcome.code == "language", outcome
        assert says in outcome.why, outcome.why
    assert not (tmp_path / "asked.json").exists()


def test_the_same_words_are_the_same_wish_and_other_words_another_one() -> None:
    assert case_for(ENGLISH) == case_for(ENGLISH)
    assert case_for(ENGLISH).case_id != case_for(GREEK).case_id
    # The name is a digest, and nobody can read the words out of it.
    assert "count" not in case_for(ENGLISH).case_id


def test_a_wish_that_names_an_open_gap_is_that_gap(desk: Desk) -> None:
    two_gaps(desk.work)
    gap = gap_named(desk, CAPABILITY)
    named = named_gap(desk.system, desk.clock, "count the lines", "el")
    assert named is not None and named.case_id == gap.case_id
    assert named.language == "el"
    assert named_gap(desk.system, desk.clock, "bake a cake", "en") is None
    # Nobody was asked and nothing was begun for it.
    assert runs_of(desk) == {}
    assert cast(str, named.at) == f"tool:{CAPABILITY}"
