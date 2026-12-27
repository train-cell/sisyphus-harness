"""What must not be in a lesson or in a skill: data of a person, secrets and places of a computer.

This finds what has a form. It cannot know a name that nobody told it, so the person reads the
lesson before it is used (`lesson.py`), and gives the words that are private to them.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from typing import Any, Final

from harness_memory.curator.skill import same_name

_KEYS: Final = (
    r"-----BEGIN [A-Z ]*PRIVATE KEY|\bAGE-SECRET-KEY-1\w{20,}"
    r"|\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\b(?:gsk_|xai-)[A-Za-z0-9]{20,}"
    r"|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{20,}"
    r"|\b(?:AKIA|ASIA)[0-9A-Z]{16}|\bAIza[\w-]{30,}|\bGOCSPX-[\w-]{20,}"
    r"|\bxox[abeprs]-[\w-]{10,}|\bxapp-[\w-]{10,}|hooks\.slack\.com/services/\w+/\w+/\w+"
    r"|\bnpm_[A-Za-z0-9]{30,}|\bhf_[A-Za-z0-9]{30,}|\beyJ[\w-]{10,}\.[\w-]{10,}"
    # The bot of a messenger, a password in an address, and the head of a request.
    r"|(?<!\d)\d{8,10}:[A-Za-z0-9_-]{34,36}(?![\w-])"
    r"|\b[a-z][a-z0-9+.-]{1,20}://[^\s/:@\"'<>{}$]*:[^\s/@\"'<>{}$]{3,}@"
    r"|(?i:\bbearer\s+[\w.~+/=-]{16,})"
)
_FORMS: Final[tuple[tuple[str, re.Pattern[str]], ...]] = (
    (
        "a home folder",
        re.compile(
            r"(?:/|\\/)(?:Users|home)(?:/|\\/)[^\s/\\\"'<>]+|\b[A-Za-z]:\\{1,2}Users\\{1,2}[^\s/\\\"'<>]+"
            # Some tools name a folder after a whole path.
            r"|(?<![\w-])-Users-\w+"
        ),
    ),
    # From its first sign only. From each one a long text would take a minute.
    ("a mail address", re.compile(r"(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+")),
    ("a secret", re.compile(_KEYS)),
    (
        "a secret with its name",
        re.compile(
            r"(?i)(?:\b|_)(?:api[_-]?key|secret|token|password|passwd|κωδικ[όο]ς)"
            r"\s*[:=]\s*[\"']?(?![{<$])[^\s\"']{8,}"
        ),
    ),
    (
        "a phone number",
        re.compile(
            r"(?<![\w.])(?:\+|00)[1-9]\d{0,2}[\d ().-]{7,}\d"
            # A Greek number without its country. Landlines need gaps: every id would be one.
            r"|(?<![\w.+/-])(?:69\d[ -]?\d{3}[ -]?\d{4}|2[1-8]\d[ -]\d{3}[ -]?\d{4}"
            r"|2[1-8]\d\d[ -]\d{3}[ -]?\d{3})(?![\w-]|\.\d)"
        ),
    ),
    ("a conversation", re.compile(r"\bsession://\S+")),
)
# A name in Greek has another ending in every sentence. The rules of the search know more words,
# but they are in the kernel, and a lesson is read without it. Each group is one kind of noun.
_ENDINGS: Final = tuple(
    tuple(sorted(same_name(group).split(), key=len, reverse=True))
    for group in (
        "ος ου ο ε οι ων ους",
        "ας α ες ων αδες",
        "ης η ες ων ηδες",
        "ις ι ιδες",
        "ους ου",
    )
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

    `words` are names that the person calls private. Capitals, accents and the case of a Greek noun
    make no difference."""
    asked = [_name(folded) for word in words if len(folded := same_name(word)) >= 3]
    found: set[str] = set()
    for text in texts_in(value):
        found |= {kind for kind, form in _FORMS if form.search(text)}
        if any(name.search(same_name(text)) for name in asked):
            found.add("a word that is private to the person")
    return sorted(found)


def _name(folded: str) -> re.Pattern[str]:
    """The name as whole words, each of them in every case."""
    parts = [rf"(?:{'|'.join(map(re.escape, _cases(part)))})" for part in folded.split()]
    return re.compile(rf"(?<![^\W_]){r'\s+'.join(parts)}(?![^\W_])")


def _cases(word: str) -> list[str]:
    """The word and, when it is Greek and has an ending of a noun, the word in the other cases."""
    found = {word}
    for group in _ENDINGS:
        ending = next((end for end in group if word.endswith(end)), "")
        stem = word.removesuffix(ending)
        if ending and len(stem) >= 2:
            found |= {stem + other for other in group}
    return sorted(found)
