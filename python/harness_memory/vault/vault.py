"""The vault: remember, confirm, correct, forget, inspect and rebuild (plan §9.1, H7).

A note is written as a file first and counts when the kernel has taken it. When the kernel does not
take it, the file is removed again, so "remembered" is never said about something that is not there.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelError

from harness_memory.errors import MemoryFailure
from harness_memory.vault import header, note, times
from harness_memory.vault.files import FOLDERS, VaultFiles, checked_path, is_private
from harness_memory.vault.index import Index, Json
from harness_memory.vault.sync import Known, Problem, Sync

_NAME_LETTERS: Final = 60
# The origin of what a person has said. The kernel lets two conversations confirm nothing else.
_PERSON: Final = "user"


@dataclass(frozen=True, slots=True, kw_only=True)
class Claim:
    """What somebody wants to have remembered."""

    project: str
    layer: str
    title: str
    body: str
    about: str = ""
    tags: tuple[str, ...] = ()
    origin: str = _PERSON
    revision: str = ""
    evidence: tuple[str, ...] = ()
    confidence: float | None = None
    valid_from: str = ""
    valid_to: str = ""
    replaces: tuple[str, ...] = ()
    derived_from: tuple[str, ...] = ()
    pinned: bool = False

    def identity(self) -> str:
        """The ID of the note. The same claim in the same project has the same one, so a repeat is
        noticed."""
        words = [
            self.project, self.layer, self.title, self.about, sorted(self.tags), self.body.strip(),
            sorted(self.replaces),
        ]  # fmt: skip
        text = json.dumps(words, ensure_ascii=False)
        return "note-" + hashlib.sha256(text.encode()).hexdigest()[:24]


@dataclass(frozen=True, slots=True)
class Remembered:
    """The note as the kernel has it now."""

    note: Json
    is_new: bool
    # Why the note still waits for a decision, or "" when it does not.
    waits: str = ""
    # When two sessions confirmed it: the claims that it comes after and does not end.
    still_in_force: list[str] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class Confirmed:
    """What the person said yes to, and what that did not change."""

    note: Json
    # Claims that the note comes after and does not end: nobody confirmed what corrected them.
    still_in_force: list[str]

    def explanation(self) -> str:
        if not self.still_in_force:
            return "the note counts now"
        return (
            "the note counts now. Earlier claims still count beside it:"
            f" {', '.join(self.still_in_force)}. Nobody confirmed what corrected them. Reject the"
            " ones that are wrong, or correct them"
        )


@dataclass(frozen=True, slots=True)
class Seen:
    """Everything about one note, for the person."""

    note: Json
    rel_path: str
    members: header.Header
    body: str
    unknown_members: list[str]
    made_from_it: list[str]


class Vault:
    def __init__(self, app_home: Path, index: Index) -> None:
        self.files = VaultFiles(app_home)
        self.index = index
        self._sync = Sync(self.files, index)

    @contextmanager
    def fresh(self) -> Iterator[None]:
        """Holds the vault, with the index in line with the files."""
        with self.files.alone():
            self._sync.round()
            yield

    def refresh(self) -> None:
        """Brings the index in line with the files."""
        with self.fresh():
            pass

    def rebuild(self) -> None:
        """Empties the index and makes it again from the files. Decisions about claims are kept
        apart from it."""
        with self.files.alone():
            for project in sorted(self.index.projects()):
                self.index.sync(project, [])
            self._sync.doubt()
            self._sync.state.files = {}
            self._sync.state.refused = {}
            self._sync.round()

    def problems(self) -> list[Problem]:
        """The files that are not in the index although nothing in them asks for that."""
        self.refresh()
        return self._sync.state.problems()

    # Remember

    def remember(self, claim: Claim, *, session: str = "") -> Remembered:
        """Keeps a claim. A claim that is there already gets the session as another observation, when
        a person has said it there. A model that repeats it has observed nothing."""
        with self.fresh():
            known = self._same(claim)
            is_new = known is None
            if known is None:
                known = self._write(claim, session)
            elif session and claim.origin == _PERSON:
                self._observe(known, session)
            return self._settled(known.note_id, is_new=is_new)

    def _same(self, claim: Claim) -> Known | None:
        """The note that says the same, when its file still does."""
        known = self._sync.state.by_id.get(claim.identity())
        if known is None:
            return None
        found = self._note(known)
        drafted = found.draft()
        same = (
            found.title == claim.title.strip()
            and found.body.strip() == claim.body.strip()
            and (drafted["about"] or "") == claim.about.strip()
            and (drafted["project_id"], drafted["layer"]) == (claim.project, claim.layer)
        )
        return known if same else None

    def _write(self, claim: Claim, session: str, rel_path: str = "") -> Known:
        if claim.layer not in FOLDERS:
            raise MemoryFailure("ERR_NOTE_MEMBER", f"the layers are {', '.join(FOLDERS)}")
        note_id = claim.identity()
        if note_id in self._sync.state.by_id:
            # The file was edited since, so this ID belongs to another claim now.
            note_id = f"note-{secrets.token_hex(12)}"
        path = checked_path(rel_path or _path_for(claim, note_id), claim.layer)
        text = header.write(
            {
                "id": note_id,
                "title": claim.title.strip(),
                "project": claim.project,
                "about": claim.about.strip() or None,
                "tags": list(claim.tags),
                "origin": claim.origin,
                "sessions": [session] if session else [],
                "revision": claim.revision or None,
                "evidence": list(claim.evidence),
                "confidence": claim.confidence,
                "valid_from": claim.valid_from or times.text_of(datetime.now(UTC)),
                "valid_to": claim.valid_to or None,
                "replaces": list(claim.replaces),
                "derived_from": list(claim.derived_from),
                "pinned": True if claim.pinned else None,
            },
            claim.body.strip("\n") + "\n",
        )
        data = text.encode()
        found = note.read(path, data)
        if found is None:
            raise MemoryFailure(
                "ERR_NOTE_HIDDEN", "the text says #noai, so the harness does not keep it"
            )
        found.draft()
        self.files.create(path, data)
        try:
            self._sync.round()
            known = self._sync.state.by_id.get(note_id)
            refusal = self._refusal(note_id, path)
            if known is None or refusal is not None:
                raise refusal or MemoryFailure(
                    "ERR_NOTE_GONE", "the file was changed or removed meanwhile"
                )
        except BaseException:
            # The kernel did not take it, or we do not know. The next round removes what it may
            # have.
            self.files.remove(path)
            self._sync.doubt()
            raise
        return known

    def _refusal(self, note_id: str, path: str) -> MemoryFailure | None:
        entry = self._sync.state.refused.get(note_id)
        problem = entry[1] if entry else None
        for other in self._sync.state.problems():
            if other.rel_path == path:
                problem = other
        return MemoryFailure(problem.code, problem.reason) if problem else None

    def _observe(self, known: Known, session: str) -> None:
        found = self._note(known)
        sessions = found.many("sessions")
        if session not in sessions:
            self._change(known, {"sessions": [*sessions, session]})
            self._sync.round()

    def _settled(self, note_id: str, *, is_new: bool) -> Remembered:
        """The note as the kernel has it, after two sessions had the chance to confirm it."""
        stored = self._stored(note_id)
        if not stored["probation"]:
            return Remembered(stored, is_new)
        sessions = self._note(self._sync.state.by_id[note_id]).many("sessions")
        if len(sessions) < 2:
            return Remembered(
                stored, is_new, "it waits for you, or for a second session that says the same"
            )
        try:
            done = self.index.confirm_by_sessions(note_id, stored["content_sha256"], sessions)
        except KernelError as refusal:
            if refusal.code not in (
                "ERR_APPROVAL_REQUIRED",
                "ERR_NOT_FOUND",
                "ERR_INVALID_TRANSITION",
            ):
                raise
            return Remembered(stored, is_new, f"it waits for you: {refusal.message}")
        return Remembered(done["note"], is_new, still_in_force=done["still_in_force"])

    # Decide

    def waiting(self, project: str) -> list[Seen]:
        """The claims that wait for a decision, each with the text to decide about."""
        with self.fresh():
            return [
                self._seen(stored)
                for stored in self.index.waiting(project)
                if stored["note_id"] in self._sync.state.by_id
            ]

    def confirm(self, note_id: str, claim_sha256: str) -> Confirmed:
        """The person says yes to the claim that they were shown (its digest)."""
        with self.fresh():
            return Confirmed(**self.index.confirm(note_id, claim_sha256))

    def reject(self, note_id: str, claim_sha256: str, reason: str) -> Json:
        """The person says no. The note stays in the vault and is not shown to the AI."""
        with self.fresh():
            return self.index.reject(note_id, claim_sha256, reason)

    def correct(self, note_id: str, claim: Claim, *, session: str = "") -> Remembered:
        """Writes the corrected claim. When it is confirmed, the old one ends, and with it
        everything that was made from it."""
        return self.remember(self._corrected(note_id, claim), session=session)

    def name_of(self, claim: Claim, corrects: str = "") -> str:
        """The ID that a claim will have, before it is kept: so whoever keeps it can look for it
        when the answer was lost."""
        return (self._corrected(corrects, claim) if corrects else claim).identity()

    def _corrected(self, note_id: str, claim: Claim) -> Claim:
        with self.fresh():
            old = self._note(self._known(note_id))
            if old.project != claim.project:
                raise MemoryFailure("ERR_DENIED", "a correction stays in the project of the note")
        about = claim.about or old.one("about")
        return replace(claim, about=about, replaces=(note_id, *claim.replaces))

    # Look

    def inspect(self, note_id: str) -> Seen:
        """Everything about one note."""
        with self.fresh():
            return self._seen(self._stored(note_id))

    def inspect_at(self, project: str, rel_path: str) -> Seen:
        """The note whose file is at this path, in this project.

        A note in a private folder, or one that asks to stay away from the AI,
        is not in the index, so it is not there either: its answer is the one
        for a path that is not there.
        """
        missing = MemoryFailure("ERR_NOT_FOUND", "there is no note at this path")
        if any(is_private(folder) for folder in rel_path.split("/")[:-1]):
            raise missing
        with self.fresh():
            for note_id, known in sorted(self._sync.state.by_id.items()):
                if known.rel_path == rel_path and known.project == project:
                    return self._seen(self._stored(note_id))
            raise missing

    def origins(self, note_ids: list[str]) -> dict[str, str]:
        """Who has written each of these notes, as its file says it. One that is gone by now is left
        out."""
        with self.fresh():
            found = [self.text(note_id) for note_id in note_ids]
        return {one.note_id: one.one("origin") for one in found if one is not None}

    def text(self, note_id: str) -> note.Note | None:
        """The note in its file, or None when there is none that may be read. The caller holds the
        vault."""
        known = self._sync.state.by_id.get(note_id)
        try:
            return None if known is None else self._note(known)
        except MemoryFailure:
            return None  # intentionally ignored: it changed just now; the next round sees it

    def is_unchanged(self, note_id: str) -> bool:
        """Whether the file of a note is still the one that the index was made from. The caller
        holds the vault, and an editor holds nothing."""
        known = self._sync.state.by_id.get(note_id)
        return known is not None and self.files.look(known.stored) == known.print

    def stamps(self) -> dict[str, dict[str, str]]:
        """The digest of every note file, by project and note. The caller holds the vault."""
        return {project: dict(stamps) for project, stamps in self._sync.state.sent.items()}

    def adopt(self, rel_path: str, project: str) -> Json:
        """Gives a file that a person wrote without a header the members that it lacks."""
        with self.fresh():
            stored = next(
                (f.stored for f in self._sync.state.files.values() if f.rel_path == rel_path), None
            )
            if stored is None:
                raise MemoryFailure("ERR_NOT_FOUND", "there is no such note file")
            data, _ = self.files.read(stored)
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError:
                raise MemoryFailure("ERR_NOTE_FILE", "the file is not UTF-8 text") from None
            if not text.removeprefix("\ufeff").startswith("---"):
                text = "---\n---\n" + text.removeprefix("\ufeff")
                head: header.Header = {}
            else:
                head = header.read(header.split(text)[0])
            lacks = {
                "id": f"note-{secrets.token_hex(12)}",
                "project": project,
                "origin": _PERSON,
                "valid_from": times.text_of(datetime.now(UTC)),
            }
            missing: dict[str, header.Value | bool | float | None] = {
                name: value for name, value in lacks.items() if not head.get(name)
            }
            text = header.change(text, missing) if head else _with_header(text, missing)
            self.files.replace(stored, text.encode(), hashlib.sha256(data).hexdigest())
            self._sync.round()
            known = next(
                (f for f in self._sync.state.by_id.values() if f.rel_path == rel_path), None
            )
            problem = next((p for p in self._sync.state.problems() if p.rel_path == rel_path), None)
            if known is None or problem is not None:
                raise MemoryFailure(
                    problem.code if problem else "ERR_NOTE_HEADER",
                    problem.reason if problem else "the file is still no note",
                )
            return self._stored(known.note_id)

    # For the forgetter, which holds the vault

    def remove_file(self, note_id: str) -> None:
        """Deletes the file of a note, when there is one."""
        known = self._sync.state.by_id.get(note_id)
        if known is not None:
            self.files.remove(known.stored)
            self._sync.doubt()

    def set_end(self, note_id: str, end: datetime, reason: str) -> None:
        """Writes into a note that it is over."""
        self._change(self._known(note_id), {"valid_to": times.text_of(end), "ended": reason})
        self._sync.doubt()

    # Shared

    def _known(self, note_id: str) -> Known:
        known = self._sync.state.by_id.get(note_id)
        if known is None:
            raise MemoryFailure("ERR_NOT_FOUND", f"there is no note {note_id}")
        return known

    def _note(self, known: Known) -> note.Note:
        data, _ = self.files.read(known.stored)
        found = note.read(known.rel_path, data)
        if found is None or found.note_id != known.note_id:
            raise MemoryFailure("ERR_NOTE_CHANGED", "somebody changed the file in the meantime")
        return found

    def _stored(self, note_id: str) -> Json:
        self._known(note_id)
        stored = self.index.note(note_id)
        if stored is None:
            raise MemoryFailure("ERR_NOT_FOUND", f"the index has no note {note_id}")
        return stored

    def _seen(self, stored: Json) -> Seen:
        known = self._known(stored["note_id"])
        found = self._note(known)
        made = [
            other
            for other, entry in self.notes(known.project)
            if known.note_id in entry.many("derived_from")
        ]
        return Seen(
            stored,
            known.rel_path,
            found.members,
            found.body,
            note.unknown_members(found.members),
            made,
        )

    def notes(self, project: str) -> Iterable[tuple[str, note.Note]]:
        """Every note of a project, read from its file. The caller holds the vault."""
        for note_id, known in sorted(self._sync.state.by_id.items()):
            if known.project == project:
                try:
                    yield note_id, self._note(known)
                except MemoryFailure:
                    continue  # intentionally ignored: it changed just now; the next round sees it

    def _change(self, known: Known, members: dict[str, header.Value | bool | float | None]) -> None:
        """Sets members in the header of a note. Its text and everything else stay."""
        found = self._note(known)
        self.files.replace(
            known.stored, header.change(found.text, members).encode(), found.bytes_sha256
        )


def _with_header(text: str, members: dict[str, header.Value | bool | float | None]) -> str:
    return header.write(members, text.removeprefix("---\n---\n"))


def _path_for(claim: Claim, note_id: str) -> str:
    """A file name that a person can read: the words of the title, and the end of the ID."""
    words = "".join(
        letter if letter.isalnum() else " " for letter in claim.title.casefold()
    ).split()
    name = "-".join(words)[:_NAME_LETTERS].strip("-") or "note"
    return f"{FOLDERS[claim.layer]}/{name}-{note_id[-6:]}.md"
