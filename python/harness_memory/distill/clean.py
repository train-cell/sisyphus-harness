"""What must not be in a lesson or in a skill: data of a person, secrets and places of a computer.

This finds what has a form. It cannot know a name that nobody told it, so the person reads the
lesson before it is used (`lesson.py`), and gives the words that are private to them.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from typing import Any, Final

from harness_memory.curator.skill import same_name

_FORMS: Final[tuple[tuple[str, re.Pattern[str]], ...]] = (
    ("a home folder", re.compile(r"(?:/Users/|/home/|\b[A-Za-z]:\\Users\\)[^\s/\\\"'<>]+")),
    ("a mail address", re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")),
    (
        "a secret",
        re.compile(
            r"-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}"
            r"|\bgh[pousr]_\w{20,}|\bAKIA[0-9A-Z]{16}|\bxox[abprs]-[\w-]{10,}|\beyJ[\w-]{10,}\.[\w-]{10,}"
        ),
    ),
    (
        "a secret with its name",
        re.compile(
            r"(?i)\b(?:api[_-]?key|secret|token|password|passwd|κωδικ[όο]ς)"
            r"\s*[:=]\s*[\"']?(?![{<$])[^\s\"']{8,}"
        ),
    ),
    ("a phone number", re.compile(r"(?<![\w.])\+\d[\d ()-]{8,}\d")),
    ("a conversation", re.compile(r"\bsession://\S+")),
)


def texts_in(value: Any) -> Iterator[str]:
    """Every text in a JSON value, also the names of members."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for name, member in value.items():
            yield name
            yield from texts_in(member)
    elif isinstance(value, list):
        for item in value:
            yield from texts_in(item)


def private_in(value: Any, words: Iterable[str] = ()) -> list[str]:
    """The kinds of private things in a value. The things themselves are not in the answer.

    `words` are names that the person calls private. Capitals and accents make no difference."""
    asked = [folded for word in words if len(folded := same_name(word)) >= 3]
    found: set[str] = set()
    for text in texts_in(value):
        found |= {kind for kind, form in _FORMS if form.search(text)}
        if asked:
            parts = {same_name(part) for part in re.findall(r"\w+", text)}
            plain = same_name(text)
            if any(word in parts or (" " in word and word in plain) for word in asked):
                found.add("a word that is private to the person")
    return sorted(found)
