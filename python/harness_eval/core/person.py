"""The words by which somebody knows the person at this computer.

Behind the wall nobody can ask how the person is called, so the step that looks for private words in
a change would find nothing. It gets a home folder of its own with the same name and the two
settings that name a person. Only the steps that read a change see it, never one that starts its
code.

A test can find some of these words by itself, and what it says when it fails goes into the receipt,
which others read. So they are taken out of everything that the judge says.
"""

from __future__ import annotations

import os
import pwd
import re
import socket
import unicodedata
from collections.abc import Callable
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Git

SETTINGS: Final = ("user.name", "user.email")
FOLDER: Final = "person"
SOMEBODY: Final = "(the person)"
# Shorter ones are parts of ordinary words, and these names belong to nobody.
SHORTEST: Final = 3
_NOBODY: Final = frozenset({
    *("root", "user", "admin", "guest", "runner", "build", "default", "localhost", "macbook"),
    *("macbook pro", "macbook air", "mac mini", "imac", "ubuntu", "debian", "server"),
})  # fmt: skip
# A family name says who it is. A first name alone is too often a word.
_SHORTEST_FAMILY: Final = 5

type Hides = Callable[[str], str]


def person_in(folder: Path) -> dict[str, str]:
    """The environment that tells it."""
    about = pwd.getpwuid(os.getuid())
    home = folder / FOLDER / (Path(about.pw_dir).name or "home")
    home.mkdir(mode=0o700, parents=True)
    settings = Git(home, GIT_CONFIG_GLOBAL=str(home / ".gitconfig"))
    for key, value in _settings(home).items():
        settings.ask("config", "--file", str(home / ".gitconfig"), key, value)
    return {"HOME": str(home), "USER": about.pw_name, "LOGNAME": about.pw_name}


def _settings(where: Path) -> dict[str, str]:
    """What the person has told git about themselves."""
    file = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".gitconfig"
    found: dict[str, str] = {}
    for key in SETTINGS:
        try:
            found[key] = Git(where).line("config", "--file", str(file), "--get", key)
        except CoreError:
            # intentionally ignored: the person has not set it
            continue
    return found


def words_of_the_person(where: Path) -> set[str]:
    about, git = pwd.getpwuid(os.getuid()), _settings(where)
    full_names = {about.pw_gecos.split(",")[0], git.get("user.name", "")}
    mail = git.get("user.email", "")
    return words_in(about.pw_dir, about.pw_name, full_names, socket.gethostname(), mail)


def words_in(home: str, account: str, full_names: set[str], computer: str, mail: str) -> set[str]:
    families = {name.split()[-1] for name in full_names if len(name.split()) > 1}
    return {
        *(home, account, Path(home).name),
        *(computer, computer.split(".")[0], mail, mail.split("@")[0]),
        *full_names,
        *(name for name in families if len(name) >= _SHORTEST_FAMILY),
    }


def hides(words: set[str]) -> Hides:
    """Takes these words out of a text, in capital letters and in small ones, with an accent and
    without, and with other signs between their parts."""
    forms = [form for word in sorted(words, key=len, reverse=True) if (form := _form(word))]
    if not forms:
        return lambda text: text
    wanted = re.compile("|".join(forms))

    def hide(text: str) -> str:
        text = unicodedata.normalize("NFC", text)
        end, parts = 0, list[str]()
        for found in wanted.finditer(_flat(text)):
            parts += [text[end : found.start()], SOMEBODY]
            end = found.end()
        return "".join([*parts, text[end:]])

    return hide


def _form(word: str) -> str:
    parts = [
        part for part in re.split(r"[\W_]+", _flat(unicodedata.normalize("NFC", word))) if part
    ]
    if sum(map(len, parts)) < SHORTEST or " ".join(parts) in _NOBODY:
        return ""
    return rf"(?<![^\W_]){r'[\W_]{1,3}'.join(map(re.escape, parts))}(?![^\W_])"


def _flat(text: str) -> str:
    """Letter by letter without its accent and its size, so that every place stays where it is."""
    return "".join(
        unicodedata.normalize("NFD", letter)[0].casefold()[:1] or letter for letter in text
    )
