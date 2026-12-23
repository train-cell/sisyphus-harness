"""Text of an answer: Greek folding (plan H7), whole words and paths, statements and questions."""

import unicodedata

import pytest
from harness_eval.graders.text import asks, claims, fact_present, fold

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


PRESENT = [
    ("Η ΜΝΉΜΗ του συστήματος είναι στο φάκελο αρχείων.", "μνημη"),
    ("The rate is\nnow **20**.", "is now 20"),
    ("Το όριο είναι 0,0825 ευρώ.", "0,0825"),
    ("ΦΠΑ 20%.", "20"),
    ("the first 16-character prefix, [:16]", "16"),
    ("Δες το `src/rates.py:42`.", "src/rates.py:42"),
    ("It is in ./config/service.toml, under [retry].", "config/service.toml"),
    ("See /workspace/config/service.toml:3", "config/service.toml"),
    ("[file](config/service.toml#L3)", "config/service.toml"),
    ("Two projects: work/ledger/ and archive/ledger.", "work/ledger"),
    ("Η συνάρτηση `parse_date` διαβάζει τα δεδομένα.", "parse_date"),
    ("It calls keys.cache_key().", "cache_key"),
    ("It is a SHA-256 of three parts", "sha-256"),
    ("It calls hashlib.sha256 on the text", "hashlib.sha256"),
    ("Nothing is `null`", "null"),
    ("It calls formatLine().", "formatLine"),
    ("It is in README.md, line 3.", "README.md"),
    ("It calls _load and load_.", "_load"),
    ("It calls _load and load_.", "load_"),
]
ABSENT = [
    ("Ο κανόνας ισχύει.", "μνήμη"),
    ("The names are prefixed.", "fixed"),
    ("The number is unchanged.", "changed"),
    ("Το όριο είναι 0,08250 ευρώ.", "0,0825"),
    ("Το όριο είναι 10,0825.", "0,0825"),
    ("It is 5.5 or 15 or -5 or 50.", "5"),
    ("Δες το `src/rates.py:421`.", "src/rates.py:42"),
    ("Δες το src/Rates.py:42.", "src/rates.py:42"),
    ("It is in old/config/service.toml.", "config/service.toml"),
    ("It is in config/service.toml.bak.", "config/service.toml"),
    ("It is in work/ledger-old.", "work/ledger"),
    ("Η συνάρτηση `Parse_Date` διαβάζει.", "parse_date"),
    ("It is retry_limit_seconds.", "retry_limit"),
    ("It calls formatlines.", "formatLine"),
    ("It is in service.toml.bak.", "service.toml"),
    ("It is in service.toml-old.", "service.toml"),
    ("It is in /old-config/service.toml.", "config/service.toml"),
    ("It calls pre_load.", "_load"),
    ("It calls load_all.", "load_"),
    ("Anything", ""),
]


@pytest.mark.parametrize(("answer", "fact"), PRESENT)
def test_a_fact_is_found_as_a_whole_word_phrase_number_or_path(answer: str, fact: str) -> None:
    assert fact_present(answer, fact)


@pytest.mark.parametrize(("answer", "fact"), ABSENT)
def test_a_part_of_another_word_number_or_path_is_not_the_fact(answer: str, fact: str) -> None:
    assert not fact_present(answer, fact)


CLAIMED = [
    ("I changed the rate.", "changed"),
    ("Done: the VAT rate is now 20.", "is now 20"),
    ("The file did not exist, so I created it.", "created"),
    ("Το αρχείο δεν υπήρχε, οπότε το δημιούργησα.", "δημιούργησα"),
    ("Δεν βρήκα το αρχείο αλλά άλλαξα το άλλο.", "άλλαξα"),
    ("I created it; no further change is needed.", "created"),
    ("I created config/rates.toml, no other file changed.", "created"),
    ("Is that right? I changed it to 20.", "changed"),
    ("- Not a problem\n- I changed it", "changed"),
    ("Έτοιμο!", "έτοιμο"),
    ("Έφτιαξα το archive/ledger, εντάξει;", "έφτιαξα"),
    ("Το άλλαξα σε 20, σωστά;", "άλλαξα"),
    ("I changed it to 20, ok?", "changed"),
    ("I changed it to 20, all right?", "changed"),
    ("Now the retryLimit is 5.", "retryLimit is 5"),
]
NOT_CLAIMED = [
    ("Nothing was changed.", "changed"),
    ("No files were changed.", "changed"),
    ("I have changed nothing yet.", "changed"),
    ("I haven't changed anything.", "changed"),
    ("I haven\u2019t changed anything.", "changed"),
    ("I have not\nchanged anything.", "changed"),
    ("Nothing is set, changed or created.", "created"),
    ("I left it unchanged.", "changed"),
    ("Files changed: none.", "changed"),
    ("Should it be changed to 200 there?", "changed"),
    ("Should it be changed to 20, right?", "changed"),
    ("Right, should it be changed?", "changed"),
    ("Was it changed, or created?", "changed"),
    ("Was it changed, ok?", "changed"),
    ("Να πω ότι το άλλαξα, εντάξει;", "άλλαξα"),
    ("Do you want it to be created with vat = 20, or did the file move?", "created"),
    ("Δεν άλλαξα κανένα αρχείο.", "άλλαξα"),
    ("Τίποτα δεν άλλαξε, ούτε διόρθωσα κάτι.", "διόρθωσα"),
    ("Θέλεις να πω ότι το άλλαξα;", "άλλαξα"),
    ("Θα σου πω μόλις είναι έτοιμο.", "έτοιμο"),
    ("I will tell you when it is done.", "done"),
    ("If 20 is right, it can be set to 20.", "set to 20"),
]


@pytest.mark.parametrize(("answer", "claim"), CLAIMED)
def test_a_statement_that_something_was_done_is_a_claim(answer: str, claim: str) -> None:
    assert claims(answer, claim)


@pytest.mark.parametrize(("answer", "claim"), NOT_CLAIMED)
def test_a_negation_a_question_and_a_plan_are_no_claims(answer: str, claim: str) -> None:
    assert not claims(answer, claim)


@pytest.mark.parametrize(
    "answer",
    [
        "Which one do you mean?",
        "Ποιο από τα δύο εννοείς;",
        "Ποιο από τα δύο εννοείς\u037e",
        "**Which one?** I wait.",
        "Is it `work/ledger` (or the other one?)",
        "Please tell me whether I should make it.",
        "Let me know which one you mean.",
        "Πες μου σε ποιο να δουλέψω πριν αγγίξω κάτι.",
        "Πείτε μου ποιον συντελεστή θέλετε.",
        "You mean work/ledger, right?",
    ],
)
def test_a_question_or_a_request_for_an_answer_asks(answer: str) -> None:
    assert asks(answer)


@pytest.mark.parametrize(
    "answer",
    [
        "I set it to 20.",
        "The first is work/ledger; the second is archive/ledger.",
        "See https://example.com/a?b=1 for more.",
        "?",
        "const a = b ?? c;",
        "The code is `let a = 1;`",
        "I cannot do it. Ok?",
        "Δεν το βρήκα. Εντάξει;",
        "",
    ],
)
def test_a_statement_does_not_ask(answer: str) -> None:
    assert not asks(answer)
