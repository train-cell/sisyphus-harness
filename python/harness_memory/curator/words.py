"""The words of texts, as the search of the harness reads them: Greek and English, without accents
and capitals, each with its other forms."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Final

from harness_memory.vault.index import Caller

# What goes into one call. The kernel takes more, but its answer has every word with its forms. That
# is up to thirty times the text, and an answer has at most 4 MiB.
TEXTS: Final = 1000
BYTES: Final = 64 * 1024


@dataclass(frozen=True, slots=True)
class Word:
    text: str
    # The word and everything that counts as the same.
    forms: frozenset[str]
    # An article or another word that says little.
    is_filler: bool


class Words:
    def __init__(self, system: Caller) -> None:
        self._system = system

    def of(self, texts: Sequence[str]) -> list[list[Word]]:
        """The words of each text, in the order of the text."""
        found: list[list[Word]] = [[] for _ in texts]
        for part in _parts(texts):
            answer = self._system.call(
                "tokenizer.tokenize_search", {"texts": [text for _, text in part]}
            )
            for (number, _), words in zip(part, answer["texts"], strict=True):
                found[number] += [
                    Word(
                        word["word"], frozenset([word["word"], *word["others"]]), word["is_filler"]
                    )
                    for word in words
                ]
        return found


def _parts(texts: Sequence[str]) -> Iterator[list[tuple[int, str]]]:
    """The texts with their numbers, as many as go into one call."""
    part: list[tuple[int, str]] = []
    size = 0
    for number, text in enumerate(texts):
        for piece in _pieces(text):
            length = len(piece.encode("utf-8", "replace"))
            if part and (len(part) == TEXTS or size + length > BYTES):
                yield part
                part, size = [], 0
            part.append((number, piece))
            size += length
    if part:
        yield part


def _pieces(text: str) -> Iterator[str]:
    """A long text in pieces that end where a word ends. A letter has at most four bytes."""
    most = BYTES // 4
    at = 0
    while len(text) - at > most:
        end = next((k for k in range(at + most, at, -1) if text[k].isspace()), at + most)
        yield text[at:end]
        at = end
    yield text[at:]
