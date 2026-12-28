"""The words that belong to the person at this computer: who they are, what they work on, and what
they have asked to keep here.

The words stay in memory. Nothing that this program writes or says has one of them in it: a report
names the kind, the file and the line.
"""

from __future__ import annotations

import os
import pwd
import re
import subprocess
import sys
import tomllib
import unicodedata
from collections.abc import Collection, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from harness_dev.owner_words import (
    COMMON,
    FULL_NAME,
    GAP,
    SHORTEST,
    OwnerWords,
    fold,
    forms_of,
    skeleton,
)
from harness_eval.core.errors import CoreError
from harness_protocol.client import KernelClient
from scan_private import Policy

from harness_evolve.observe.record import Json
from harness_evolve.overlay.commits import Own
from harness_evolve.overlay.export.cases import (
    Spelled,
    as_typed,
    inside_of,
    is_a_person,
    of_a_person,
    of_words,
)
from harness_evolve.overlay.export.forms import (
    ALIKE,
    GLUED,
    SOUND,
    alike,
    parted,
    plain_of,
    sound,
    sound_of,
)
from harness_evolve.overlay.names import IDENTITY
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

MAIL, DOMAIN, COMPUTER, PROJECT, NOTE, LISTED = (
    "mail address",
    "mail domain",
    "computer name",
    "project name",
    "title of a note",
    "word of your list",
)
FILE: Final = "private-words.toml"
# A title of one or two words says nothing about anybody.
_TITLE_WORDS, _TITLE_LETTERS = 3, 15
_HEADER_BYTES: Final = 8192
_TITLE: Final = re.compile(r"^(?:title:|#)[ \t]*[\"']?(.+?)[\"']?[ \t]*$", re.MULTILINE)
_MOST_SESSIONS: Final = 500
# The kind that finds more comes first.
_FINDS_MORE: Final = (FULL_NAME, LISTED)
_GREEK: Final = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]")
# The name of an account can be a first name, and `MariaDB` belongs to nobody. A longer one with
# something right beside it is looked for as well.
_LONG_ACCOUNT: Final = 7
# So many letters of a word of the list are looked for in a file that is no text. Chance writes a
# shorter one into every picture.
SHORT: Final = 4
# Whoever has an address there shares the name with millions.
_OF_EVERYBODY: Final = re.compile(
    r"(?:g(?:oogle)?mail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton(?:mail)?|pm|gmx|aol"
    r"|fastmail|hey|duck|zoho|web|mail|yandex|qq|163|otenet|forthnet|hol|windowslive|tutanota)"
    r"\.[a-z]{2,3}(?:\.[a-z]{2})?|(?:.+\.)?(?:github|gitlab)\.com|(?:.+\.)?(?:local|localhost)"
)
# `4711+name@users.noreply.github.com`: what GitHub signs with, and the name is the account there.
_NO_REPLY: Final = re.compile(r"\d+\+([^@]+)@users\.noreply\.[\w.-]+")
# In German and in the languages of the north, for whoever does not have the letter.
_WITHOUT_DOTS: Final = str.maketrans(
    {"ä": "ae", "ö": "oe", "ü": "ue", "ø": "oe", "æ": "ae", "å": "aa", "ß": "ss"}
)

# Patterns, each with the kind of the word.
_Forms = Iterator[tuple[str, str]]


@dataclass(frozen=True, slots=True)
class Allowed:
    """Something that the person lets out, with the reason. `kind`: only this one, as it stands
    in a finding. Without it everything that breaks the rule."""

    rule: str
    path: str
    reason: str
    kind: str | None = None


@dataclass(frozen=True, slots=True)
class Listed:
    """What stands in the own file of the person."""

    words: tuple[str, ...] = ()
    allow: tuple[Allowed, ...] = ()


class _Patterns:
    """One pattern for all words of a kind, so that a long text is read once for each kind."""

    def __init__(self, found: Iterable[tuple[str, str]], *, is_loose: bool = False) -> None:
        forms: dict[str, dict[str, None]] = {}
        for form, kind in found:
            forms.setdefault(kind, {})[form] = None
        before, after = ("", "") if is_loose else (r"(?<![^\W_])", r"(?![^\W_])")
        self._all = tuple(
            (re.compile(rf"{before}(?:{'|'.join(some)}){after}"), kind)
            for kind, some in forms.items()
        )

    def hits(self, text: str) -> set[str]:
        return {kind for pattern, kind in self._all if pattern.search(text)}


