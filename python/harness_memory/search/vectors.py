"""The vectors of the notes, in a file of their own that can be deleted at any time.

Only notes that the AI may see get vectors, and no hit comes from here alone: the kernel is asked
about each one. A vector tells something about its text, so it leaves together with the note.
"""

from __future__ import annotations

import sqlite3
from array import array
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_memory.search.embedding import Vector, likeness

# A note is cut into pieces that a small embedding model can take in whole.
PIECE_LETTERS: Final = 1200
PIECES: Final = 32

_SCHEMA: Final = """
CREATE TABLE IF NOT EXISTS pieces (
  project_id TEXT NOT NULL,
  model TEXT NOT NULL,
  note_id TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  start INTEGER NOT NULL,
  stop INTEGER NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (project_id, model, note_id, start)
) WITHOUT ROWID
"""


@dataclass(frozen=True, slots=True)
class Near:
    """A note that is like the question, with the piece that is most like it."""

    note_id: str
    source_sha256: str
    start: int
    stop: int
    likeness: float


class Vectors:
    def __init__(self, app_home: Path) -> None:
        folder = app_home / "cache"
        folder.mkdir(mode=0o700, exist_ok=True)
        self.path = folder / "memory-vectors.sqlite"
        try:
            self._open()
        except sqlite3.DatabaseError:
            # It is made from the notes, so a broken one is made again.
            self.path.unlink(missing_ok=True)
            self._open()

    def _open(self) -> None:
        self._database = sqlite3.connect(self.path, isolation_level=None, timeout=5)
        self.path.chmod(0o600)
        # What is deleted is written over, and the journal does not keep it either.
        self._database.execute("PRAGMA secure_delete = ON")
        self._database.execute("PRAGMA journal_mode = TRUNCATE")
        self._database.execute(_SCHEMA)

    def close(self) -> None:
        self._database.close()

    def known(self, project: str, model: str) -> dict[str, str]:
        """The notes that have vectors, each with the digest of the file that they were made
        from."""
        return dict(
            self._database.execute(
                "SELECT DISTINCT note_id, source_sha256 FROM pieces"
                " WHERE project_id = ? AND model = ?",
                [project, model],
            )
        )

    def put(
        self,
        project: str,
        model: str,
        note: tuple[str, str],
        pieces: Iterable[tuple[int, int, Vector]],
    ) -> None:
        """Keeps the vectors of a note (its ID and the digest of its file) in place of the ones
        before."""
        note_id, source = note
        rows = [
            (project, model, note_id, source, start, stop, vector.tobytes())
            for start, stop, vector in pieces
        ]
        self._database.execute("BEGIN IMMEDIATE")
        with self._database:
            self._database.execute(
                "DELETE FROM pieces WHERE note_id = ? AND model = ?", [note_id, model]
            )
            self._database.executemany("INSERT INTO pieces VALUES (?, ?, ?, ?, ?, ?, ?)", rows)

    def drop(self, note_ids: Iterable[str]) -> None:
        """Forgets the vectors of these notes, of every model."""
        self._database.execute("BEGIN IMMEDIATE")
        with self._database:
            self._database.executemany(
                "DELETE FROM pieces WHERE note_id = ?", [[note_id] for note_id in note_ids]
            )

    def drop_project(self, project: str) -> None:
        self._database.execute("DELETE FROM pieces WHERE project_id = ?", [project])

    def projects(self) -> set[str]:
        return {row[0] for row in self._database.execute("SELECT DISTINCT project_id FROM pieces")}

    def nearest(
        self, project: str, model: str, asked: Vector, *, most: int, floor: float
    ) -> list[Near]:
        """The notes that are most like the question, best first."""
        best: dict[str, Near] = {}
        rows = self._database.execute(
            "SELECT note_id, source_sha256, start, stop, vector FROM pieces"
            " WHERE project_id = ? AND model = ?",
            [project, model],
        )
        for note_id, source, start, stop, data in rows:
            vector: Vector = array("f")
            vector.frombytes(data)
            how = likeness(asked, vector)
            if how >= floor and (note_id not in best or how > best[note_id].likeness):
                best[note_id] = Near(note_id, source, start, stop, how)
        return sorted(best.values(), key=lambda near: (-near.likeness, near.note_id))[:most]


def pieces_of(
    body: str, letters: int = PIECE_LETTERS, *, apart: bool = False
) -> list[tuple[int, int]]:
    """Where to cut a text: at the end of a paragraph, a line, a sentence or a word, whichever comes
    first in this list. With `apart`, every paragraph is a piece of its own. A very long note is
    known by its first pieces."""
    cuts: list[tuple[int, int]] = []
    start = 0
    while start < len(body) and len(cuts) < PIECES:
        stop = min(len(body), start + letters)
        paragraph = body.find("\n\n", start, stop) if apart else -1
        if paragraph >= 0:
            stop = paragraph + 2
        elif stop < len(body):
            half = start + letters // 2
            for sign in ("\n\n", "\n", ". ", " "):
                place = body.rfind(sign, half, stop)
                if place > 0:
                    stop = place + len(sign)
                    break
        if body[start:stop].strip():
            cuts.append((start, stop))
        start = stop
    return cuts or [(0, len(body))]
