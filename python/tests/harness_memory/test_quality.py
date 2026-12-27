"""The search by words finds what people ask for in Greek as well as in English (plan §9.1, H7),
measured on two sets of twin questions: one that the rules were checked with, and one that they had
not seen."""

from __future__ import annotations

import re
import sqlite3
import tomllib
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_memory.search import Answer, Retriever
from harness_memory.search.measure import Quality, measure
from tests.harness_memory.memory_support import PROJECT, Lab

HERE = Path(__file__).parent


def _notes(name: str) -> list[dict[str, Any]]:
    notes: list[dict[str, Any]] = tomllib.loads((HERE / name).read_text("utf-8"))["note"]
    return notes


def _ask(lab: Lab) -> Callable[[str], Answer]:
    search = Retriever(lab.vault)
    return lambda query: search.search(PROJECT, query)


def _measured(lab: Lab, name: str, *, meaning: bool) -> dict[str, Quality]:
    notes = _notes(name)
    for language in ("el", "en"):
        for note in notes:
            path = f"10_episodic/{language}/{note['id']}-{language}.md"
            lab.file(path, f"title: {note['id']}\n", note[language])
    lab.file("10_episodic/hidden.md", "ai: false\n", " ".join(note["el"] for note in notes))
    return {
        language: measure(
            _ask(lab),
            [
                (question[language], f"note-{note['id']}-{language}")
                for note in notes
                for question in note["question"]
                if question.get("meaning", False) == meaning
            ],
            hidden=frozenset({"note-hidden"}),
        )
        for language in ("el", "en")
    }


@pytest.mark.parametrize("name", ["questions.toml", "held-out.toml"])
def test_greek_questions_are_answered_as_well_as_english_ones(lab: Lab, name: str) -> None:
    found = _measured(lab, name, meaning=False)
    for quality in found.values():
        assert quality.questions >= 20 and quality.leaks == 0
        assert quality.hit_at_5 >= 0.9 and quality.mrr >= 0.85, found
    assert found["el"].hit_at_5 >= found["en"].hit_at_5 - 0.05, found


@pytest.mark.parametrize("name", ["questions.toml", "held-out.toml"])
def test_words_alone_do_not_pretend_to_know_the_meaning(lab: Lab, name: str) -> None:
    found = _measured(lab, name, meaning=True)
    assert all(quality.hit_at_5 == 0.0 for quality in found.values())
    answer = _ask(lab)("όριο κόστους")
    assert answer.hits == [] and "no embedding model" in answer.remarks[0]


# A question with a file, a path or a name out of code.
CODE = re.compile(r"\w[._/:-]\w|[a-z][A-Z]|_")


def _plain(name: str) -> Callable[[str], Answer]:
    """The full-text index of the plan (Appendix A) without the rules of this program: SQLite takes
    the accents of Latin letters away, and knows no other form of a word."""
    index = sqlite3.connect(":memory:")
    form = "id UNINDEXED, body, tokenize='unicode61 remove_diacritics 2'"
    index.execute(f"CREATE VIRTUAL TABLE plain USING fts5({form})")
    notes = [
        (f"note-{note['id']}-{language}", note[language])
        for language in ("el", "en")
        for note in _notes(name)
    ]
    index.executemany("INSERT INTO plain VALUES (?, ?)", notes)

    def ask(query: str) -> Answer:
        words = " OR ".join(f'"{word}"' for word in re.findall(r"\w+", query))
        found = index.execute(
            "SELECT id FROM plain WHERE plain MATCH ? ORDER BY rank LIMIT 5", (words,)
        )
        return Answer([{"note_id": note_id} for (note_id,) in found], latency_ms=0.0)

    return ask


@pytest.mark.parametrize("name", ["questions.toml", "held-out.toml"])
def test_the_rules_find_more_in_greek_than_a_plain_index_and_no_less_in_english_or_code(
    lab: Lab, name: str
) -> None:
    after = _measured(lab, name, meaning=False)
    asked = {
        language: [
            (question[language], f"note-{note['id']}-{language}")
            for note in _notes(name)
            for question in note["question"]
            if not question.get("meaning", False)
        ]
        for language in ("el", "en")
    }
    before = {language: measure(_plain(name), asked[language]) for language in asked}
    for language in asked:
        print(name, language, before[language].hit_at_5, "->", after[language].hit_at_5)
    assert after["el"].hit_at_5 >= before["el"].hit_at_5 + 0.3
    assert after["en"].hit_at_5 >= before["en"].hit_at_5
    # Only a few questions of the two sets are about code, so this shows no loss there and no more.
    code = [one for of_language in asked.values() for one in of_language if CODE.search(one[0])]
    assert code
    in_code = [measure(ask, code).hit_at_5 for ask in (_plain(name), _ask(lab))]
    print(name, "code", len(code), in_code[0], "->", in_code[1])
    assert in_code[1] >= in_code[0]


def test_the_measure_counts_ranks_and_leaks() -> None:
    answers = {
        "a": ["1", "2"],
        "b": ["2", "1"],
        "c": ["3", "4", "5", "6", "7", "1"],
        "d": [],
    }

    def ask(query: str) -> Answer:
        return Answer([{"note_id": name} for name in answers[query]], latency_ms=2.0)

    quality = measure(ask, [(query, "1") for query in answers], hidden=frozenset({"2"}))
    assert quality.questions == 4 and quality.leaks == 2 and quality.median_ms == 2.0
    assert quality.hit_at_5 == 0.5
    assert quality.mrr == pytest.approx((1 + 1 / 2 + 1 / 6) / 4)
    assert measure(ask, []) == Quality(0, 0.0, 0.0, 0.0, 0)
