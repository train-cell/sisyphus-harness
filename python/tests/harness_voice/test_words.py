"""Greek, English and both in one sentence; what of an answer is said aloud (§13, H9)."""

from __future__ import annotations

import pytest
from harness_voice.errors import TEXTS, VoiceFailure
from harness_voice.hearing import LocalServer, words_of
from harness_voice.language import language_of
from harness_voice.speakable import speakable


@pytest.mark.parametrize(
    ("text", "language"),
    [
        ("Φτιάξε το bug στο compaction και τρέξε tests", "el"),
        ("Fix the bug and run the tests", "en"),
        ("τρέξε pnpm vitest run", "el"),
        ("open the file Οδηγός.md please and read it aloud now", "en"),
        ("12 34", "en"), ("", "en"), ("ΝΑΙ", "el"),
    ],
)  # fmt: skip
def test_the_language_is_found_from_the_words(text: str, language: str) -> None:
    assert language_of(text) == language


def test_the_words_stay_as_they_were_heard() -> None:
    assert (
        words_of(" [μουσική] Τρέξε το  pnpm vitest\n (applause) τώρα ♪♪ ")
        == "Τρέξε το pnpm vitest τώρα"
    )
    for silent in ("", " ", "[BLANK_AUDIO]", "(σιωπή) ...", "♪"):
        with pytest.raises(VoiceFailure) as caught:
            words_of(silent)
        assert caught.value.code == "ERR_VOICE_SILENT"


def test_a_word_in_brackets_is_not_taken_out_of_a_request() -> None:
    # Without it the request says the contrary, and nobody would see that in the echo.
    for text in (
        "delete (not) the file", "σβήσε [όχι] όλα", "τρέξε main(args) τώρα", "print() το x",
        "(αν περάσουν τα τεστ) κάνε merge",
    ):  # fmt: skip
        assert words_of(text) == text
    assert words_of("[MUSIC] ναι (Applause) [ Σιωπή ]") == "ναι"
    # Alone it is what the program says about a sound without words.
    with pytest.raises(VoiceFailure):
        words_of("(dramatic music)")


def test_code_tables_and_addresses_are_not_said() -> None:
    answer = (
        "## Έτοιμο\n\nΔιόρθωσα το `compact.ts` και **πέρασαν** όλα τα τεστ.\n\n"
        "```ts\nconst a = 1;\n```\n```\nmore\n```\n| τεστ | ok |\n|---|---|\n| 12 | 12 |\n"
        "- Δες [το diff](https://example.org/d/1) ή https://example.org/x?y=1\n"
    )
    text, language = speakable(answer)
    assert language == "el"
    assert text == (
        "Έτοιμο. Διόρθωσα το compact.ts και πέρασαν όλα τα τεστ. Ο κώδικας είναι στο κείμενο. "
        "Ο πίνακας είναι στο κείμενο. Δες το diff ή σύνδεσμος."
    )
    assert speakable("```\nonly code\n```")[0] == "The code is in the text."
    assert speakable(" \n---\n")[0] == ""
    assert speakable("Ένα\n\n---\n\nδύο")[0] == "Ένα. δύο."


@pytest.mark.parametrize(
    ("answer", "said"),
    [
        ("Compare a < b and c > d.", "Compare a < b and c > d."),
        ("Use my_file_name and 2*x*3.", "Use my_file_name and 2*x*3."),
        ("**Done**, _really_, `x_y`, <br>~~old~~ ***new***", "Done, really, x_y, old new."),
        # Another kind of fence in it does not end the code, and neither does a shorter one.
        ("```sh\n~~~\nrm x\n```\nOk", "The code is in the text. Ok."),
        ("````md\n```\nrm x\n```\n````\nOk", "The code is in the text. Ok."),
        ("Text\n```\nnot closed", "Text. The code is in the text."),
    ],
)
def test_signs_that_carry_a_meaning_stay(answer: str, said: str) -> None:
    assert speakable(answer) == (said, "en")


def test_a_long_answer_is_cut_at_a_sentence() -> None:
    text, _ = speakable("Η πρώτη πρόταση είναι εδώ. " * 60, most=200)
    assert text.endswith("Η πρώτη πρόταση είναι εδώ. Τα υπόλοιπα είναι στο κείμενο.")
    assert len(text) < 240
    long, _ = speakable("λέξη" * 100 + " " + "λέξη" * 100, most=420)
    assert long.endswith("… Τα υπόλοιπα είναι στο κείμενο.")


def test_every_failure_has_a_text_in_both_languages() -> None:
    for code, (greek, english) in TEXTS.items():
        assert language_of(greek) == "el", code
        assert language_of(english) == "en", code


@pytest.mark.parametrize(
    "url",
    ["https://127.0.0.1:9000", "http://example.org:80", "http://localhost:9000", "http://127.0.0.1",
     "http://user@127.0.0.1:9000", "http://127.0.0.1.example.org:80", "file:///x"],
)  # fmt: skip
def test_a_server_is_only_one_on_this_machine(url: str) -> None:
    with pytest.raises(VoiceFailure):
        LocalServer(url, "m")
