"""Looks for everything that may not leave: secrets, addresses, folders of a person, and the words
that belong to them. The rules and their exceptions are the ones of the public project itself
(`scripts/scan_private.py`), so what passes here passes there too.
"""

from __future__ import annotations

import posixpath
import re
from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import dataclass, field, replace
from pathlib import PurePosixPath
from typing import Final

from harness_dev.owner_words import OwnerWords
from harness_dev.private_rules import FICTIONAL_PHONE
from scan_private import PRIVATE_FILE, Policy, findings_in, matches_glob

from harness_evolve.overlay.export.forms import (
    GLUED,
    TWO_LINES,
    Form,
    Lines,
    Room,
    alike,
    base64_in,
    forms_of,
    hex_in,
    lines_of,
    readable,
)
from harness_evolve.overlay.export.parts import (
    DAMAGED,
    OLD,
    Part,
    must_be_opened,
    parts_of,
    texts_of,
)
from harness_evolve.overlay.export.person import LISTED, SHORT, Allowed, Person

UNREADABLE, OWNER, STORED = "unreadable", "owner-data", "stored-secret"
PLACE, PRIVATE_NAME, OUTSIDE = "place-of-a-picture", "private-file", "outside-link"
HIDDEN: Final = "•••"
_NOBODY: Final = OwnerWords({})
# Two lines next to each other can look like one of these by chance, as with a decorator.
_ONLY_ONE_LINE: Final = frozenset({"email", "phone"})
_GOES_ON: Final = re.compile(r"\+\d[\d\s().\-]*$|[^\s@]@\s*$")
_READABLE: Final = re.compile(r"[^\x00-\x1f\x7f-\x9f\ufffd]{5,}")
# Two bytes of a program are nearly always a letter of some writing. A name is in one of these.
_IN_16_BITS: Final = re.compile(r"[\x20-\x7e\xa0-\u05ff\u1e00-\u206f]{5,}")
# Four bytes for a letter: what `numpy` writes.
_IN_32_BITS: Final = (
    ("utf-32-le", re.compile(rb"(?:[^\x00][\x00-\x05\x1e\x1f]\x00\x00){5,}")),
    ("utf-32-be", re.compile(rb"(?:\x00\x00[\x00-\x05\x1e\x1f][^\x00]){5,}")),
)
_LETTERS: Final = re.compile(rf"[^\W\d_]{{{SHORT},}}")
_ONLY_GREEK: Final = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]+")
_OTHER_LETTER: Final = re.compile(r"[^\W\d_a-zA-Z]")
_16_BITS: Final = tuple((name, start) for name in ("utf-16-le", "utf-16-be") for start in (0, 1))
# In a file that is no text the rules for addresses and phones would find some by chance.
_SURE_MAIL: Final = re.compile(
    r"(?<![\w.+-])\w[\w.+-]{2,}@[a-zA-Z][\w-]{2,}(?:\.[\w-]+)*\.[a-z]{2,}"
)
_SURE_PHONE: Final = re.compile(r"(?<![+/])\+[1-9](?:[ ().-]{0,2}\d){9,13}(?![\w-]|\.\d)")
# Ways to write a Greek number that the rules of the project do not have.
_PHONE: Final = re.compile(
    r"(?<![\w.+/-])(?:69\d\d\.\d{3}\.\d{3}|69\d\.\d{3}\.\d{4}|2[1-8]\d[. ]\d{3}\.\d{4}"
    r"|2[1-8]\d[ -]\d{7}|2[1-8]\d\d[ -]\d{6}|2[1-8]\d\d[ .-]\d{3}[ .-]\d{3}"
    r"|\(2[1-8]\d{1,2}\) ?\d{3}[ .-]?\d{3,4}|69\d\d(?:[ .-]\d\d){3}(?![ .-]\d)"
    r"|2[1-8]\d/\d{7}|2[1-8]\d\d/\d{6})(?![\w/-]|\.\d)"
)
# Ten digits without a gap are mostly something else, but not behind one of these words. A day and
# an hour can have ten too.
_SAID_PHONE: Final = re.compile(
    r"(?:\btel|phone|mobile|\bfax|τηλ|\bκιν|viber|whatsapp|\bwa\.me)[^\d\n]{0,20}"
    r"(?!\d\d[./-](?:0?[1-9]|1[0-2])[./-](?:19|20)\d\d(?!\d))"
    r"((?:(?:00)?30[ ()./-]{0,2})?(?:2[1-8]|69)(?:[ ()./-]{0,2}\d){8})(?![\w-]|\.\d)",
    re.IGNORECASE,
)
_SEALED: Final = re.compile(r"-{5}BEGIN PGP MESSAGE-{5}|^\s*\$ANSIBLE_VAULT;")
# What a patch says before the packed bytes of a file that is no text.
_PACKED: Final = re.compile(r"^\s*GIT binary patch\s*$")
# `\\server\Users\name` and `\\wsl$\Ubuntu\home\name`, also in JSON.
_ANOTHER_HOME: Final = re.compile(r"(?i)\\{1,4}(?:Users|home)\\{1,4}([\w.-]+)")
# So many bytes in base64 are looked at like a file: the certificate of a person has their name.
_LIKE_A_FILE, _LARGE = 24, 2048
# In hexadecimal up to 64 of them are a checksum.
_NO_CHECKSUM: Final = 65
_MOST_AT_ONCE: Final = 200_000
_MOST_ASKED: Final = 500_000
# The kernel keeps no longer one. So much of two pieces is the same.
_LONGEST_SECRET: Final = 1 << 16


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
    # The path as the person can write it into their own list: `*` for what is hidden.
    fits: str = ""
    # The own commit with which it leaves. Empty: it is not in one alone.
    commit: str = ""


