"""Looks for everything that may not leave: secrets, addresses, folders of a person, and the words
that belong to them. The rules and their exceptions are the ones of the public project itself
(`scripts/scan_private.py`), so what passes here passes there too.
"""

from __future__ import annotations

import posixpath
import re
from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field
from typing import Final

from harness_dev.owner_words import OwnerWords
from harness_dev.repo import decode_text
from scan_private import PRIVATE_FILE, Policy, findings_in, matches_glob

from harness_evolve.overlay.export.forms import (
    TWO_LINES,
    Form,
    alike,
    base64_in,
    forms_of,
    lines_of,
)
from harness_evolve.overlay.export.parts import Part, packed_or_picture, parts_of
from harness_evolve.overlay.export.person import Allowed, Person

UNREADABLE, OWNER, STORED = "unreadable", "owner-data", "stored-secret"
PLACE, PRIVATE_NAME, OUTSIDE = "place-of-a-picture", "private-file", "outside-link"
HIDDEN: Final = "•••"
_NOBODY: Final = OwnerWords({})
# Two lines next to each other can look like one of these by chance, as with a decorator.
_ONLY_ONE_LINE: Final = frozenset({"email", "phone"})
_GOES_ON: Final = re.compile(r"\+\d[\d\s().\-]*$|[^\s@]@\s*$")
_READABLE: Final = re.compile(r"[^\x00-\x1f\x7f-\x9f\ufffd]{5,}")
_ENCODINGS: Final = (
    ("utf-8", 0),
    ("cp1253", 0),
    ("utf-16-le", 0),
    ("utf-16-le", 1),
    ("utf-16-be", 0),
)
_MOST_ASKED: Final = 500_000


@dataclass(frozen=True, slots=True, order=True)
class Found:
    """`kind`: what it is, in words that do not have it in them. `how`: the ways that led to it."""

    path: str
    # 0: it is no text with lines.
    line: int
    rule: str
    kind: str
    how: tuple[str, ...] = ()
    # The reason, when the person lets it out.
    allowed: str | None = None


