"""One skill: a folder with a file `SKILL.md`, in the open format that other programs use as well.

The file is only read. Nothing in it can give a right: what it asks for (`allowed-tools`) is shown
to the person and counts for nothing, and a member that we do not know is kept and shown.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

from harness_memory.errors import MemoryFailure
from harness_memory.vault import files, header

FILE: Final = "SKILL.md"
NAME_LETTERS: Final = 64
DESCRIPTION_LETTERS: Final = 1024
_NAME: Final = re.compile(r"\w(?:[\w.-]*\w)?")
# The members that we read. `metadata` is the place that the format leaves to each program.
_OURS: Final = frozenset(
    {"name", "description", "metadata", "allowed-tools", "disable-model-invocation"}
)
_BARE_DESCRIPTION: Final = re.compile(r"^description:[ \t]+([^\s\"'|>\[{&*!%#`@].*?)[ \t]*$", re.M)
_YES: Final = frozenset({"true", "yes", "on"})


@dataclass(frozen=True, slots=True)
class Skill:
    # The identity of the skill. Its versions and its account go by this, whatever its name is.
    id: str
    name: str
    description: str
    # Where it comes from: built-in, installed or project.
    source: str
    folder: Path
    body: str
    sha256: str
    # Phrases of a request that call for it, and phrases that speak of something else.
    triggers: tuple[str, ...] = ()
    not_for: tuple[str, ...] = ()
    # The author wants it used only by a person who names it.
    only_by_name: bool = False
    # Tools that the text asks for. This grants nothing.
    asks_for: tuple[str, ...] = ()
    # Members of the header that we do not know.
    unknown: dict[str, header.Value] = field(default_factory=dict)


def same_name(name: str) -> str:
    """The form in which two names count as the same one: without accents and capitals, and with one
    kind of dash."""
    plain = unicodedata.normalize("NFD", name)
    plain = "".join(letter for letter in plain if not unicodedata.combining(letter))
    return re.sub(r"[._]", "-", plain.casefold())


def read(root: Path, folder: str, *, skill_id: str, source: str) -> Skill:
    """The skill in `root/folder`. No link is followed, so a project cannot show a file of another
    place as a skill."""
    try:
        data, _ = files.read_below(root, f"{folder}/{FILE}")
        members, body = _parts(data)
        return _skill(members, body, skill_id, source, root / folder, files.digest(data))
    except MemoryFailure as problem:
        code = "ERR_SKILL_GONE" if problem.code == "ERR_NOTE_GONE" else "ERR_SKILL"
        raise MemoryFailure(code, problem.message) from None


def _parts(data: bytes) -> tuple[header.Header, str]:
    try:
        text = data.decode()
    except UnicodeDecodeError:
        raise MemoryFailure("ERR_SKILL", "the file is not UTF-8") from None
    raw, body = header.split(text)
    try:
        return header.read(raw), body
    except MemoryFailure:
        # Many skills have a colon in a description without quotes. Other programs read them.
        quoted = _BARE_DESCRIPTION.sub(lambda line: f"description: {json.dumps(line[1])}", raw)
        if quoted == raw:
            raise
        return header.read(quoted), body


def _skill(
    members: header.Header, body: str, skill_id: str, source: str, folder: Path, sha256: str
) -> Skill:
    name = unicodedata.normalize("NFC", _one(members, "name"))
    if len(name) > NAME_LETTERS or not _NAME.fullmatch(name):
        raise MemoryFailure(
            "ERR_SKILL", f"a name has letters, digits and dashes, at most {NAME_LETTERS}"
        )
    description = one_line(_one(members, "description"))
    if not description or len(description) > DESCRIPTION_LETTERS:
        raise MemoryFailure("ERR_SKILL", f"a description has 1 to {DESCRIPTION_LETTERS} letters")
    ours = _metadata(members)
    return Skill(
        id=skill_id,
        name=name,
        description=description,
        source=source,
        folder=folder,
        body=body.strip("\n"),
        sha256=sha256,
        triggers=_phrases(ours, "triggers-en") + _phrases(ours, "triggers-el"),
        not_for=_phrases(ours, "not-for"),
        only_by_name=_one(members, "disable-model-invocation").casefold() in _YES,
        asks_for=_words(members, "allowed-tools"),
        unknown={member: value for member, value in members.items() if member not in _OURS},
    )


def one_line(text: str) -> str:
    """The text as one line without signs that a terminal or a prompt could take for something
    else."""
    plain = "".join(letter if letter.isprintable() else " " for letter in text)
    return " ".join(plain.split())


def _one(members: header.Header, name: str) -> str:
    value = members.get(name, "")
    if not isinstance(value, str):
        raise MemoryFailure("ERR_SKILL", f"`{name}` is one text")
    return value.strip()


def _words(members: header.Header, name: str) -> tuple[str, ...]:
    """A list, or a text with commas or spaces between its parts: both are in use."""
    value = members.get(name, "")
    parts = value if isinstance(value, list) else re.findall(r"[^\s,(]+(?:\([^)]*\))?", value)
    return tuple(one_line(part) for part in parts)


def _metadata(members: header.Header) -> dict[str, str]:
    """The texts below `metadata`. Other shapes belong to other programs and say nothing to us."""
    value = members.get("metadata")
    if not isinstance(value, list) or len(value) != 1:
        return {}
    try:
        found = json.loads(value[0])
    except ValueError:
        return {}
    if not isinstance(found, dict):
        return {}
    return {name: text for name, text in found.items() if isinstance(text, str)}


def _phrases(members: dict[str, str], name: str) -> tuple[str, ...]:
    return tuple(phrase for part in members.get(name, "").split(";") if (phrase := one_line(part)))
