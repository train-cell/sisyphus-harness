"""What of an answer can be said aloud. Code, tables and long addresses cannot, so a word stands
there in their place. The text on the screen stays as it is."""

from __future__ import annotations

import re
from typing import Final

from harness_voice.language import Language, language_of

LETTERS: Final = 600
_WORDS: Final[dict[Language, dict[str, str]]] = {
    "el": {"code": "Ο κώδικας είναι στο κείμενο.", "table": "Ο πίνακας είναι στο κείμενο.",
           "link": "σύνδεσμος", "more": "Τα υπόλοιπα είναι στο κείμενο."},
    "en": {"code": "The code is in the text.", "table": "The table is in the text.",
           "link": "a link", "more": "The rest is in the text."},
}  # fmt: skip
_FENCE: Final = re.compile(r"^\s*(```|~~~)")
_LINK: Final = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_ADDRESS: Final = re.compile(r"\b(?:https?|ftp)://\S+|\bwww\.\S+")
_MARKS: Final = re.compile(r"^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+|[*_`]{1,3}|<[^>]{1,80}>")
_END: Final = re.compile(r"(?<=[.!?;·…])\s+")


def speakable(answer: str, most: int = LETTERS) -> tuple[str, Language]:
    """A short text for a voice, and its language."""
    plain: list[tuple[str, str]] = []
    is_code = False
    for line in answer.splitlines():
        if _FENCE.match(line):
            is_code = not is_code
            plain.append(("code", ""))
        elif is_code:
            continue
        elif line.strip().startswith("|") or re.fullmatch(r"\s*[|:\- ]{3,}\s*", line):
            plain.append(("table", ""))
        elif line.strip():
            plain.append(("text", line))
    language = language_of(" ".join(text for _, text in plain))
    words = _WORDS[language]
    said: list[str] = []
    for kind, text in plain:
        if kind != "text":
            if not said or said[-1] != words[kind]:
                said.append(words[kind])
            continue
        text = _ADDRESS.sub(words["link"], _LINK.sub(r"\1", text))
        text = " ".join(_MARKS.sub("", text).split())
        if any(letter.isalnum() for letter in text):
            said.append(text if text[-1] in ".!?;·…:," else f"{text}.")
    return _short(" ".join(said), most, words["more"]), language


def _short(text: str, most: int, more: str) -> str:
    """Whole sentences, up to `most` letters. One that is too long by itself is cut at a word."""
    if len(text) <= most:
        return text
    kept = ""
    for sentence in _END.split(text):
        if len(kept) + len(sentence) + 1 > most:
            break
        kept = f"{kept} {sentence}".strip()
    if not kept:
        kept = text[:most].rsplit(" ", 1)[0] + "…"
    return f"{kept} {more}"
