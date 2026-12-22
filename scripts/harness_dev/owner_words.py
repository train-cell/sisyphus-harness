"""Recognise the person at the keyboard in Greek and Latin text.

The words come from the machine at run time. They stay in memory and are never written anywhere.
"""

from __future__ import annotations

import getpass
import re
import socket
import subprocess
import unicodedata
from collections.abc import Collection, Iterator
from dataclasses import dataclass, field
from pathlib import Path

FULL_NAME = "full name"
SHORTEST = 5
# Names of accounts and computers that belong to nobody in particular.
COMMON = {
    "root", "runner", "user", "admin", "guest", "build", "harness-build", "developer", "default",
    "localhost", "ubuntu", "debian", "fedora", "linux", "docker", "vagrant", "vscode", "codespace",
    "server", "desktop", "laptop", "macbook", "macbook-pro", "macbook-air", "mac-mini", "imac",
}  # fmt: skip
LATIN = str.maketrans(
    {
        **dict(zip("αβγδεζηικλμνοπρστυφω", "avgdeziiklmnoprstyfo", strict=True)),
        **{"θ": "th", "ξ": "x", "χ": "ch", "ψ": "ps"},
    }
)
# Endings that change with the case of a Greek name, in Latin letters.
ENDINGS = ("os", "is", "as", "es", "ou", "i", "a", "o", "e")
GAP = r"[\W_]{0,2}"


def fold(text: str) -> str:
    """Case and accent folding, so that all spellings of a word look the same."""
    decomposed = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return unicodedata.normalize("NFC", stripped.casefold().replace("ς", "σ"))


def skeleton(text: str) -> str:
    """Folded text in Latin letters (ELOT 743), so that Greek and Latin spellings meet."""
    folded = fold(text)
    for greek, latin in (("ου", "ou"), ("αυ", "av"), ("ευ", "ev")):
        folded = folded.replace(greek, latin)
    return folded.translate(LATIN)


def with_endings(word: str) -> str:
    """A pattern for a name in every case. Short stems would match ordinary words."""
    for ending in ENDINGS:
        stem = word.removesuffix(ending)
        if stem != word and len(stem) >= SHORTEST + 1:
            return re.escape(stem) + r"[^\W_]{0,3}"
    return re.escape(word)


def forms_of(word: str, kind: str) -> Iterator[str]:
    parts = [part for part in re.split(r"[\W_]+", skeleton(word)) if part]
    if sum(len(part) for part in parts) < SHORTEST:
        return
    yield GAP.join(re.escape(part) for part in parts)
    if kind == FULL_NAME and len(parts) > 1:
        first, last = with_endings(parts[0]), with_endings(parts[-1])
        yield f"{first}{GAP}{last}"
        yield f"{last}{GAP}{first}"
        # A family name points to a person. A first name alone is too common, and often a word.
        if len(parts[-1]) >= SHORTEST:
            yield last


@dataclass
class OwnerWords:
    """Words that identify the current user, each with its kind."""

    words: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.patterns = [
            (re.compile(rf"(?<![^\W_])(?:{form})(?![^\W_])"), kind)
            for word, kind in self.words.items()
            for form in forms_of(word, kind)
        ]

    @staticmethod
    def from_machine(nobody: Collection[str] = ()) -> OwnerWords:
        found: dict[str, str] = {}
        ignored = COMMON | {fold(name) for name in nobody}

        def add(word: str, kind: str) -> None:
            cleaned = word.strip()
            if len(cleaned) >= SHORTEST and fold(cleaned) not in ignored:
                found.setdefault(cleaned, kind)

        add(getpass.getuser(), "login name")
        add(Path.home().name, "home folder name")
        add(socket.gethostname().split(".")[0], "computer name")
        add(git_setting("user.name"), FULL_NAME)
        mail = git_setting("user.email")
        add(mail, "mail address")
        add(mail.split("@")[0], "mail address")
        return OwnerWords(found)

    def hits(self, line: str) -> set[str]:
        """Kinds of owner data in this line."""
        if not self.patterns:
            return set()
        plain = skeleton(line)
        return {kind for pattern, kind in self.patterns if pattern.search(plain)}


def git_setting(key: str) -> str:
    done = subprocess.run(
        ["git", "config", "--global", "--get", key], capture_output=True, text=True, check=False
    )
    return done.stdout.strip() if done.returncode == 0 else ""