@dataclass(slots=True)
class Reader:
    policy: Policy
    person: Person
    allow: tuple[Allowed, ...]
    # The kernel takes every stored secret out of a text. Nobody else knows them.
    redact: Callable[[str], str]
    # Also recordings.
    pictures: list[str] = field(default_factory=list)
    _private: dict[str, bool] = field(default_factory=dict)

    # ---------- what is looked at ----------

    def name(self, path: str) -> Iterator[Found]:
        shown = self.shown(path)
        for rule, kind, how in self._any(path):
            yield from self._let(
                path, Found(shown, 0, rule, f"in the name of the file: {kind}", how)
            )
        if PRIVATE_FILE.search(path):
            yield from self._let(path, Found(shown, 0, PRIVATE_NAME, "a file that stays at home"))

    def link(self, path: str, target: str) -> Iterator[Found]:
        shown = self.shown(path)
        for rule, kind, how in self._any(target):
            yield from self._let(path, Found(shown, 0, rule, f"in the link: {kind}", how))
        place = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
        if place.startswith(("/", "../")) or place == "..":
            yield from self._let(
                path, Found(shown, 0, OUTSIDE, "the link leads out of the project")
            )

    def repository(self, path: str) -> Iterator[Found]:
        """A submodule: git keeps nothing of it here but the name of a commit."""
        yield from self._let(
            path, Found(self.shown(path), 0, UNREADABLE, "it is a repository of its own")
        )

    def message(self, patch: str, commit: str, head: str) -> Iterator[Found]:
        """What stands before the files in a patch. Nobody has the patch when something is found, so
        the person reads which commit of theirs it is. Their own list names that one too: the number
        of the patch would be another commit the next time."""
        about = f"in the message of the commit {commit}: "
        for one in self.text(f"commits/{commit}", head, about=about):
            yield replace(one, path=patch)

    def file(self, path: str, data: bytes, before: bytes | None = None) -> Iterator[Found]:
        """`before`: the same file in the public release. A line that stands there is public."""
        was = [] if before is None else texts_of(before)
        public = frozenset(line for text in was for line in text.splitlines())
        known = frozenset[str]() if before is None or was else frozenset(_all_pieces(before))
        for part in parts_of(data):
            if part.text is not None and not part.inside:
                yield from self.text(path, part.text, public)
            else:
                yield from self._part(path, part, known=known)

    def before(self, path: str, data: bytes) -> Iterator[Found]:
        """What a patch takes along of a file from before it, when nobody has said that it is
        public."""
        yield from self.name(path)
        for one in self.file(path, data):
            yield replace(one, kind=f"from before your changes: {one.kind}")

    def text(
        self,
        path: str,
        text: str,
        public: Collection[str] = frozenset(),
        inside: str = "",
        about: str = "",
    ) -> Iterator[Found]:
        shown = self.shown(path) + inside
        every = text.splitlines()
        found: dict[tuple[int, str, str], tuple[str, ...]] = {}
        pairs: list[tuple[int, str, str, tuple[str, ...]]] = []
        asked: list[tuple[int, str]] = []
        open_ones: dict[str, set[tuple[str, str]]] = {}
        blocks: dict[int, list[tuple[list[Found], bool]]] = {}
        for lines in lines_of(text):
            here = every[lines.first - 1 : lines.last]
            out_there = [line for line in here if line in public]
            if public and len(out_there) == len(here):
                continue
            forms = list(forms_of(lines.text))
            is_one = not lines.is_guess
            if is_one:
                asked += [(lines.first, form.text) for form in forms]
                ways = blocks.setdefault(lines.block or -lines.first, [])
                ways.append(self._files_in(path, lines, inside))
                if _SEALED.search(lines.text):
                    found[(lines.first, UNREADABLE, "it is an encrypted file")] = ()
                if _PACKED.search(lines.text):
                    found[(lines.first, UNREADABLE, "it is something packed or encrypted")] = ()
            # What a public line says for itself is not said by the new line beside it.
            for line in out_there if lines.is_guess else ():
                if line not in open_ones:
                    said = self._of(forms_of(line), is_binary=False)
                    open_ones[line] = {(rule, kind) for rule, kind, _ in said}
            for rule, kind, how in self._of(forms, is_binary=False):
                if lines.is_guess and any((rule, kind) in open_ones[line] for line in out_there):
                    continue
                if is_one:
                    found.setdefault((lines.first, rule, kind), how)
                elif rule not in _ONLY_ONE_LINE or _GOES_ON.search(every[lines.first - 1]):
                    pairs.append((lines.first, rule, kind, (TWO_LINES, *how)))
        for ways in blocks.values():
            yield from _of_the_whole(ways)
        for number, rule, kind, how in pairs:
            if not any((at, rule, kind) in found for at in (number, number + 1)):
                found[(number, rule, kind)] = how
        for number in self._stored(asked):
            found.setdefault((number, STORED, "a secret that you have stored"), ())
        for (number, rule, kind), how in found.items():
            yield from self._let(path, Found(shown, number, rule, about + kind, how))

    # ---------- what may be said ----------

    def shown(self, path: str) -> str:
        """The name of a file can have the word in it that is looked for."""
        names = [HIDDEN if self.is_private(name) else name for name in path.split("/")]
        whole = "/".join(names)
        return whole if HIDDEN in whole or not self.is_private(path) else HIDDEN

    def is_private(self, text: str) -> bool:
        if text not in self._private:
            self._private[text] = bool(text) and any(self._any(text))
        return self._private[text]

    def said(self, title: str) -> str:
        return HIDDEN if self.is_private(title) else title

    def told(self, message: str) -> str:
        """What another program says, without the words that nobody may read in it."""
        words = [HIDDEN if self.is_private(word) else word for word in message.split(" ")]
        whole = " ".join(words)
        return HIDDEN if self.is_private(whole.replace(HIDDEN, "")) else whole

    def _fits(self, path: str) -> str:
        """The path for the own list of the person. What is hidden there is open too."""
        names, shown = path.split("/"), self.shown(path).split("/")
        if len(names) != len(shown):
            names, shown = names[-1:], [HIDDEN]
        return "/".join(
            re.sub(r"([*?[])", r"[\1]", name) if name == said else f"*{self._ending(name)}"
            for name, said in zip(names, shown, strict=True)
        )

    def _ending(self, name: str) -> str:
        ending = PurePosixPath(name).suffix
        return "" if self.is_private(ending) else ending

    # ---------- how ----------

    def _part(
        self, path: str, part: Part, way: str = "", known: Collection[str] = frozenset()
    ) -> Iterator[Found]:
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
            yield from self._binary(path, shown, part.data, known)

    def _binary(
        self, path: str, shown: str, data: bytes, known: Collection[str] = frozenset()
    ) -> Iterator[Found]:
        """The readable pieces, in every encoding that a name can have in it."""
        sure = [piece for piece in _pieces(data) if piece not in known]
        forms = list(_forms_in(sure))
        found: dict[tuple[str, str], tuple[str, ...]] = {}
        for piece in sure:
            # Some rules want a value to be everything that stands on its line.
            if ":" in piece or "=" in piece:
                for rule, kind in findings_in(piece, self.policy, _NOBODY, binary=True):
                    found.setdefault((rule, kind), ())
        for rule, kind, how in self._of(forms, is_binary=True):
            found.setdefault((rule, kind), how)
        for text in _together(sure):
            for kind in self.person.in_data(text):
                found.setdefault((OWNER, _whose(kind)), (GLUED,))
        for text in _together(piece for piece in _old_pieces(data) if piece not in known):
            for kind in self.person.is_in(text):
                found.setdefault((OWNER, _whose(kind)), ())
        if self.person.has_short and any(
            LISTED in self.person.written_in(text) for text in _together(_short_ones(data))
        ):
            found.setdefault((OWNER, _whose(LISTED)), ())
        if self._has_stored(form.text for form in forms):
            found[(STORED, "a secret that you have stored")] = ()
        for (rule, kind), how in found.items():
            yield from self._let(path, Found(shown, 0, rule, kind, how))

    def _files_in(self, path: str, lines: Lines, inside: str) -> tuple[list[Found], bool]:
        """A picture in a page or a notebook stands there as base64, and so does a certificate. In a
        copy of a database and in RTF it is hexadecimal. And whether one of them goes over many
        lines and is whole."""
        is_one, is_whole = lines.first == lines.last, False
        found: list[Found] = []
        for name, least, every in (
            ("base64", _LIKE_A_FILE, base64_in),
            ("hex", _NO_CHECKSUM, hex_in),
        ):
            way, before = f"{inside}:{lines.first} › ({name})", b""
            for data in every(lines.text):
                # No file is so short, and the beginning of what was looked at just now is no other.
                if len(data) < _LIKE_A_FILE or before.startswith(data):
                    continue
                before, is_known = data, must_be_opened(data)
                is_text = readable(data) is not None
                # Many lines of checksums are nothing but chance too.
                is_large = len(data) >= _LARGE and not is_text and (is_one or name == "base64")
                if is_known or is_large:
                    parts = list(parts_of(data))
                    is_whole |= is_known and not is_one and not any(map(_is_damaged, parts))
                    for part in parts:
                        found += self._part(path, part, way)
                elif len(data) >= least and not is_text:
                    found += self._binary(path, self.shown(path) + way, data)
        return found, is_whole

    def _any(self, text: str) -> Iterator[tuple[str, str, tuple[str, ...]]]:
        forms = list(forms_of(text))
        yield from self._of(forms, is_binary=False)
        if self._has_stored(form.text for form in forms):
            yield STORED, "a secret that you have stored", ()

    def _of(
        self, forms: Iterable[Form], *, is_binary: bool
    ) -> Iterator[tuple[str, str, tuple[str, ...]]]:
        for form in forms:
            if form.is_cut:
                yield UNREADABLE, "it is written in too many ways", form.how
                continue
            texts = [form.text, *(alike(form.text) if not form.text.isascii() else ())]
            for text in texts:
                for rule, hint in findings_in(text, self.policy, _NOBODY, is_binary):
                    yield rule, hint, form.how
                for rule, hint in self._more_in(text, is_binary=is_binary):
                    yield rule, hint, form.how
            for kind, how in self.person.in_text(form.text):
                yield OWNER, _whose(kind), (*form.how, *how)

    def _more_in(self, text: str, *, is_binary: bool) -> Iterator[tuple[str, str]]:
        """What the rules of the project leave out, because they look at every commit."""
        if any(
            name.lower().rstrip(".") not in self.policy.placeholder_users
            for name in _ANOTHER_HOME.findall(text)
        ):
            yield "home-path", "path inside a person's home folder"
        if is_binary:
            for mail in _SURE_MAIL.findall(text):
                if not self.policy.mail_allowed(mail.partition("@")[2].lower()):
                    yield "email", "mail address outside the example domains"
        phones = _SURE_PHONE.findall(text) if is_binary else _PHONE.findall(text)
        for phone in phones if is_binary else [*phones, *_SAID_PHONE.findall(text)]:
            if not FICTIONAL_PHONE.fullmatch(re.sub(r"\D", "", phone)):
                yield "phone", "phone number that could be real"

    def _has_stored(self, texts: Iterable[str]) -> bool:
        """For what has no lines. The number of the first one is no zero, or it would say no."""
        return any(self._stored(list(enumerate(texts, start=1))))

    def _stored(self, asked: list[tuple[int, str]]) -> Iterator[int]:
        """The lines with a stored secret. One question for many of them."""
        chunk: list[tuple[int, str]] = []
        size = 0
        for number, text in asked:
            # Half of a letter can stand in a name that somebody has packed. Nobody can send it.
            plain = " ".join(text.splitlines()).encode("utf-8", "replace").decode("utf-8")
            if not plain.strip():
                continue
            for at in range(0, len(plain), _MOST_ASKED - _LONGEST_SECRET):
                piece = plain[at : at + _MOST_ASKED]
                if size + len(piece) > _MOST_ASKED:
                    yield from self._stored_in(chunk)
                    chunk, size = [], 0
                chunk.append((number, piece))
                size += len(piece)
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
        # The list of the project knows the names of its own people, and not those of this person.
        if found.rule not in (OWNER, STORED) and any(
            found.rule == rule and matches_glob(path, to) for rule, to in self.policy.allow
        ):
            return
        for one in self.allow:
            if (
                one.rule == found.rule != STORED
                and matches_glob(path, one.path)
                and (one.kind is None or found.kind.endswith(one.kind))
            ):
                yield replace(found, allowed=one.reason.strip())
                return
        yield replace(found, fits=self._fits(path))


