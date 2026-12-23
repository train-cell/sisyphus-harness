"""Greek folding of the search (plan H7)."""

import unicodedata

import pytest
from harness_eval.graders.text import fold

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
