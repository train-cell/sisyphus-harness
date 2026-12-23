"""What of an answer can be said aloud. Code, tables and long addresses cannot, so a word stands
there in their place. The text on the screen stays as it is."""

from __future__ import annotations

import re
from collections.abc import Iterator
from typing import Final

from harness_voice.greek_numbers import in_words
from harness_voice.language import Language, language_of

LETTERS: Final = 600
_WORDS: Final[dict[Language, dict[str, str]]] = {
    "el": {"code": "Ο κώδικας είναι στο κείμενο.", "table": "Ο πίνακας είναι στο κείμενο.",
           "link": "σύνδεσμος", "more": "Τα υπόλοιπα είναι στο κείμενο."},
    "en": {"code": "The code is in the text.", "table": "The table is in the text.",
           "link": "a link", "more": "The rest is in the text."},
}  # fmt: skip
_FENCE: Final = re.compile(r"\s{0,3}(`{3,}|~{3,})(.*)")
_RULE: Final = re.compile(r"\s*([-*_])(?:\s*\1){2,}\s*")
_LINK: Final = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
_ADDRESS: Final = re.compile(r"\b(?:https?|ftp)://\S+|\bwww\.\S+")
_START: Final = re.compile(r"^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+")
# Only signs that are a form of writing. The ones in `2*3`, `my_name` and `a < b` have a meaning.
_TAG: Final = re.compile(r"</?[a-z][a-z0-9]*(?:\s+[a-z-]+=(?:\"[^\"]*\"|'[^']*'))*\s*/?>")
_STRONG: Final = re.compile(r"(?<![\w*_~])(\*{1,3}|_{1,3}|~~)(?=\S)(.+?)(?<=\S)\1(?![\w*_~])")
_END: Final = re.compile(r"(?<=[.!?;·…])\s+")


def _parts(answer: str) -> Iterator[tuple[str, str]]:
    """The lines of an answer with their kind. A block of code ends only at a fence like its own."""
    fence = ""
    for line in answer.splitlines():
        found = _FENCE.fullmatch(line)
        if fence:
            if found and found[1].startswith(fence) and not found[2].strip():
                fence = ""
        elif found and not (found[1][0] == "`" and "`" in found[2]):
            fence = found[1]
            yield "code", ""
        elif line.strip().startswith("|"):
            yield "table", ""
        elif line.strip() and not _RULE.fullmatch(line):
            yield "text", line


def _without_marks(line: str) -> str:
    line = _TAG.sub("", _START.sub("", line))
    # A strong word can stand in another one.
    for _ in range(3):
        line = _STRONG.sub(r"\2", line)
    return " ".join(line.replace("`", "").split())


def speakable(answer: str, most: int = LETTERS) -> tuple[str, Language]:
    """A short text for a voice, and its language. A Greek one has words in place of numbers."""
    plain = list(_parts(answer))
    language = language_of(" ".join(text for _, text in plain))
    words = _WORDS[language]
    said: list[str] = []
    for kind, text in plain:
        if kind != "text":
            if not said or said[-1] != words[kind]:
                said.append(words[kind])
            continue
        text = _without_marks(_ADDRESS.sub(words["link"], _LINK.sub(r"\1", text)))
        if any(letter.isalnum() for letter in text):
            said.append(text if text[-1] in ".!?;·…:," else f"{text}.")
    short = _short(" ".join(said), most, words["more"])
    return (in_words(short) if language == "el" else short), language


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