class _Words:
    """The same words in the three ways in which a text can have them."""

    def __init__(self, words: Mapping[str, str]) -> None:
        self._written = _Patterns(_as_written(words))
        # How it sounds is for names. A sentence is looked for as it is written.
        names = {word: kind for word, kind in words.items() if kind != NOTE}
        self._heard = _Patterns(_as_heard(names))
        self._typed = _Patterns(_as_typed(names))
        # A long family name is one also in the middle of other letters: `karatzopoulosdev`.
        people = {word: kind for word, kind in names.items() if kind in _FINDS_MORE}
        self._inside = tuple(
            _Patterns(_inside(people, spelled, letters), is_loose=True)
            for spelled, letters in (
                (skeleton, re.escape),
                (sound, re.escape),
                (skeleton, as_typed),
            )
        )
        # Between two values of a program there is often nothing at all.
        self._loose = _Patterns(_in_data(names), is_loose=True)

    def written_in(self, plain: str) -> set[str]:
        return self._written.hits(plain) | self._inside[0].hits(plain)

    def spelled_in(self, text: str, plain: str) -> set[str]:
        # On a Latin keyboard there are no Greek letters, so these stay in the text.
        said, typed = sound_of(plain), text.casefold()
        found = self._heard.hits(said) | self._inside[1].hits(said)
        for reading in _read_otherwise(plain):
            heard = sound_of(reading)
            found |= self._heard.hits(heard) | self._inside[1].hits(heard)
        return found | self._typed.hits(typed) | self._inside[2].hits(typed)

    def loose_in(self, plain: str) -> set[str]:
        return self._loose.hits(plain)


@dataclass(slots=True)
class Person:
    """`words`: each with its kind. `known`: names of theirs that the public release has too.
    `read`: so many conversations, when there are older ones whose projects nobody has named."""

    words: dict[str, str]
    known: int = 0
    read: int | None = None
    _all: _Words = field(init=False)
    _whole: _Words = field(init=False)

    def __post_init__(self) -> None:
        self._all = _Words(self.words)
        whole = {word: kind for word, kind in self.words.items() if _is_whole(word, kind)}
        self._whole = _Words(whole)

    def in_text(self, text: str) -> Iterator[tuple[str, tuple[str, ...]]]:
        """The kinds of their words in it, each with how it was found."""
        plain = plain_of(text)
        found: dict[str, tuple[str, ...]] = dict.fromkeys(self._all.written_in(plain), ())
        for other in alike(text):
            for kind in self._all.written_in(plain_of(other)):
                found.setdefault(kind, (ALIKE,))
        for kind in self._all.spelled_in(text, plain):
            found.setdefault(kind, (SOUND,))
        if (seams := parted(text)) is not None:
            apart = plain_of(seams)
            for kind in self._whole.written_in(apart) | self._whole.spelled_in(seams, apart):
                found.setdefault(kind, (GLUED,))
        yield from found.items()

    @property
    def has_short(self) -> bool:
        return any(
            kind == LISTED and SHORT <= _letters_in(word) < SHORTEST
            for word, kind in self.words.items()
        )

    def written_in(self, text: str) -> set[str]:
        return self._all.written_in(plain_of(text))

    def is_in(self, text: str) -> set[str]:
        """Only as it is written: for the many wrong readings of a binary file."""
        plain = plain_of(text)
        return self._all.written_in(plain) | self._all.loose_in(plain)

    def in_data(self, text: str) -> set[str]:
        """In a file that is no text. A letter beside a name can be its length there, or the
        beginning of the next value."""
        return self._all.loose_in(plain_of(text))


