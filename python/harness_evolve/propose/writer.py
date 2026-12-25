"""A model that writes the text of a change, when the fixed rules have nothing left (§10.1, J3).

It writes one line of a rule or the steps of a skill, and nothing else. Where the text goes, what
the part may do and what is tried with it are not asked of it. Its answer is data: a text that does
not fit is refused and never repaired.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import asdict, dataclass
from typing import Final, NamedTuple, Protocol

from harness_memory.distill.author import CommandAuthor, Written
from harness_memory.distill.clean import private_in

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import AT_HAND
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import LINE_LETTERS, Draft, say, with_line, with_text
from harness_evolve.propose.part import RULE, SKILL, Part

UNFIT: Final = "ERR_TEXT_UNFIT"
STEPS_LETTERS: Final = 8_000
# Above our own section at the end of a skill, which the learning writes (`withSection` in
# `packages/runtime/src/learning/draft.ts`).
SECTIONS: Final = ("## Learned from corrections", "## Τι έμαθα από διορθώσεις")
_ADDRESS: Final = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#\"'`<>()\[\]{}|\\,;]*")
_HEADER: Final = re.compile(r"\A(---\n.*?\n---\n)", re.DOTALL)
_STEPS: Final = (
    "Write other steps for the skill {name}.",
    "Γράψε άλλα βήματα για το skill {name}.",
)


@dataclass(frozen=True, slots=True)
class Model:
    """One exact model. Another version of it is another one."""

    provider_id: str
    model_id: str
    version: str
    quantization: str | None = None

    def named(self) -> Json:
        return asdict(self)


@dataclass(frozen=True, slots=True)
class Wish:
    """What the model is asked for. It holds codes and the text of now, and no word of a person."""

    # `line`: one line of a rule. `steps`: the text of a skill below its header.
    wanted: str
    language: str
    cause: str
    # A tool of the harness. Any other name could be a text that somebody has made up.
    at: str | None
    now: str
    # What was tried for this case, and how it ended. Why the owner said no are their words.
    tried: tuple[tuple[str, str], ...]
    letters: int


class Writer(Protocol):
    @property
    def model(self) -> Model: ...

    @property
    def most_usd(self) -> float | None:
        """The most that one answer can cost. None: nobody knows, and then the kernel asks it only
        when the owner lets work go on without a price."""
        ...

    def write(self, wish: Wish) -> Written: ...


class CommandWriter:
    """A program that reads the wish as JSON and answers `{"text": …, "tokens": …, "cost_usd":
    …}`."""

    def __init__(
        self,
        command: list[str],
        model: Model,
        *,
        most_usd: float | None = None,
        seconds: float = 600.0,
    ) -> None:
        self._author = CommandAuthor(command, seconds=seconds)
        self._model = model
        self._most_usd = most_usd

    @property
    def model(self) -> Model:
        return self._model

    @property
    def most_usd(self) -> float | None:
        return self._most_usd

    def write(self, wish: Wish) -> Written:
        return self._author.ask(asdict(wish))


def wish_for(case: Case, part: Part, tried: tuple[tuple[str, str], ...]) -> Wish:
    is_skill = part.kind == SKILL
    return Wish(
        wanted="steps" if is_skill else "line",
        language=case.language or "en",
        cause=case.cause,
        at=case.at if case.at in AT_HAND else None,
        now=_split(part.text).steps if is_skill else part.text,
        tried=tried,
        letters=STEPS_LETTERS if is_skill else LINE_LETTERS,
    )


def draft_from(case: Case, part: Part, text: str) -> Draft:
    """The change with the text of the model. The header of a skill is not given to it, so it can
    change neither its name nor its rights."""
    if found := private_in(text):
        raise EvolveFailure(UNFIT, f"the text of the model has {', '.join(found)} in it")
    if not all(map(_is_ours, text)):
        raise EvolveFailure(UNFIT, "wanted was a text in Greek or Latin letters")
    if set(_ADDRESS.findall(text)) - set(_ADDRESS.findall(part.text)):
        raise EvolveFailure(UNFIT, "the text of the model has an address that the part has not")
    if part.kind == RULE:
        line = text.strip().removeprefix("- ").strip()
        if not line or len(line) > LINE_LETTERS or not line.isprintable():
            raise EvolveFailure(UNFIT, f"wanted was one line of at most {LINE_LETTERS} letters")
        return with_line(case, part, line)
    steps = text.strip()
    is_text = all(letter.isprintable() or letter == "\n" for letter in steps)
    if not steps or len(steps) > STEPS_LETTERS or not is_text or steps.startswith("---"):
        raise EvolveFailure(UNFIT, f"wanted were steps of at most {STEPS_LETTERS} letters")
    if any(line.strip() in SECTIONS for line in steps.splitlines()):
        raise EvolveFailure(UNFIT, "only the learning writes what corrections have taught")
    now = _split(part.text)
    if not now.head:
        raise EvolveFailure(UNFIT, f"{part.artifact_id} has no header to keep")
    name = part.artifact_id.removeprefix("skill.")
    text = f"{now.head}\n{steps}\n{now.lessons}"
    return with_text(part, text, say(_STEPS, case.language).format(name=name))


def _is_ours(letter: str) -> bool:
    """The harness speaks Greek and English. Every sign that is no letter is allowed here."""
    return not letter.isalpha() or unicodedata.name(letter, "").startswith(("GREEK", "LATIN"))


class _Skill(NamedTuple):
    # The header with its fences.
    head: str
    steps: str
    # What a person has taught, with its heading. A model neither gets it nor changes it.
    lessons: str


def _split(text: str) -> _Skill:
    found = _HEADER.match(text)
    head, rest = (found[1], text[found.end() :]) if found else ("", text)
    at = max(rest.rfind(f"\n{heading}\n") for heading in SECTIONS)
    return _Skill(head, rest, "") if at < 0 else _Skill(head, rest[:at], rest[at:])
