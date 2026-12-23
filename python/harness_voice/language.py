"""Greek or English, found from the text itself. A mixed sentence stays mixed."""

from __future__ import annotations

import unicodedata
from typing import Literal

type Language = Literal["el", "en"]


def language_of(text: str) -> Language:
    """The language of the speaker. Greek work talk is full of English terms and of whole commands,
    so one Greek word for three others is enough for Greek."""
    greek = latin = 0
    for word in text.split():
        letters = [letter for letter in word if letter.isalpha()]
        if not letters:
            continue
        if any("GREEK" in unicodedata.name(letter, "") for letter in letters):
            greek += 1
        else:
            latin += 1
    return "el" if greek and greek * 3 >= latin else "en"


def same_letters(text: str) -> str:
    """The text for a comparison: small letters without accents, in Greek and in English."""
    apart = unicodedata.normalize("NFD", text.casefold())
    return "".join(letter for letter in apart if not unicodedata.combining(letter))