# `ay` and `ae` are `αι` as well (`Ayvalioti`, `Michaelidou`), while `ay` is `αυ` too. `y` is `γ`
# before `ε` (`Karayeorgou`) and between two vowels (`Kaloyannis`), where `oy` would be `ου`.
_OTHERWISE: Final = tuple(
    (re.compile(old), new)
    for old, new in (
        ("ay", "ai"),
        ("ae", "ai"),
        ("ye", "ge"),
        ("(?<=o)y(?=[aio])", "gi"),
    )
)


# How older passports and other countries write what is `mp`, `nt`, `tz` and `ch` in one of today.
_TODAY: Final = tuple(
    (re.compile(old), new)
    for old, new in (
        ("mb", "mp"),
        ("nd", "nt"),
        ("d[jz]", "tz"),
        (r"(?<![^\W_])h(?=[aeiouyr])", "ch"),
    )
)
# `Gikas` and `Ghikas` can be `Γκίκας`, while `gi` alone is `γι`.
_HARD: Final = re.compile(r"(?<![^\W_])gh?(?=[ie])")


def _read_otherwise(plain: str) -> Iterator[str]:
    """What has two readings in a passport is looked for in both."""
    for old, new in _OTHERWISE:
        if (other := old.sub(new, plain)) != plain:
            yield other


def _as_written(words: Mapping[str, str]) -> _Forms:
    """In the letters of `skeleton`."""
    for word, kind in words.items():
        # What the public project finds of a person is found here too.
        yield from ((form, kind) for form in forms_of(word, kind))
        for reading in _readings(word, kind):
            yield from ((form, kind) for form in _cases(reading, kind, skeleton, re.escape))
        if kind == LISTED and _letters_in(word) < SHORTEST:
            yield re.escape(skeleton(word)), kind


def _as_heard(words: Mapping[str, str]) -> _Forms:
    """In the letters of `sound`."""
    for word, kind in words.items():
        for reading in _readings(word, kind):
            yield from ((form, kind) for form in forms_of(sound(reading), kind))
            yield from ((form, kind) for form in _cases(reading, kind, sound, re.escape))


def _readings(word: str, kind: str) -> Iterable[str]:
    """Git mostly has the own name in Latin letters, and a Greek text has it in every case. So a
    name is also looked for as a passport of today would write it (ELOT 743)."""
    if kind not in _FINDS_MORE:
        return (word,)
    plain = every = skeleton(word)
    for old, new in _OTHERWISE:
        every = old.sub(new, every)
    today = every
    for old, new in _TODAY:
        today = old.sub(new, today)
    hard = (_HARD.sub("gk", one) for one in (plain, today))
    return dict.fromkeys((word, *_read_otherwise(plain), every, today, *hard))


def _as_typed(words: Mapping[str, str]) -> _Forms:
    """On a Latin keyboard."""
    for word, kind in words.items():
        if kind in _FINDS_MORE:
            yield from ((form, kind) for form in _cases(word, kind, skeleton, as_typed))


def _inside(words: Mapping[str, str], spelled: Spelled, letters: Spelled) -> _Forms:
    for word, kind in words.items():
        if kind == FULL_NAME or is_a_person(word):
            yield from ((form, kind) for form in inside_of(word, spelled, letters))


def _in_data(words: Mapping[str, str]) -> _Forms:
    """In the letters of `skeleton`, and long enough to be no part of something else."""
    for word, kind in words.items():
        if _letters_in(word) >= _LONG_ACCOUNT:
            yield GAP.join(re.escape(one) for one in re.findall(r"[^\W_]+", skeleton(word))), kind
        if kind == FULL_NAME:
            yield from ((form, kind) for form in inside_of(word, least=SHORTEST))


def _is_whole(word: str, kind: str) -> bool:
    """It can have something right beside it, and is still no part of another word."""
    least = SHORTEST if kind in (FULL_NAME, LISTED, MAIL, PROJECT) else _LONG_ACCOUNT
    return kind != NOTE and _letters_in(word) >= least


def _cases(word: str, kind: str, spelled: Spelled, letters: Spelled) -> Iterator[str]:
    if _letters_in(word) < SHORTEST:
        return
    if kind == FULL_NAME or (kind == LISTED and is_a_person(word)):
        # Somebody else in the list, a customer for example, is mostly called by the family name.
        yield from of_a_person(word, spelled, letters, is_by_sound=spelled is sound)
    elif kind == LISTED or (kind == PROJECT and _GREEK.search(word)):
        yield from of_words(word, spelled, letters, is_by_sound=spelled is sound)


