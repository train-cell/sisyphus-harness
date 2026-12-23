"""The search fold of plan H7 for Greek and English text: accents, case and the final sigma do not
matter. The contract cases of the search use it."""

from __future__ import annotations

import unicodedata


def fold(text: str) -> str:
    """NFD, no combining marks, casefold, final sigma to sigma, NFC."""
    decomposed = unicodedata.normalize("NFD", text)
    kept = "".join(char for char in decomposed if not unicodedata.combining(char))
    return unicodedata.normalize("NFC", kept.casefold().replace("ς", "σ"))