def _is_damaged(part: Part) -> bool:
    return part.closed is not None and part.closed.startswith(DAMAGED)


def _of_the_whole(ways: list[tuple[list[Found], bool]]) -> Iterator[Found]:
    """Nobody can see which lines belong to a file in base64. One of them alone is a damaged file,
    and that says nothing when all of them together are a whole one."""
    is_there = any(is_whole for _, is_whole in ways)
    every = dict.fromkeys(one for found, _ in ways for one in found)
    yield from (one for one in every if not (is_there and one.kind.startswith(DAMAGED)))


def _whose(kind: str) -> str:
    return f"a {kind}" if kind == LISTED else f"your {kind}"


def _all_pieces(data: bytes) -> Iterator[str]:
    yield from _pieces(data)
    yield from _old_pieces(data)


def _pieces(data: bytes, least: int = 5) -> list[str]:
    plain, in_16_bits = (
        re.compile(one.pattern.replace("{5,}", f"{{{least},}}")) for one in (_READABLE, _IN_16_BITS)
    )
    found = dict.fromkeys(plain.findall(data.decode("utf-8", "replace")))
    for name, start in _16_BITS:
        text = data[start:].decode(name, "replace")
        found |= dict.fromkeys(in_16_bits.findall(text))
    for name, runs in _IN_32_BITS:
        found |= dict.fromkeys(run.decode(name, "replace") for run in runs.findall(data))
    return list(found)