def _letters_in(word: str) -> int:
    return len(re.sub(r"[\W_]+", "", skeleton(word)))


def with_words(found: Mapping[str, str], more: Iterable[tuple[str, str]]) -> dict[str, str]:
    """A word that comes twice keeps the kind that finds more: whoever writes their own name into
    their list wants to have it looked for better, and not worse."""
    words = dict(found)
    for word, kind in more:
        if word not in words or _rank(kind) < _rank(words[word]):
            words[word] = kind
    return words


def _rank(kind: str) -> int:
    return _FINDS_MORE.index(kind) if kind in _FINDS_MORE else len(_FINDS_MORE)


def at_home(place: Path) -> str:
    """The home folder of a person is mostly called like them, and an answer is soon pasted."""
    home = Path.home()
    return f"~/{place.relative_to(home)}" if place.is_relative_to(home) else str(place)


def listed(app_home: Path) -> Listed:
    """The file is written by hand, so a name in it that nobody knows is refused: whoever writes
    `word` for `words` would believe that something is looked for."""
    place = app_home / "config" / FILE
    try:
        said: dict[str, Any] = tomllib.loads(place.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return Listed()
    except (OSError, ValueError) as problem:
        raise Refused("ERR_INVALID_WORDS", at_home(place), str(problem)) from None
    if strange := set(said) - {"version", "words", "allow"}:
        raise Refused("ERR_INVALID_WORDS", at_home(place), ", ".join(sorted(strange)))
    words, allow = said.get("words", []), said.get("allow", [])
    try:
        if said["version"] != 1 or not all(isinstance(one, str) and one.strip() for one in words):
            raise ValueError('version = 1 and words = ["…"]')
        lets = tuple(Allowed(**one) for one in allow)
        if not all(
            isinstance(text, str) and text.strip()
            for one in lets
            for text in (one.rule, one.path, one.reason, "all" if one.kind is None else one.kind)
        ):
            raise ValueError("[[allow]] has rule, path and reason, and can have kind")
    except (KeyError, TypeError, ValueError) as problem:
        raise Refused("ERR_INVALID_WORDS", at_home(place), str(problem)) from None
    return Listed(tuple(words), lets)


def person(
    system: KernelClient,
    app_home: Path,
    checkout: Path,
    base: str,
    own: Iterable[Own],
    policy: Policy,
    words: Collection[str],
    *,
    is_public: bool = True,
) -> Person:
    """From this computer, from git, from the kernel and from their own list. `is_public`: others
    have the base too."""
    found = dict(OwnerWords.from_machine(policy.placeholder_users).words)
    nobody = {fold(name) for name in (*COMMON, *policy.placeholder_users)}

    def add(word: str | None, kind: str) -> None:
        cleaned = " ".join((word or "").split())
        if len(cleaned) >= SHORTEST and fold(cleaned) not in nobody:
            found.update(with_words(found, [(cleaned, kind)]))
        small = unicodedata.normalize("NFC", cleaned).lower()
        if (plain := small.translate(_WITHOUT_DOTS)) != small:
            add(plain, kind)
        if account := _NO_REPLY.fullmatch(cleaned):
            add(account[1], kind)

    add(pwd.getpwuid(os.getuid()).pw_gecos.split(",")[0], FULL_NAME)
    for name in _computer_names():
        add(name, COMPUTER)
    for name, mail in _signs(checkout, [one.commit for one in own]):
        add(name, FULL_NAME)
        add(mail, MAIL)
        add(mail.split("@")[0], MAIL)
    public = dict[str, str]()
    sessions = system.call("ledger.session_list", {"limit": _MOST_SESSIONS})["sessions"]
    # The site of a company or of a family is as private as the address below it.
    mails = [word for word, kind in found.items() if kind == MAIL and "@" in word]
    theirs = [
        (one, DOMAIN)
        for one in sorted({mail.rpartition("@")[2].casefold() for mail in mails})
        if not _OF_EVERYBODY.fullmatch(one) and not policy.mail_allowed(one)
    ]
    for word, kind in (*theirs, *_projects(sessions, checkout), *_titles(app_home)):
        if len(word) >= SHORTEST and fold(word) not in nobody and word not in found:
            public.setdefault(word, kind)
    # What stands in the public release already is no secret, and a project can be called like a
    # folder of it. This is not asked for a name: an example with it says nothing about the person.
    known = _in_release(checkout, base, public) if is_public else set[str]()
    more = [(word, kind) for word, kind in public.items() if word not in known]
    found = with_words(found, [*more, *((" ".join(word.split()), LISTED) for word in words)])
    # The kernel has no second page, so older ones can only be named as missing.
    is_cut = len(sessions) >= _MOST_SESSIONS
    return Person(found, len(known), len(sessions) if is_cut else None)


def _computer_names() -> Iterator[str]:
    """macOS makes one of these out of the name of the person."""
    if sys.platform != "darwin":
        return
    for name in ("ComputerName", "LocalHostName"):
        done = subprocess.run(
            ["/usr/sbin/scutil", "--get", name], capture_output=True, text=True, check=False
        )
        if done.returncode == 0:
            yield done.stdout.strip()


def _signs(checkout: Path, commits: list[str]) -> Iterator[tuple[str, str]]:
    """With what git signs here, and who has made the own commits."""
    git = quiet(checkout)

    def setting(key: str) -> str:
        # The settings of the person count here, and `quiet` reads none of them.
        done = subprocess.run(
            ["git", "-C", str(checkout), "config", "--get", key],
            capture_output=True, text=True, check=False,
        )  # fmt: skip
        return done.stdout.strip() if done.returncode == 0 else ""

    yield setting("user.name"), setting("user.email")
    ours = (IDENTITY["GIT_AUTHOR_NAME"], IDENTITY["GIT_AUTHOR_EMAIL"])
    for commit in commits:
        form = "--format=%an%x00%ae%x00%cn%x00%ce"
        said = git.line("show", "-s", "--encoding=UTF-8", form, commit).split("\0")
        for sign in ((said[0], said[1]), (said[2], said[3])):
            if sign != ours:
                yield sign


def _projects(sessions: Iterable[Json], checkout: Path) -> Iterator[tuple[str, str]]:
    """The folders in which the harness has worked: the name of each, and the way to it."""
    roots = {one[name] for one in sessions for name in ("repo_root", "worktree_path")}
    home = Path.home()
    for root in sorted(root for root in roots if root and Path(root) != checkout):
        place = Path(root)
        yield place.name, PROJECT
        if place.is_relative_to(home) and len(place.relative_to(home).parts) > 1:
            yield str(place.relative_to(home)), PROJECT


def _titles(app_home: Path) -> Iterator[tuple[str, str]]:
    """Also of a note that is hidden from every model: it is only looked for, and never said."""
    for folder, _, names in os.walk(app_home / "memory"):
        for name in names:
            if not name.endswith(".md"):
                continue
            try:
                with (Path(folder) / name).open("rb") as file:
                    head = file.read(_HEADER_BYTES).decode("utf-8", "replace")
            except OSError:
                continue  # intentionally ignored: it went away just now
            for title in _TITLE.findall(head)[:2]:
                if len(title.split()) >= _TITLE_WORDS and len(title) >= _TITLE_LETTERS:
                    yield title, NOTE


def _in_release(checkout: Path, base: str, words: Collection[str]) -> set[str]:
    if not words:
        return set()
    # Not as words of the command: everybody at this computer can read those of every program.
    given = "".join(f"{word}\n" for word in words).encode()
    try:
        ways = ("-I", "-h", "-o", "-i", "-w", "-F", "-f", "-")
        said = quiet(checkout).ask("grep", *ways, base, given=given)
    except CoreError:
        return set()  # intentionally ignored: git says it with an error when it finds none
    there = {fold(line) for line in said.decode("utf-8", "replace").splitlines()}
    return {word for word in words if fold(word) in there}
