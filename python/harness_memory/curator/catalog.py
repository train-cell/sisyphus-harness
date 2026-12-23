"""The skills that can be used now: which of them the AI is told about, within a fixed number of
tokens, and how one is found by its name.

The AI gets one line for each skill. The text of a skill goes to it only when the skill is used.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from difflib import get_close_matches
from typing import Final

from harness_memory.curator.shelf import INSTALLED, Problem, Shelf
from harness_memory.curator.skill import Skill, same_name
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Json

# §7.2: the whole catalog, whatever the number of skills is.
TOKENS: Final = 1500
LINE_LETTERS: Final = 220
# From here on a sign has three bytes or more: the many accents of old Greek, Chinese, pictures.
_THREE_BYTES: Final = "\u0800"
HEAD: Final = "Skills. Before you use one, read its text by its name.\n"

type Count = Callable[[str], int]


def careful_count(text: str) -> int:
    """An estimate that leans to the high side, for as long as the kernel has no counter for the
    model. Three letters or spaces of English are one token and a Greek letter is one. A digit or
    another sign can be a token of its own, and a rare sign can be one for each of its bytes."""
    plain = other = 0
    for letter in text:
        if letter.isascii() and (letter.isalpha() or letter.isspace()):
            plain += 1
        elif letter.isascii() or (letter.isalpha() and letter < _THREE_BYTES):
            other += 1
        else:
            other += len(letter.encode("utf-8", "replace"))
    return math.ceil(plain / 3) + other


@dataclass(frozen=True, slots=True)
class Listing:
    """What goes into the prompt."""

    text: str
    tokens: int
    # The skills that it names, and how many it could not.
    shown: list[str]
    left: int


class Catalog:
    """`accounts` are the accounts of the skills by their ID (`OrganMetrics`), and `put_away` the
    IDs that the store has in its archive."""

    def __init__(
        self, shelf: Shelf, accounts: dict[str, Json], put_away: Iterable[str] = ()
    ) -> None:
        self._accounts = accounts
        self._put_away = {*put_away}
        self.problems = list(shelf.problems)
        self.skills: list[Skill] = []
        for skill in _without_copies(shelf.skills):
            state = self._account(skill, "state")
            # What the store has in use is in use, whatever the account said yesterday.
            if state == "disabled" or (state == "archived" and skill.source != INSTALLED):
                self._put_away.add(skill.id)
            else:
                self.skills.append(skill)
        self._by_name: dict[str, list[Skill]] = {}
        by_id = {skill.id: skill for skill in self.skills}
        for skill in self.skills:
            other = by_id.get(skill.name, skill)
            if other is not skill:
                # Whoever asks for this name gets the skill that has it as its ID.
                self.problems.append(
                    Problem(skill.name, "ERR_SKILL_AMBIGUOUS", _both([other, skill]))
                )
                continue
            self._by_name.setdefault(same_name(skill.name), []).append(skill)
        for twins in self._by_name.values():
            if len(twins) > 1:
                self.problems.append(Problem(twins[0].name, "ERR_SKILL_AMBIGUOUS", _both(twins)))

    def _account(self, skill: Skill, member: str) -> Json | str | int | None:
        found: Json | str | int | None = self._accounts.get(skill.id, {}).get(member)
        return found

    def named(self) -> list[Skill]:
        """The skills whose name leads to exactly one of them."""
        alone = {twins[0].id for twins in self._by_name.values() if len(twins) == 1}
        return [skill for skill in self.skills if skill.id in alone]

    def find(self, asked: str) -> Skill:
        """The skill with this ID or exactly this name. Nothing is guessed."""
        for skill in self.skills:
            if skill.id == asked:
                return skill
        found = self._by_name.get(same_name(asked), [])
        if len(found) > 1:
            raise MemoryFailure("ERR_SKILL_AMBIGUOUS", _both(found))
        if found and found[0].name == asked:
            return found[0]
        for skill_id in (asked, f"skill.{asked}"):
            if skill_id in self._put_away:
                raise MemoryFailure(
                    "ERR_SKILL_AWAY", f"{skill_id} was put away; restore it to use it again"
                )
        close = [found[0].name] if found else get_close_matches(asked, self._names(), n=3)
        hint = f"; there is {', '.join(close)}" if close else ""
        raise MemoryFailure("ERR_NOT_FOUND", f"there is no skill {asked!r:.80}{hint}")

    def _names(self) -> list[str]:
        return [skill.name for skill in self.named()]

    def offered(self) -> list[Skill]:
        """The skills that the AI is told about, the most needed first: what is pinned, then what is
        used most. One that nobody used for a while can still be found and named."""
        offered = [
            skill
            for skill in self.named()
            if not skill.only_by_name and self._account(skill, "state") != "stale"
        ]
        return sorted(
            offered,
            key=lambda skill: (
                self._account(skill, "pinned") is not True,
                -int(self._accounts.get(skill.id, {}).get("invocations_30d", 0)),
                skill.name,
            ),
        )

    def listing(self, count: Count = careful_count, most: int = TOKENS) -> Listing:
        """As many skills as fit. Everything together is counted, with the line about the rest."""
        skills = self.offered()
        low, high = 0, len(skills)
        if count(self._text(skills, high)) <= most:
            low = high
        # The largest number of lines that fits.
        while low < high:
            middle = (low + high + 1) // 2
            if count(self._text(skills, middle)) <= most:
                low = middle
            else:
                high = middle - 1
        while low > 0 and count(self._text(skills, low)) > most:
            low -= 1
        text = self._text(skills, low) if low else ""
        return Listing(
            text=text,
            tokens=count(text) if text else 0,
            shown=[skill.name for skill in skills[:low]],
            left=len(self.named()) - low,
        )

    def _text(self, skills: list[Skill], number: int) -> str:
        left = len(self.named()) - number
        more = f"- {left} more: look for them by words.\n" if left else ""
        return HEAD + "".join(_line(skill) for skill in skills[:number]) + more


def _line(skill: Skill) -> str:
    room = LINE_LETTERS - len(skill.name)
    text = skill.description
    if len(text) > room:
        text = text[: room + 1].rsplit(" ", 1)[0][:room] + "…"
    return f"- {skill.name}: {text}\n"


def _without_copies(skills: list[Skill]) -> list[Skill]:
    """The same file at two places is one skill."""
    seen: set[tuple[str, str]] = set()
    kept = []
    for skill in skills:
        key = (skill.name, skill.sha256)
        if key not in seen:
            seen.add(key)
            kept.append(skill)
    return kept


def _both(skills: list[Skill]) -> str:
    places = "; ".join(f"{skill.id} ({skill.source}, {skill.folder})" for skill in skills)
    return f"more than one skill has this name: {places}. Use the ID of the one you mean"
