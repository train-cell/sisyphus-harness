"""Nothing that the judge says names the person at this computer. The words here are invented ones,
and one test asks for those of this computer without ever writing one down."""

from __future__ import annotations

import getpass
from pathlib import Path

import pytest
from harness_eval.core.finding import Finding
from harness_eval.core.person import SOMEBODY, hides, words_of_the_person

WORDS = {
    "/srv/people/m_perifani",
    "m_perifani",
    "Μαρία Περιφάνη",
    "Περιφάνη",
    "maria.p@example.com",
    "Marias-Mac.local",
    "Marias-Mac",
    "",
    "ab",
    "macbook-pro",
}


@pytest.mark.parametrize(
    ("said", "left"),
    [
        ("a file in /srv/people/m_perifani/notes/x.md", "a file in /(the person)/notes/x.md"),
        ("made by M_PERIFANI on marias-mac.local.", "made by (the person) on (the person)."),
        ("Μαρια ΠΕΡΙΦΑΝΗ wrote it", "(the person) wrote it"),
        ("the family Περιφάνη", "the family (the person)"),
        ("to maria.p@example.com, now", "to (the person), now"),
        # An accent that is a letter of its own, as macOS writes the names of files.
        ("/x/Μαρι\u0301α_Περιφα\u0301νη/y", "/x/(the person)/y"),
        ("m-perifani", "(the person)"),
        ("a macbook-pro says ab", "a macbook-pro says ab"),
        ("xm_perifanix is another word", "xm_perifanix is another word"),
        ("ά ǰ ΐ ﬃ İ stay as they are", "ά ǰ ΐ ﬃ İ stay as they are"),
    ],
)
def test_the_words_of_a_person_are_taken_out(said: str, left: str) -> None:
    assert hides(WORDS)(said) == left


def test_without_a_word_nothing_changes() -> None:
    assert hides(set())("a b") == "a b"


def test_the_words_come_from_this_computer(tmp_path: Path) -> None:
    hide = hides(words_of_the_person(tmp_path))
    # Only whether they are gone. The words themselves are nobody's business.
    is_gone = [word not in hide(f"in {word}/x") for word in (str(Path.home()), getpass.getuser())]
    assert is_gone == [True, True]


def test_every_text_of_the_answer_goes_through_it() -> None:
    found = Finding("ab" * 20, not_judged={"a.test.ts::is in /srv/people/m_perifani/x"})
    found.add("new_tests", ["a.test.ts::knows m_perifani: says no"])
    said = found.answer(hides(WORDS))
    assert "perifani" not in str(said)
    assert said["checks"][0]["detail"] == f"a.test.ts::knows {SOMEBODY}: says no"