def _short_ones(data: bytes) -> Iterator[str]:
    """Words of one alphabet alone. Out of all letters of the world chance makes every short one."""
    for piece in _pieces(data, SHORT):
        for word in _LETTERS.findall(piece):
            if word.isascii() or _ONLY_GREEK.fullmatch(word):
                yield word


def _old_pieces(data: bytes) -> list[str]:
    """Only the ones with other letters than the Latin ones. The others are the same in UTF-8."""
    return list(
        dict.fromkeys(
            piece
            for name in OLD
            for piece in _READABLE.findall(data.decode(name, "replace"))
            if _OTHER_LETTER.search(piece)
        )
    )


def _forms_in(pieces: list[str]) -> Iterator[Form]:
    """Of a binary file. By chance a piece has a sign in it that means something in one of the ways,
    and in a long text there is every one of them. So each piece is read in the forms that it has
    itself, and all that were found in the same way are looked at together."""
    yield from map(Form, _together(pieces))
    room = Room(sum(map(len, pieces)))
    changed: dict[tuple[str, ...], list[str]] = {}
    for piece in pieces:
        for form in forms_of(piece, room):
            if form.is_cut:
                yield form
            elif form.how:
                changed.setdefault(form.how, []).append(form.text)
    for how, texts in changed.items():
        yield from (Form(text, how) for text in _together(texts))


def _together(pieces: Iterable[str]) -> Iterator[str]:
    """Many short ones as a few long texts: each question costs more than its letters."""
    block, size = list[str](), 0
    for piece in pieces:
        if size + len(piece) > _MOST_AT_ONCE and block:
            yield "\n".join(block)
            block, size = [], 0
        block.append(piece)
        size += len(piece)
    if block:
        yield "\n".join(block)
