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
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from harness_dev.owner_words import COMMON, FULL_NAME, SHORTEST, OwnerWords, fold, skeleton
from harness_eval.core.errors import CoreError
from harness_protocol.client import KernelClient
from scan_private import Policy

from harness_evolve.overlay.commits import Own
from harness_evolve.overlay.export.forms import ALIKE, SOUND, alike, sound
from harness_evolve.overlay.names import IDENTITY
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

MAIL, COMPUTER, PROJECT, NOTE, LISTED = (
    "mail address",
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


@dataclass(frozen=True, slots=True)
class Allowed:
    """Something that the person lets out, with the reason."""

    rule: str
    path: str
    reason: str


@dataclass(frozen=True, slots=True)
class Listed:
    """What stands in the own file of the person."""

    words: tuple[str, ...] = ()
    allow: tuple[Allowed, ...] = ()


@dataclass(slots=True)
class Person:
    """`words`: each with its kind. `known`: names of theirs that the public release has too."""

    words: dict[str, str]
    known: int = 0
    _plain: OwnerWords = field(init=False)
    _heard: OwnerWords = field(init=False)
    _short: tuple[tuple[re.Pattern[str], str], ...] = field(init=False)

    def __post_init__(self) -> None:
        self._plain = OwnerWords(self.words)
        # How it sounds is for names. A sentence is looked for as it is written.
        names = {word: kind for word, kind in self.words.items() if kind != NOTE}
        self._heard = OwnerWords({sound(word): kind for word, kind in names.items()})
        self._short = tuple(
            (re.compile(rf"(?<![^\W_]){re.escape(skeleton(word))}(?![^\W_])"), kind)
            for word, kind in self.words.items()
            if kind == LISTED and len(re.sub(r"[\W_]+", "", skeleton(word))) < SHORTEST
        )

    def in_text(self, text: str) -> Iterator[tuple[str, tuple[str, ...]]]:
        """The kinds of their words in it, each with how it was found."""
        found: dict[str, tuple[str, ...]] = dict.fromkeys(self._hits(text), ())
        for other in alike(text):
            for kind in self._hits(other):
                found.setdefault(kind, (ALIKE,))
        for kind in self._heard.hits(sound(text)):
            found.setdefault(kind, (SOUND,))
        yield from found.items()

    def _hits(self, text: str) -> set[str]:
        kinds = self._plain.hits(text)
        if self._short:
            plain = skeleton(text)
            kinds |= {kind for pattern, kind in self._short if pattern.search(plain)}
        return kinds


def listed(app_home: Path) -> Listed:
    """The file is written by hand, so a name in it that nobody knows is refused: whoever writes
    `word` for `words` would believe that something is looked for."""
    place = app_home / "config" / FILE
    try:
        said: dict[str, Any] = tomllib.loads(place.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return Listed()
    except (OSError, ValueError) as problem:
        raise Refused("ERR_INVALID_WORDS", str(place), str(problem)) from None
    if strange := set(said) - {"version", "words", "allow"}:
        raise Refused("ERR_INVALID_WORDS", str(place), ", ".join(sorted(strange)))
    words, allow = said.get("words", []), said.get("allow", [])
    try:
        if said["version"] != 1 or not all(isinstance(one, str) and one.strip() for one in words):
            raise ValueError('version = 1 and words = ["…"]')
        lets = tuple(Allowed(**one) for one in allow)
        if not all(
            isinstance(text, str) and text.strip()
            for one in lets
            for text in (one.rule, one.path, one.reason)
        ):
            raise ValueError("[[allow]] has rule, path and reason")
    except (KeyError, TypeError, ValueError) as problem:
        raise Refused("ERR_INVALID_WORDS", str(place), str(problem)) from None
    return Listed(tuple(words), lets)


def person(
    system: KernelClient,
    app_home: Path,
    checkout: Path,
    base: str,
    own: Iterable[Own],
    policy: Policy,
    words: Collection[str],
) -> Person:
    """From this computer, from git, from the kernel and from their own list."""
    found = dict(OwnerWords.from_machine(policy.placeholder_users).words)
    nobody = {fold(name) for name in (*COMMON, *policy.placeholder_users)}

    def add(word: str | None, kind: str) -> None:
        cleaned = " ".join((word or "").split())
        if len(cleaned) >= SHORTEST and fold(cleaned) not in nobody:
            found.setdefault(cleaned, kind)

    add(pwd.getpwuid(os.getuid()).pw_gecos.split(",")[0], FULL_NAME)
    for name in _computer_names():
        add(name, COMPUTER)
    for name, mail in _signs(checkout, [one.commit for one in own]):
        add(name, FULL_NAME)
        add(mail, MAIL)
        add(mail.split("@")[0], MAIL)
    public = dict[str, str]()
    for word, kind in (*_projects(system, checkout), *_titles(app_home)):
        if len(word) >= SHORTEST and fold(word) not in nobody and word not in found:
            public.setdefault(word, kind)
    # What stands in the public release already is no secret, and a project can be called like a
    # folder of it. This is not asked for a name: an example with it says nothing about the person.
    known = _in_release(checkout, base, public)
    found |= {word: kind for word, kind in public.items() if word not in known}
    found |= dict.fromkeys(words, LISTED)
    return Person(found, len(known))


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
        said = git.line("show", "-s", "--format=%an%x00%ae%x00%cn%x00%ce", commit).split("\0")
        for sign in ((said[0], said[1]), (said[2], said[3])):
            if sign != ours:
                yield sign


def _projects(system: KernelClient, checkout: Path) -> Iterator[tuple[str, str]]:
    """The folders in which the harness has worked: the name of each, and the way to it."""
    sessions = system.call("ledger.session_list", {"limit": _MOST_SESSIONS})["sessions"]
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
    patterns = [part for word in words for part in ("-e", word)]
    try:
        said = quiet(checkout).ask("grep", "-I", "-h", "-o", "-i", "-w", "-F", *patterns, base)
    except CoreError:
        return set()  # intentionally ignored: git says it with an error when it finds none
    there = {fold(line) for line in said.decode("utf-8", "replace").splitlines()}
    return {word for word in words if fold(word) in there}
