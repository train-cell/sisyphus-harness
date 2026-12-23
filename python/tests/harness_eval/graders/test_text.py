"""Greek text rules for answers: accents and case fold, numbers and paths stay exact (plan H7)."""

import unicodedata

import pytest
from harness_eval.graders.text import fact_present, fold

PAIRS = [
    ("μνημη", "μνήμη"),
    ("ΜΝΉΜΗ", "μνήμη"),
    ("ΣΙΣΥΦΟΣ", "Σίσυφος"),
    ("Σισυφος", "Σίσυφος"),
    ("προιον", "προϊόν"),
    ("cafe", "café"),
    ("ΠΡΟΪΌΝ", "προϊόν"),
]


@pytest.mark.parametrize(("query", "document"), PAIRS)
def test_folding_joins_accent_and_case_variants(query: str, document: str) -> None:
    assert fold(query) == fold(document)


def test_decomposed_and_composed_forms_fold_the_same() -> None:
    composed = "μνήμη και café"
    decomposed = unicodedata.normalize("NFD", composed)
    assert fold(decomposed) == fold(composed)


def test_final_sigma_folds_to_plain_sigma() -> None:
    assert fold("ς") == fold("σ") == "σ"
    assert fold("ΟΔΟΣ") == "οδοσ"


def test_ambiguous_accent_pair_folds_together_but_stays_different_raw() -> None:
    tonos_on_first: str = "πότε"
    tonos_on_second: str = "ποτέ"
    assert fold(tonos_on_first) == fold(tonos_on_second) == "ποτε"
    assert tonos_on_first != tonos_on_second


def test_word_fact_matches_across_case_and_accents_in_greek_text() -> None:
    answer = "Η ΜΝΉΜΗ του συστήματος είναι στο φάκελο αρχείων."
    assert fact_present(answer, "μνημη")


def test_numbers_and_paths_are_exact() -> None:
    assert fact_present("Το όριο είναι 0,0825 ευρώ.", "0,0825")
    assert not fact_present("Το όριο είναι 0,08250 ευρώ.", "0,0825")
    assert not fact_present("Το όριο είναι 10,0825.", "0,0825")
    assert fact_present("Δες το `src/rates.py:42`.", "src/rates.py:42")
    assert not fact_present("Δες το `src/rates.py:421`.", "src/rates.py:42")
    assert not fact_present("Δες το src/Rates.py:42.", "src/rates.py:42")


def test_literal_identifiers_are_case_sensitive() -> None:
    assert fact_present("Η συνάρτηση `parse_date` διαβάζει τα δεδομένα.", "parse_date")
    assert not fact_present("Η συνάρτηση `Parse_Date` διαβάζει τα δεδομένα.", "parse_date")


def test_question_mark_and_greek_question_mark_are_literal() -> None:
    assert fact_present("Ποιο project εννοείς;", ";")
    assert fact_present("Ποιο project εννοείς?", "?")
    assert not fact_present("Ποιο project εννοείς.", "?")


def test_word_fact_is_not_matched_inside_a_longer_word_only_by_accident() -> None:
    # Folding is substring matching on words: the fact must still be present in the text.
    assert not fact_present("Ο κανόνας ισχύει.", "μνήμη")
