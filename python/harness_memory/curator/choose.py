"""Which skill fits a request, in Greek and English, without a model.

A skill names phrases that call for it and phrases that speak of something else. A phrase fits when
all its words, in any of their forms, stand close together in the request. The more words the phrase
has, the more it says. When two skills fit equally well, none is chosen and both are named.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Final

from harness_memory.curator.catalog import Catalog
from harness_memory.curator.skill import Skill
from harness_memory.curator.words import Word, Words
from harness_memory.errors import MemoryFailure

# A request says what it wants at its start or at its end. A log may be in between.
HEAD_LETTERS: Final = 3000
TAIL_LETTERS: Final = 1000
# So many other words may stand between the words of a phrase.
SPREAD: Final = 4
# A skill without phrases has only its description. That is weaker, so more words have to fit. A
# request of two words has no more to say, so both of them count. One word alone is too little.
WORDS_OF_A_DESCRIPTION: Final = 3
SHORT_REQUEST: Final = 2
# A name after `/`, also in brackets, in quotes or before a comma. The start of a path is no name.
_NAMED: Final = re.compile(
    r"""(?<![^\s(\["'«“‘`])[/$]([\w.-]*\w)(?=[.,;:!?·…)\]"'»”’`]*(?:\s|\Z))"""
)


@dataclass(frozen=True, slots=True)
class Choice:
    # The ID of the skill, or "" for none.
    skill: str
    reason: str
    # Skills that fit as well or nearly as well, best first.
    others: list[str] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class _Fit:
    skill: Skill
    words: int
    phrase: str


class Chooser:
    """Knows the phrases of one catalog. It is made once and asked for each request."""

    def __init__(self, catalog: Catalog, words: Words) -> None:
        self._catalog = catalog
        self._words = words
        skills = [skill for skill in catalog.named() if not skill.only_by_name]
        phrases = [
            (skill, phrase, is_for)
            for skill in skills
            for group, is_for in ((skill.triggers, True), (skill.not_for, False))
            for phrase in group
        ]
        read = words.of([phrase for _, phrase, _ in phrases])
        self._phrases = [
            (skill, phrase, _content(found), is_for)
            for (skill, phrase, is_for), found in zip(phrases, read, strict=True)
        ]
        bare = [skill for skill in skills if not skill.triggers]
        described = words.of([f"{skill.name}. {skill.description}" for skill in bare])
        self._described = [
            (skill, _content(found)) for skill, found in zip(bare, described, strict=True)
        ]

    def choose(self, request: str) -> Choice:
        named = self._by_name(request)
        if named is not None:
            return named
        text = request
        if len(text) > HEAD_LETTERS + TAIL_LETTERS:
            text = f"{text[:HEAD_LETTERS]}\n{text[-TAIL_LETTERS:]}"
        said = self._words.of([text])[0]
        fits = self._fits(said) or self._by_description(said)
        if not fits:
            return Choice("", "no skill speaks of this")
        best = [fit for fit in fits if fit.words == fits[0].words]
        if len(best) > 1:
            return Choice(
                "", "more than one skill fits equally well", [fit.skill.id for fit in best]
            )
        return Choice(
            best[0].skill.id, f"the request says: {best[0].phrase}",
            [fit.skill.id for fit in fits[1:]],
        )  # fmt: skip

    def _by_name(self, request: str) -> Choice | None:
        """A person writes `/name` to have exactly this skill."""
        for asked in _NAMED.findall(request):
            try:
                return Choice(self._catalog.find(asked).id, f"the request names it: {asked}")
            except MemoryFailure as problem:
                # Anything may follow a slash. Only a name that we know is worth a word.
                if problem.code != "ERR_NOT_FOUND":
                    raise
        return None

    def _fits(self, said: list[Word]) -> list[_Fit]:
        places: dict[str, list[int]] = {}
        for place, word in enumerate(said):
            places.setdefault(word.text, []).append(place)
        best: dict[str, _Fit] = {}
        against: dict[str, int] = {}
        for skill, phrase, wanted, is_for in self._phrases:
            if not wanted or not _stands_in(wanted, places):
                continue
            if is_for and (skill.id not in best or best[skill.id].words < len(wanted)):
                best[skill.id] = _Fit(skill, len(wanted), phrase)
            elif not is_for:
                against[skill.id] = max(against.get(skill.id, 0), len(wanted))
        fits = [fit for fit in best.values() if fit.words > against.get(fit.skill.id, 0)]
        return sorted(fits, key=lambda fit: (-fit.words, fit.skill.id))

    def _by_description(self, said: list[Word]) -> list[_Fit]:
        texts = {word.text for word in _content(said)}
        fits = []
        for skill, described in self._described:
            common = {word.text for word in described if word.forms & texts}
            forms = frozenset().union(*(word.forms for word in described))
            is_all = len(texts) == SHORT_REQUEST and texts <= forms
            if is_all or len(common) >= WORDS_OF_A_DESCRIPTION:
                fits.append(_Fit(skill, len(common), " ".join(sorted(common))))
        return sorted(fits, key=lambda fit: (-fit.words, fit.skill.id))


def _content(words: list[Word]) -> list[Word]:
    """The words that say something. When none does, all of them count."""
    return [word for word in words if not word.is_filler] or words


def _stands_in(wanted: list[Word], places: dict[str, list[int]]) -> bool:
    """Whether every word of a phrase is there, all within a few words of each other."""
    where = [
        sorted(place for form in word.forms for place in places.get(form, ())) for word in wanted
    ]
    if not all(where):
        return False
    room = len(wanted) + SPREAD
    starts = {place for group in where for place in group}
    return any(
        all(any(start <= place < start + room for place in group) for group in where)
        for start in starts
    )
