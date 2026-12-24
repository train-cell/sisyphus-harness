"""A note: what its file says, and the form in which the kernel's index takes it."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Any, Final

from harness_protocol.client import METHODS
from harness_protocol.errors import ContractError
from harness_protocol.validate import validate

from harness_memory.errors import MemoryFailure
from harness_memory.vault import header, times
from harness_memory.vault.files import LAYERS, digest

YES: Final = frozenset({"true", "yes", "on"})
_NO_AI: Final = re.compile(r"#noai(?!\w)")
# A line `ai:` of a header that nobody can read, with anything but a clear yes.
_AI_IS_NO: Final = re.compile(
    r"""^[ \t]*["']?ai["']?[ \t]*:(?![ \t]*["']?(?:true|yes|on)["']?[ \t]*\r?$)""", re.I | re.M
)
_HEADING: Final = re.compile(r"^#{1,6}[ \t]+(.+?)[ \t#]*$", re.MULTILINE)
_LISTS: Final = ("tags", "replaces", "derived_from", "evidence", "sessions")
_TEXTS: Final = (
    "id", "title", "project", "about", "origin", "revision", "confidence", "valid_from",
    "valid_to", "ended", "pinned", "probation",
)  # fmt: skip
_REQUIRED: Final = ("id", "project", "origin", "valid_from")
# What the kernel client checks before it sends anything.
_TAKES: Final = METHODS["memory.index_sync"].params
# How sure a claim is when its note does not say: neither proven nor refuted.
_CONFIDENCE: Final = "0.5"


@dataclass(frozen=True, slots=True)
class Note:
    """What one file says."""

    rel_path: str
    # Over the path and the bytes: a note that moved has other rules, although its text is the same.
    source_sha256: str
    # Over the bytes alone, to see whether somebody wrote into the file meanwhile.
    bytes_sha256: str
    layer: str
    members: header.Header
    title: str
    body: str
    text: str

    @property
    def note_id(self) -> str:
        return self.one("id")

    @property
    def project(self) -> str:
        return self.one("project")

    def one(self, name: str) -> str:
        """A member that is one text, or "" when the header does not have it."""
        value = self.members.get(name, "")
        if isinstance(value, list):
            raise MemoryFailure("ERR_NOTE_MEMBER", f"{name} is one text")
        return value.strip()

    def many(self, name: str) -> list[str]:
        """A member that is a list. One text counts as a list of one."""
        value = self.members.get(name, [])
        items = [value] if isinstance(value, str) else value
        return [item.strip() for item in items if item.strip()]

    def draft(self) -> dict[str, Any]:
        """The form that `memory.index_sync` takes."""
        for name in ("id", "project"):
            if validate("Id", self.one(name)) is not None:
                raise MemoryFailure(
                    "ERR_NOTE_MEMBER", f"{name} has Latin letters, digits and _ . : - (at most 128)"
                )
        start = times.moment_of("valid_from", self.one("valid_from"))
        end = (
            times.moment_of("valid_to", self.one("valid_to"), is_end=True)
            if self.one("valid_to")
            else None
        )
        is_pinned = self.one("pinned").casefold() in YES
        reason = self.one("ended") or None
        if reason and end is None:
            raise MemoryFailure(
                "ERR_NOTE_MEMBER", "ended needs valid_to: from when is the note over?"
            )
        if self.layer == "working" and end is None and not is_pinned:
            end = times.working_end(start)
            reason = reason or "a working note ends after a week"
        try:
            confidence = float(self.one("confidence") or _CONFIDENCE)
        except ValueError:
            confidence = -1.0
        if not 0 <= confidence <= 1:
            raise MemoryFailure("ERR_NOTE_MEMBER", "confidence is a number from 0 to 1")
        draft = {
            "note_id": self.note_id,
            "rel_path": self.rel_path,
            "source_sha256": self.source_sha256,
            "project_id": self.project,
            "layer": self.layer,
            "title": self.title,
            "about": self.one("about") or None,
            "body": self.body,
            "tags": [tag.removeprefix("#") for tag in self.many("tags")],
            "valid_from": times.text_of(start),
            "valid_to": times.text_of(end) if end else None,
            "expired_reason": reason if end else None,
            "replaces": self.many("replaces"),
            "derived_from": self.many("derived_from"),
            "pinned": is_pinned,
            "ai_visible": True,
            "probation": self.one("probation").casefold() in YES,
            "origin_id": self.one("origin"),
            "evidence": self.many("evidence"),
            "confidence": confidence,
        }
        try:
            _TAKES({"project_id": self.project, "notes": [draft]})
        except ContractError as problem:
            # One wrong note must not keep the message with all the others from being sent.
            member = problem.path.removeprefix("/notes/0/")
            raise MemoryFailure("ERR_NOTE_MEMBER", f"{member}: {problem.message}") from None
        return draft


def is_hidden(members: header.Header, body: str) -> bool:
    """The file asks to stay away from the AI: `ai:` with anything but a clear yes, or `#noai`
    anywhere."""
    ai = members.get("ai")
    if ai is not None and (isinstance(ai, list) or ai.strip().casefold() not in YES):
        return True
    tags = members.get("tags", [])
    words = [tags] if isinstance(tags, str) else tags
    if any(_plain(word).strip().removeprefix("#") == "noai" for word in words):
        return True
    return _NO_AI.search(_plain(body)) is not None or any(
        _NO_AI.search(_plain(word)) for word in words
    )


def _plain(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def read(rel_path: str, data: bytes) -> Note | None:
    """The note in a file, or None when the file asks to stay away from the AI. What cannot be read
    is an error: a part of it could have been that wish."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise MemoryFailure("ERR_NOTE_FILE", "the file is not UTF-8 text") from None
    has_header = text.removeprefix("\ufeff").startswith("---")
    head = text[: header.HEADER_LIMIT] if has_header else ""
    try:
        head, body = header.split(text)
        members = header.read(head)
    except MemoryFailure:
        # Even the name of such a file would tell something.
        if _NO_AI.search(_plain(text)) or _AI_IS_NO.search(head):
            return None
        raise
    if is_hidden(members, body):
        return None
    missing = [name for name in _REQUIRED if not members.get(name)]
    if missing:
        raise MemoryFailure("ERR_NOTE_HEADER", f"the header has no {', no '.join(missing)}")
    layer = LAYERS.get(rel_path.split("/", 1)[0], "")
    heading = _HEADING.search(body)
    stem = rel_path.rsplit("/", 1)[-1].rsplit(".", 1)[0]
    title = members.get("title", "")
    if isinstance(title, list):
        raise MemoryFailure("ERR_NOTE_MEMBER", "title is one text")
    note = Note(
        rel_path=rel_path,
        source_sha256=digest(rel_path.encode() + b"\0" + data),
        bytes_sha256=digest(data),
        layer=layer,
        members=members,
        title=title.strip() or (heading.group(1).strip() if heading else stem),
        body=body.strip("\n") + "\n" if body.strip() else "",
        text=text,
    )
    for name in _TEXTS:
        note.one(name)
    return note


def unknown_members(members: header.Header) -> list[str]:
    """Members that mean nothing to us. A misspelled one is found here."""
    return sorted(set(members) - {*_LISTS, *_TEXTS, "ai"})
