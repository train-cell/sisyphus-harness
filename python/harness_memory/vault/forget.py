"""Forgetting: a note leaves the vault, the index and the vectors, and the person learns what still
has it.

The ID is written down before anything is deleted. A forget that was cut off is finished by the next
one who opens the vault, so no half of a note stays behind.
"""

from __future__ import annotations

import os
import re
import sqlite3
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelError

from harness_memory.errors import MemoryFailure
from harness_memory.vault import times
from harness_memory.vault.index import Json
from harness_memory.vault.vault import Vault

_ID: Final = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\Z", re.ASCII)


@dataclass(frozen=True, slots=True)
class Forgotten:
    """What was done, and where the words may still be."""

    note_id: str
    # Copies of the database that the harness made and that still have the note.
    backups: list[str]
    # Notes that were made from it and may repeat it.
    made_from_it: list[str]
    # Older claims that this note had corrected. They got an end, so that they do not come back.
    kept_ended: list[str]

    def explanation(self) -> str:
        """The same for a person."""
        lines = ["The note is gone from the vault, the index and the search by meaning."]
        if self.backups:
            lines.append(
                f"{len(self.backups)} older copies of the database in state/backups/ still have it."
                " The harness does not delete backups by itself. Delete these files when you do not"
                " need them."
            )
        else:
            lines.append("No copy of the database that the harness made has it.")
        if self.made_from_it:
            lines.append(f"{len(self.made_from_it)} notes were made from it and may repeat it.")
        lines.append(
            "Conversations that showed it keep their text. Copies that you or your system made"
            " (Time Machine, a cloud folder) are outside the harness."
        )
        return "\n".join(lines)


class Forgetter:
    """Forgets notes of one vault. `drop_vectors` removes what the search by meaning has of a
    note."""

    def __init__(self, vault: Vault, drop_vectors: Callable[[list[str]], None]) -> None:
        self._vault = vault
        self._drop_vectors = drop_vectors
        self._marks = vault.files.app_home / "state" / "memory-forget"

    def forget(self, note_id: str) -> Forgotten:
        """Forgets one note, or finishes a forget of it that another program was in the way of."""
        if not _ID.match(note_id):
            raise MemoryFailure("ERR_NOT_FOUND", "this is not the ID of a note")
        vault = self._vault
        with vault.fresh():
            found = vault.text(note_id)
            stored = vault.index.note(note_id)
            begun = self._marks / note_id
            if found is not None:
                project = found.project
            elif stored is not None:
                project = str(stored["project_id"])
            elif begun.is_file():
                project = begun.read_text("utf-8")
            else:
                raise MemoryFailure("ERR_NOT_FOUND", f"there is no note {note_id}")
            made = [
                other
                for other, note in vault.notes(project)
                if note_id in note.many("derived_from")
            ]
            ended = self._keep_ended(note_id, project)
            self._mark(note_id, project)
            if not self._finish(note_id, project):
                raise MemoryFailure(
                    "ERR_LOCKED",
                    "the note is gone from the vault and the index, but another program reads the"
                    " database, so its words are still in the file beside it. Close that program"
                    " and forget the note once more",
                )
        return Forgotten(note_id, self.backups_with(note_id), made, ended)

    def finish_open(self) -> int:
        """Finishes every forget that was cut off. Returns how many were finished. One that another
        program is in the way of stays open, and the memory works all the same."""
        if not self._open():
            return 0
        done = 0
        with self._vault.fresh():
            for mark in self._open():
                done += self._finish(mark.name, mark.read_text("utf-8"))
        return done

    def _open(self) -> list[Path]:
        """The marks of the forgets that are not finished. The one who made a mark may be at work
        until we hold the vault."""
        marks = sorted(self._marks.iterdir()) if self._marks.is_dir() else []
        return [mark for mark in marks if _ID.match(mark.name)]

    def _mark(self, note_id: str, project: str) -> None:
        self._marks.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (self._marks / note_id).open("w", encoding="utf-8") as file:
            file.write(project)
            file.flush()
            os.fsync(file.fileno())

    def _finish(self, note_id: str, project: str) -> bool:
        """Returns False when a reader of the database keeps the words in its write-ahead file."""
        self._vault.remove_file(note_id)
        is_done = True
        try:
            self._vault.index.forget(project, [note_id])
        except KernelError as failure:
            if failure.code != "ERR_LOCKED":
                raise
            is_done = False
        self._drop_vectors([note_id])
        if is_done:
            (self._marks / note_id).unlink(missing_ok=True)
        return is_done

    def _keep_ended(self, note_id: str, project: str) -> list[str]:
        """Writes the end into every note that ended because of this one. Without the correction, a
        claim that was wrong would count again."""
        notes = dict(self._vault.notes(project))
        reached: list[str] = []
        ahead = notes[note_id].many("replaces") if note_id in notes else []
        while ahead:
            here = ahead.pop()
            if here in reached or here not in notes or here == note_id:
                continue
            reached.append(here)
            ahead += notes[here].many("replaces")
            ahead += [other for other, note in notes.items() if here in note.many("derived_from")]
        ended = []
        for other in reached:
            stored: Json = self._vault.index.note(other) or {}
            end, own = stored.get("valid_to"), notes[other].draft()["valid_to"]
            if end is not None and (own is None or end < own):
                reason = "corrected by a note that was forgotten"
                self._vault.set_end(other, times.moment_of("valid_to", end), reason)
                ended.append(other)
        return sorted(ended)

    def backups_with(self, note_id: str) -> list[str]:
        """The copies of the database in which the note still is, by their path in the app home."""
        home = self._vault.files.app_home
        found = []
        for copy in sorted((home / "state" / "backups").glob("*.sqlite")):
            if _has_note(copy, note_id):
                found.append(str(copy.relative_to(home)))
        return found


def _has_note(copy: Path, note_id: str) -> bool:
    """Whether a copy has the note. A copy that cannot be read may have it, so it counts as one that
    has."""
    try:
        with closing(sqlite3.connect(f"{copy.as_uri()}?mode=ro&immutable=1", uri=True)) as database:
            row = database.execute(
                "SELECT 1 FROM memory_notes WHERE note_id = ?", [note_id]
            ).fetchone()
            return row is not None
    except sqlite3.Error:
        return True
