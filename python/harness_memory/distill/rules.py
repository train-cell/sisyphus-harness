"""What a skill must be before any student sees it: a skill, short, without private things, and
without the answer. A text that has the answer would pass on its own example and teach nothing."""

from __future__ import annotations

import math
import re
from collections.abc import Iterable
from pathlib import Path
from typing import Final

from harness_memory.curator import skill as skills
from harness_memory.distill.clean import private_in
from harness_memory.distill.lesson import Lesson
from harness_memory.errors import MemoryFailure

TOKENS: Final = 3_000
# So many words and signs in a row that the teacher wrote are a copy and no coincidence.
ROW: Final = 12
# A shorter answer (`4`, `yes`) also stands in texts that do not give it away.
ANSWER_LETTERS: Final = 8
_WORD: Final = re.compile(r"\w+|[^\w\s]")
# From here on a sign has three bytes or more: the many accents of old Greek, Chinese, pictures.
_THREE_BYTES: Final = "\u0800"


def careful_count(text: str) -> int:
    """How many tokens a text has, for this work, which also runs without a kernel. It leans to the
    high side. Three letters or spaces of English are one token and a Greek letter is one. A digit
    or another sign can be a token of its own, and a rare sign can be one for each of its bytes."""
    plain = other = 0
    for letter in text:
        if letter.isascii() and (letter.isalpha() or letter.isspace()):
            plain += 1
        elif letter.isascii() or (letter.isalpha() and letter < _THREE_BYTES):
            other += 1
        else:
            other += len(letter.encode("utf-8", "replace"))
    return math.ceil(plain / 3) + other


def faults_of(
    folder: Path, lesson: Lesson, start: Iterable[str], private_words: Iterable[str]
) -> list[str]:
    """What is wrong with the skill in `folder`. `start` are the texts that the student has anyway:
    the task and the files of the start state. To repeat those gives nothing away."""
    files = sorted(str(path.relative_to(folder)) for path in folder.rglob("*"))
    if files != [skills.FILE]:
        return [f"a skill of this kind is only {skills.FILE}"]
    try:
        found = skills.read(folder.parent, folder.name, skill_id="skill.new", source="new")
    except MemoryFailure as problem:
        return [problem.message]
    text = (folder / skills.FILE).read_text(encoding="utf-8")
    faults = []
    if careful_count(text) > TOKENS:
        faults.append(f"it has more than {TOKENS} tokens")
    if not found.body.strip():
        faults.append("it has a header and no text")
    private = private_in(text, private_words)
    if private:
        faults.append(f"it has {', '.join(private)} in it")
    if gives_away(text, lesson, start):
        faults.append("it contains a part of the solution of the example")
    return faults


def gives_away(text: str, lesson: Lesson, start: Iterable[str]) -> bool:
    rows, start = _rows(text), tuple(start)
    known = set().union(*map(_rows, start))
    solution = set().union(*map(_rows, lesson.written), _rows(lesson.answer))
    if rows & (solution - known):
        return True
    whole = _plain(text)
    # A solution of one short line has no row, so it counts as a whole.
    short = {_plain(part) for part in (*lesson.written, lesson.answer) if not _rows(part)}
    given = [_plain(part) for part in start]
    return any(
        len(part) >= ANSWER_LETTERS and part in whole and not any(part in one for one in given)
        for part in short
    )


def _plain(text: str) -> str:
    return " ".join(_WORD.findall(text.casefold()))


def _rows(text: str) -> set[tuple[str, ...]]:
    words = _WORD.findall(text.casefold())
    return {tuple(words[at : at + ROW]) for at in range(len(words) - ROW + 1)}
