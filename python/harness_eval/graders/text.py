"""Greek and English text for answers: accents and case fold, numbers and paths stay exact.

The fold is the search fold of plan H7: NFD, drop combining marks, casefold, final sigma to sigma,
NFC. A fact made only of letters and spaces is matched folded. Any other fact (a number, a path,
an identifier, a question mark) is matched exactly, with a boundary around it.
"""

from __future__ import annotations

import re
import unicodedata


def fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text)
    kept = "".join(char for char in decomposed if not unicodedata.combining(char))
    return unicodedata.normalize("NFC", kept.casefold().replace("ς", "σ"))


def _is_word(fact: str) -> bool:
    return all(char == " " or unicodedata.category(char).startswith("L") for char in fact)


def fact_present(answer: str, fact: str) -> bool:
    if not fact:
        return False
    if _is_word(fact):
        return fold(fact) in fold(answer)
    text = unicodedata.normalize("NFC", fact)
    left = r"(?<![\w/.\-])" if text[0].isalnum() else ""
    right = r"(?![\w/\-]|\.\w)" if text[-1].isalnum() else ""
    pattern = left + re.escape(text) + right
    return re.search(pattern, unicodedata.normalize("NFC", answer)) is not None
