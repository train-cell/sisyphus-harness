"""Tidying the notes of a project when nobody works (plan §9.1, H7).

Two confirmed notes that say nearly the same become one proposal, and what several dated notes say
becomes a proposal for a fact. A proposal is a new claim that waits for the person, and names what
it would replace or where it comes from. Nothing is changed or deleted here, and what the person
pinned is not looked at. Two notes that differ in a number, in a "not" or in a word that stands in
the place of another one do not say the same: they are shown to the person as a contradiction and
never merged.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Final

from harness_memory.curator import alike
from harness_memory.curator.shelf import Problem
from harness_memory.curator.words import Words
from harness_memory.errors import MemoryFailure
from harness_memory.vault import Claim, Vault, times
from harness_memory.vault.index import Caller, Json
from harness_memory.vault.note import YES, Note

ORIGIN: Final = "curator_job"
# From this share of common words on, two notes are about the same thing, and two sentences are the
# same one. Notes are short, so their words are compared and not their rows of words.
NOTES_ALIKE: Final = 0.5
SENTENCES_ALIKE: Final = 0.75
# From here on two sentences speak of the same thing, whatever they say about it.
SAME_THING: Final = 0.5
# A shorter sentence says too little to be a fact.
WORDS_OF_A_FACT: Final = 4
# The person decides about each proposal, so there are never many at once.
PROPOSALS: Final = 5
WAITING: Final = 20
# How often the work looks up to see whether somebody needs the machine.
LOOK_SECONDS: Final = 0.2
_TITLE_LETTERS: Final = 80
_END: Final = re.compile(r"(?<=[.!?;·…])\s+")
# Words that turn a sentence into its opposite, in the form in which the search reads words.
_TURNS: Final = frozenset(
    {
        *("not", "no", "never", "without", "before", "after", "on", "off", "true", "false", "yes"),
        *("enabled", "disabled", "always", "only", "δεν", "μη", "μην", "οχι", "ναι", "ποτε"),
        *("χωρισ", "πριν", "μετα", "παντα", "μονο"),
    }
)


@dataclass(slots=True)
class Consolidation:
    # Why nothing was done, or why it stopped before its end. "" when it came to its end.
    skipped: str = ""
    looked_at: int = 0
    # The IDs of the new claims, which wait for the person.
    proposed: list[str] = field(default_factory=list)
    # Pairs of notes that contradict each other.
    contradictions: list[list[str]] = field(default_factory=list)
    # Proposals that the vault did not take. `what` has the notes that they were made of.
    problems: list[Problem] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class _Sentence:
    note: Note
    text: str
    # The line or the block of code that it stands in, as it was written.
    place: str
    # The words that say something, without their order.
    marks: frozenset[str]
    # The numbers and the words that turn the meaning.
    turns: frozenset[str]
    # The forms of each of the other words. Only a sentence that was read closely has them: for all
    # sentences of a large vault they would be too much.
    forms: tuple[frozenset[str], ...] = ()


class _Needed(Exception):
    """Somebody needs the machine."""


class Consolidator:
    def __init__(self, vault: Vault, system: Caller) -> None:
        self._vault = vault
        self._system = system
        # The words of a large vault take a while, so each part of them asks first.
        self._words = Words(self)
        self._looked = 0.0

    def run(self, project: str) -> Consolidation:
        done = Consolidation()
        try:
            self._ask()
            waiting = len(self._vault.waiting(project))
            if waiting >= WAITING:
                done.skipped = f"{waiting} claims wait for a decision already"
                return done
            notes = []
            with self._vault.fresh():
                for _, note in self._vault.notes(project):
                    self._look()
                    notes.append(note)
            done.looked_at = len(notes)
            self._merge(notes, done)
            self._learn(notes, done)
        except _Needed as needed:
            done.skipped = str(needed)
        return done

    # When

    def _ask(self) -> None:
        """Ends the work when the machine is needed for something else."""
        self._looked = time.monotonic()
        machine = self._system.call("kernel.resource_status")["machine"]
        if machine["background_waits_for"]:
            raise _Needed(", ".join(machine["background_waits_for"]))

    def _look(self) -> None:
        if time.monotonic() - self._looked >= LOOK_SECONDS:
            self._ask()

    def call(self, method: str, params: Json | None = None, *, deadline_ms: int = 30_000) -> Any:
        self._look()
        return self._system.call(method, params, deadline_ms=deadline_ms)

    # What

    def _merge(self, notes: list[Note], done: Consolidation) -> None:
        for layer in ("semantic", "procedural"):
            ours = [note for note in notes if note.layer == layer and not _is_pinned(note)]
            words = self._words.of([f"{note.title}\n{note.body}" for note in ours])
            used: set[str] = set()
            marks = [frozenset(word.text for word in text if not word.is_filler) for text in words]
            for pair in alike.pairs(marks, NOTES_ALIKE, self._look):
                self._look()
                if len(done.proposed) >= PROPOSALS:
                    return
                both = [ours[pair.one], ours[pair.other]]
                if used & {note.note_id for note in both} or not all(map(self._counts, both)):
                    continue
                if both[0].draft()["valid_to"] != both[1].draft()["valid_to"]:
                    # One of them ends earlier, and what is made of both would hide that.
                    continue
                used |= {note.note_id for note in both}
                older, newer = sorted(both, key=lambda note: (note.one("valid_from"), note.note_id))
                merged = self._merged(older, newer)
                if merged is None:
                    done.contradictions.append([older.note_id, newer.note_id])
                else:
                    self._propose(merged, done)

    def _counts(self, note: Note) -> bool:
        """Whether the kernel has it as confirmed and as valid now."""
        stored = self._vault.index.note(note.note_id)
        now = times.text_of(datetime.now(UTC))
        return (
            stored is not None
            and not stored["probation"]
            and stored["valid_from"] <= now
            and (not stored.get("valid_to") or stored["valid_to"] > now)
        )

    def _merged(self, older: Note, newer: Note) -> Claim | None:
        """The newer note, with the lines that only the older one has. None when they contradict
        each other."""
        there, here = (self._sentences([note], closely=True) for note in (older, newer))
        titles = self._read([(note, note.title, "") for note in (older, newer)], closely=True)
        # What both of them say is no contradiction, whatever else is near it.
        news = [titles[1]]
        for it in here:
            self._look()
            if not any(_is_same(one, it) for one in there):
                news.append(it)
        only_there: dict[str, None] = {}
        for one in [titles[0], *there]:
            self._look()
            if any(_is_same(one, it) and not _is_more(one, it) for it in here):
                continue
            if any(_contradict(one, it) for it in news):
                return None
            if one.place:
                only_there[one.place] = None
        return Claim(
            project=newer.project,
            layer=newer.layer,
            title=newer.title,
            body="\n".join([newer.body.strip("\n"), *only_there]),
            about=newer.one("about") or older.one("about"),
            tags=tuple(dict.fromkeys([*newer.many("tags"), *older.many("tags")])),
            origin=ORIGIN,
            evidence=tuple(dict.fromkeys([*newer.many("evidence"), *older.many("evidence")])),
            replaces=(newer.note_id, older.note_id),
            valid_to=newer.one("valid_to"),
        )

    def _learn(self, notes: list[Note], done: Consolidation) -> None:
        """What dated notes of different conversations say again and again."""
        facts = [note for note in notes if note.layer in ("semantic", "procedural")]
        dated = [note for note in notes if note.layer == "episodic"]
        known = self._sentences(facts)
        said = [it for it in self._sentences(dated) if len(it.marks) >= WORDS_OF_A_FACT]
        used: set[int] = set()
        for pair in alike.pairs([it.marks for it in said], SENTENCES_ALIKE, self._look):
            self._look()
            if len(done.proposed) >= PROPOSALS:
                return
            pair_of = one, other = said[pair.one], said[pair.other]
            if used & {pair.one, pair.other} or not _are_apart(one.note, other.note):
                continue
            if one.turns != other.turns or one.note.one("valid_to") or other.note.one("valid_to"):
                continue
            one, other = self._read([(it.note, it.text, it.place) for it in pair_of], closely=True)
            if _is_replaced(one, other):
                continue
            used |= {pair.one, pair.other}
            if any(_is_same(one, it) or _is_same(other, it) for it in known):
                continue
            if not (self._counts(one.note) and self._counts(other.note)):
                continue
            newer = max(one, other, key=lambda it: (it.note.one("valid_from"), it.note.note_id))
            claim = Claim(
                project=newer.note.project,
                layer="semantic",
                title=newer.text[:_TITLE_LETTERS],
                body=newer.text,
                origin=ORIGIN,
                derived_from=tuple(sorted({one.note.note_id, other.note.note_id})),
            )
            self._propose(claim, done)

    def _sentences(self, notes: list[Note], *, closely: bool = False) -> list[_Sentence]:
        return self._read(
            [
                (note, text, place)
                for note in notes
                for place in _places(note.body)
                for text in _split(place)
            ],
            closely=closely,
        )

    def _read(
        self, found: list[tuple[Note, str, str]], *, closely: bool = False
    ) -> list[_Sentence]:
        read = []
        texts = self._words.of([text for _, text, _ in found])
        for (note, text, place), words in zip(found, texts, strict=True):
            turns = frozenset(word.text for word in words if _turns(word.text))
            marks = frozenset(word.text for word in words if not word.is_filler)
            forms = {
                word.text: word.forms for word in words if closely and word.text in marks - turns
            }
            read.append(_Sentence(note, text, place, marks, turns, tuple(forms.values())))
        return read

    def _propose(self, claim: Claim, done: Consolidation) -> None:
        """A claim that is there already, also a refused one, is not proposed again. One that the
        vault does not take (it got too long, or somebody edits the notes now) keeps nobody else
        waiting."""
        try:
            kept = self._vault.remember(claim)
        except MemoryFailure as failure:
            made_of = ", ".join(claim.replaces or claim.derived_from)
            done.problems.append(Problem(made_of, failure.code, failure.message))
            return
        if kept.is_new:
            done.proposed.append(str(kept.note["note_id"]))


def _is_pinned(note: Note) -> bool:
    return note.one("pinned").casefold() in YES


def _are_apart(one: Note, other: Note) -> bool:
    """Two notes of the same conversation are one observation."""
    if one.note_id == other.note_id:
        return False
    sessions = set(one.many("sessions")) & set(other.many("sessions"))
    return not sessions and one.one("valid_from") != other.one("valid_from")


def _places(body: str) -> list[str]:
    """The lines of a note that say something. A block of code stays in one piece."""
    places: list[str] = []
    block: list[str] | None = None
    for line in body.splitlines():
        is_fence = line.lstrip().startswith("```")
        if block is not None:
            block.append(line)
            if is_fence:
                places.append("\n".join(block))
                block = None
        elif is_fence:
            block = [line]
        elif line.strip() and not line.startswith("#"):
            places.append(line.rstrip())
    return places if block is None else [*places, "\n".join(block)]


def _split(place: str) -> list[str]:
    if place.lstrip().startswith("```"):
        return [place]
    return [text for text in _END.split(place.strip().lstrip("-*").strip()) if text]


def _share(one: frozenset[str], other: frozenset[str]) -> float:
    both = len(one & other)
    return both / (len(one) + len(other) - both) if both else 0.0


def _is_more(one: _Sentence, other: _Sentence) -> bool:
    """Whether the first has a word that the other one lacks in every form."""
    return any(not forms & other.marks for forms in one.forms)


def _is_replaced(one: _Sentence, other: _Sentence) -> bool:
    """Whether each has a word that the other one lacks, so that one may stand for the other:
    "with Postgres" and "with MySQL". The first one was read closely."""
    known = frozenset[str]().union(*one.forms)
    return _is_more(one, other) and not other.marks - other.turns <= known


def _is_same(one: _Sentence, other: _Sentence) -> bool:
    if not one.marks or not other.marks:
        return one.text == other.text
    return (
        one.turns == other.turns
        and _share(one.marks, other.marks) >= SENTENCES_ALIKE
        and not _is_replaced(one, other)
    )


def _contradict(one: _Sentence, other: _Sentence) -> bool:
    """Whether they speak of the same thing and differ in a number, in a word that turns it, or in a
    word that stands in the place of another one."""
    about, other_about = one.marks - one.turns, other.marks - other.turns
    differs = one.turns != other.turns or _is_replaced(one, other)
    return differs and _share(about, other_about) >= SAME_THING


def _turns(word: str) -> bool:
    return word in _TURNS or any(letter.isdigit() for letter in word)
