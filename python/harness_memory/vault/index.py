"""The kernel's index of the notes, as the vault and the search use it."""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from typing import Any, Final, Protocol

from harness_protocol.client import KernelError

from harness_memory.errors import MemoryFailure

type Json = dict[str, Any]

# One message to the kernel has at most 4 MiB, and one write should not hold the ledger for long.
BATCH_BYTES: Final = 1 << 20
BATCH_NOTES: Final = 200
SYNC_MS: Final = 60_000


class Caller(Protocol):
    """What this package needs of a kernel client."""

    def call(self, method: str, params: Json | None = None, *, deadline_ms: int = ...) -> Any: ...


class Index:
    """`system` reads notes in and searches. `owner` speaks for the person, when there is one."""

    def __init__(self, system: Caller, owner: Caller | None = None) -> None:
        self._system = system
        self._owner = owner

    def projects(self) -> set[str]:
        """Every project that has notes in the index."""
        # The kernel names them in the answer to every sync, and this one changes nothing.
        return set(self._sync({"project_id": "vault"})["projects"])

    def sync(self, project: str, stamps: list[tuple[str, str]]) -> Json:
        """Tells the kernel which files the project has. The answer names the notes to send."""
        present = [{"note_id": note, "source_sha256": sha} for note, sha in stamps]
        return self._sync({"project_id": project, "present": present})

    def send(self, project: str, drafts: Iterable[Json]) -> list[Json]:
        """Reads notes in. Returns the ones that the kernel did not take."""
        refused: list[Json] = []
        for batch in _batches(drafts):
            refused += self._sync({"project_id": project, "notes": batch})["refused"]
        return refused

    def forget(self, project: str, note_ids: list[str]) -> int:
        return int(self._sync({"project_id": project, "forget": note_ids})["removed"])

    def _sync(self, params: Json) -> Json:
        answer: Json = self._system.call("memory.index_sync", params, deadline_ms=SYNC_MS)
        return answer

    def note(self, note_id: str) -> Json | None:
        """What the index knows of a note, or None."""
        try:
            header: Json = self._system.call("memory.get_note", {"note_id": note_id})
        except KernelError as failure:
            if failure.code == "ERR_NOT_FOUND":
                return None
            raise
        return header

    def with_secrets(self, texts: list[str]) -> set[int]:
        """The places of the texts in which a stored secret of the owner stands."""
        found: set[int] = set()
        for batch in _batches({"at": at, "text": text} for at, text in enumerate(texts)):
            asked = {"texts": [one["text"] for one in batch], "pieces": []}
            answer = self._system.call("trust.redact_many", asked)
            found |= {batch[one["at"]]["at"] for one in answer["changed"]}
        return found

    def waiting(self, project: str) -> list[Json]:
        """Every note of the project that waits for a decision."""
        notes: list[Json] = []
        cursor: str | None = None
        while True:
            params = {"project_id": project, "limit": 200, "cursor": cursor}
            page = self._system.call("memory.list_probation", params)
            notes += page["items"]
            cursor = page["next_cursor"]
            if cursor is None:
                return notes

    def search(
        self,
        project: str,
        query: str,
        *,
        limit: int,
        for_ai: bool = True,
        among: list[str] | None = None,
    ) -> list[Json]:
        params: Json = {"project_id": project, "query": query, "for_ai": for_ai, "limit": limit}
        if among is not None:
            params["among"] = among
        hits: list[Json] = self._system.call("memory.fts_search", params)
        return hits

    def confirm_by_sessions(self, note_id: str, claim: str, sessions: list[str]) -> Json:
        """The answer has the note, and the claims that it comes after and does not end."""
        params = {"note_id": note_id, "content_sha256": claim, "sessions": sessions}
        done: Json = self._system.call("memory.approve_probation", params)
        return done

    def confirm(self, note_id: str, claim: str) -> Json:
        params = {"note_id": note_id, "content_sha256": claim}
        done: Json = self._person().call("memory.approve_probation", params)
        return done

    def reject(self, note_id: str, claim: str, reason: str) -> Json:
        params = {"note_id": note_id, "content_sha256": claim, "reason": reason}
        header: Json = self._person().call("memory.reject_probation", params)
        return header

    def _person(self) -> Caller:
        if self._owner is None:
            raise MemoryFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        return self._owner


def _batches(drafts: Iterable[Json]) -> Iterator[list[Json]]:
    batch: list[Json] = []
    size = 0
    for draft in drafts:
        length = len(json.dumps(draft, ensure_ascii=False).encode())
        if batch and (size + length > BATCH_BYTES or len(batch) >= BATCH_NOTES):
            yield batch
            batch, size = [], 0
        batch.append(draft)
        size += length
    if batch:
        yield batch