@dataclass(slots=True)
class Reader:
    policy: Policy
    person: Person
    allow: tuple[Allowed, ...]
    # The kernel takes every stored secret out of a text. Nobody else knows them.
    redact: Callable[[str], str]
    pictures: list[str] = field(default_factory=list)

    # ---------- what is looked at ----------

    def name(self, path: str) -> Iterator[Found]:
        shown = self.shown(path)
        for rule, kind, how in self._in(path, is_binary=False):
            yield from self._let(
                path, Found(shown, 0, rule, f"in the name of the file: {kind}", how)
            )
        if PRIVATE_FILE.search(path):
            yield from self._let(path, Found(shown, 0, PRIVATE_NAME, "a file that stays at home"))

    def link(self, path: str, target: str) -> Iterator[Found]:
        shown = self.shown(path)
        for rule, kind, how in self._in(target, is_binary=False):
            yield from self._let(path, Found(shown, 0, rule, f"in the link: {kind}", how))
        place = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
        if place.startswith(("/", "../")) or place == "..":
            yield from self._let(
                path, Found(shown, 0, OUTSIDE, "the link leads out of the project")
            )

    def file(self, path: str, data: bytes, before: bytes | None = None) -> Iterator[Found]:
        """`before`: the same file in the public release. A line that stands there is public."""
        was = decode_text(before) if before is not None else None
        for part in parts_of(data):
            if part.text is not None and not part.inside:
                yield from self.text(path, part.text, frozenset((was or "").splitlines()))
            else:
                yield from self._part(path, part)

    def text(
        self, path: str, text: str, public: Collection[str] = frozenset(), inside: str = ""
    ) -> Iterator[Found]:
        shown = self.shown(path) + inside
        every = text.splitlines()
        found: dict[tuple[int, str, str], tuple[str, ...]] = {}
        pairs: list[tuple[int, str, str, tuple[str, ...]]] = []
        asked: list[tuple[int, str]] = []
        for lines in lines_of(text):
            if public and all(line in public for line in every[lines.first - 1 : lines.last]):
                continue
            forms = list(forms_of(lines.text))
            is_one = not lines.is_guess
            if is_one:
                asked += [(lines.first, form.text) for form in forms]
                yield from self._files_in(path, lines.text, inside, lines.first)
            for rule, kind, how in self._of(forms, is_binary=False):
                if is_one:
                    found.setdefault((lines.first, rule, kind), how)
                elif rule not in _ONLY_ONE_LINE or _GOES_ON.search(every[lines.first - 1]):
                    pairs.append((lines.first, rule, kind, (TWO_LINES, *how)))
        for number, rule, kind, how in pairs:
            if not any((at, rule, kind) in found for at in (number, number + 1)):
                found[(number, rule, kind)] = how
        for number in self._stored(asked):
            found.setdefault((number, STORED, "a secret that you have stored"), ())
        for (number, rule, kind), how in found.items():
            yield from self._let(path, Found(shown, number, rule, kind, how))

    def shown(self, path: str) -> str:
        """The name of a file can have the word in it that is looked for."""
        names = [
            HIDDEN if any(self._in(name, is_binary=False)) else name for name in path.split("/")
        ]
        whole = "/".join(names)
        return whole if HIDDEN in whole or not any(self._in(path, is_binary=False)) else HIDDEN

    # ---------- how ----------

    def _part(self, path: str, part: Part, way: str = "") -> Iterator[Found]:
        inside = way + "".join(f" › {self.shown(name)}" for name in part.inside)
        shown = self.shown(path) + inside
        if part.closed is not None:
            yield from self._let(path, Found(shown, 0, UNREADABLE, part.closed))
        if part.is_picture:
            self.pictures.append(shown)
        if part.has_place:
            yield from self._let(path, Found(shown, 0, PLACE, "where the picture was taken"))
        if part.text is not None:
            yield from self.text(path, part.text, inside=inside)
        if part.data is not None:
            yield from self._binary(path, shown, part.data)

    def _binary(self, path: str, shown: str, data: bytes) -> Iterator[Found]:
        """The readable pieces, in every encoding that a name can have in it."""
        found: dict[tuple[str, str], tuple[str, ...]] = {}
        pieces: set[str] = set()
        for encoding, start in _ENCODINGS:
            pieces.update(_READABLE.findall(data[start:].decode(encoding, "replace")))
        for piece in sorted(pieces):
            for rule, kind, how in self._in(piece, is_binary=True):
                found.setdefault((rule, kind), how)
        if any(self._stored([(0, piece) for piece in sorted(pieces)])):
            found[(STORED, "a secret that you have stored")] = ()
        for (rule, kind), how in found.items():
            yield from self._let(path, Found(shown, 0, rule, kind, how))

    def _files_in(self, path: str, line: str, inside: str, number: int) -> Iterator[Found]:
        """A picture in a page or a notebook stands there as base64."""
        for data in base64_in(line):
            if packed_or_picture(data):
                for part in parts_of(data):
                    yield from self._part(path, part, f"{inside}:{number} › (base64)")

    def _in(self, text: str, *, is_binary: bool) -> Iterator[tuple[str, str, tuple[str, ...]]]:
        yield from self._of(forms_of(text), is_binary=is_binary)

    def _of(
        self, forms: Iterable[Form], *, is_binary: bool
    ) -> Iterator[tuple[str, str, tuple[str, ...]]]:
        for form in forms:
            texts = [form.text, *(alike(form.text) if not form.text.isascii() else ())]
            for text in texts:
                for rule, hint in findings_in(text, self.policy, _NOBODY, is_binary):
                    yield rule, hint, form.how
            for kind, how in self.person.in_text(form.text):
                yield OWNER, f"your {kind}" if kind != "word of your list" else f"a {kind}", (
                    *form.how, *how,
                )  # fmt: skip

    def _stored(self, asked: list[tuple[int, str]]) -> Iterator[int]:
        """The lines with a stored secret. One question for many of them."""
        chunk: list[tuple[int, str]] = []
        size = 0
        for number, text in asked:
            plain = " ".join(text.splitlines())
            if size + len(plain) > _MOST_ASKED:
                yield from self._stored_in(chunk)
                chunk, size = [], 0
            if plain.strip():
                chunk.append((number, plain))
                size += len(plain)
        yield from self._stored_in(chunk)

    def _stored_in(self, chunk: list[tuple[int, str]]) -> Iterator[int]:
        if not chunk:
            return
        text = "\n".join(line for _, line in chunk)
        said = self.redact(text)
        if said == text:
            return
        others = said.split("\n")
        # One that goes over more lines leaves fewer of them. Then the first that differs counts.
        yield from [
            number for (number, line), other in zip(chunk, others, strict=False) if line != other
        ][: None if len(others) == len(chunk) else 1] or [chunk[0][0]]

    def _let(self, path: str, found: Found) -> Iterator[Found]:
        if any(found.rule == rule and matches_glob(path, to) for rule, to in self.policy.allow):
            return
        for one in self.allow:
            if one.rule == found.rule != STORED and matches_glob(path, one.path):
                yield Found(
                    found.path, found.line, found.rule, found.kind, found.how, one.reason.strip()
                )
                return
        yield found
