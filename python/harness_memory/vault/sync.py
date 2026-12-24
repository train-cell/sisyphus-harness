"""Brings the kernel's index in line with the files.

A round looks at every file and reads only the ones that changed since the last round, so it can run
before each search. That is how a wish like `ai: false` counts from the moment the file is saved.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any, Final

from harness_memory.errors import MemoryFailure
from harness_memory.vault import note
from harness_memory.vault.files import Found, Print, VaultFiles
from harness_memory.vault.index import Index

# More files than the list of one sync can name.
NOTES_LIMIT: Final = 20_000


@dataclass(frozen=True, slots=True)
class Problem:
    """A file that is not in the index, and why. A file that asks to stay hidden is no problem and
    is not named anywhere."""

    rel_path: str
    code: str
    reason: str


@dataclass(frozen=True, slots=True)
class Known:
    """What a file said when it was last read."""

    stored: str
    rel_path: str
    print: Print
    note_id: str = ""
    project: str = ""
    source_sha256: str = ""
    problem: Problem | None = None


@dataclass(slots=True)
class State:
    """What this process knows about the files and about what the kernel has of them."""

    files: dict[str, Known] = field(default_factory=dict)
    shut: list[Problem] = field(default_factory=list)
    by_id: dict[str, Known] = field(default_factory=dict)
    sent: dict[str, dict[str, str]] = field(default_factory=dict)
    refused: dict[str, tuple[str, Problem]] = field(default_factory=dict)
    is_sure: bool = False

    def problems(self) -> list[Problem]:
        broken = [file.problem for file in self.files.values() if file.problem]
        return sorted(
            [*self.shut, *broken, *_twins(self.files)[1], *(p for _, p in self.refused.values())],
            key=_by_path,
        )


def _by_path(problem: Problem) -> str:
    return problem.rel_path


class Sync:
    def __init__(self, files: VaultFiles, index: Index) -> None:
        self._files = files
        self._index = index
        self.state = State()

    def round(self) -> None:
        """One round. The caller holds the vault."""
        self._look()
        good, _ = _twins(self.state.files)
        self.state.by_id = {file.note_id: file for file in good}
        wanted: dict[str, dict[str, str]] = defaultdict(dict)
        for file in good:
            wanted[file.project][file.note_id] = file.source_sha256
        if self.state.is_sure and wanted == self.state.sent:
            return
        others = set(self.state.sent) if self.state.is_sure else self._index.projects()
        missed: set[str] = set()
        try:
            for project, stamps in wanted.items():
                if self.state.sent.get(project) != stamps:
                    missed |= self._send(project, stamps)
            # Projects that lost their last file.
            for project in sorted(others - set(wanted)):
                self._index.sync(project, [])
        except BaseException:
            self.doubt()
            raise
        # A file that changed before it was sent may change back, so its digest does not count as
        # sent.
        self.state.sent = {
            project: {note_id: sha for note_id, sha in stamps.items() if note_id not in missed}
            for project, stamps in wanted.items()
        }
        ids = {note_id: sha for stamps in wanted.values() for note_id, sha in stamps.items()}
        self.state.refused = {
            note_id: entry
            for note_id, entry in self.state.refused.items()
            if ids.get(note_id) == entry[0]
        }
        self.state.is_sure = True

    def doubt(self) -> None:
        """The next round asks the kernel about every project again."""
        self.state.is_sure = False
        self.state.sent = {}

    def _look(self) -> None:
        found, shut = self._files.walk()
        self.state.shut = [Problem(one.rel_path, "ERR_NOTE_PATH", one.reason) for one in shut]
        if len(found) > NOTES_LIMIT:
            raise MemoryFailure("ERR_VAULT_FULL", f"the vault has more than {NOTES_LIMIT} notes")
        before, self.state.files = self.state.files, {}
        for file in found:
            known = before.get(file.stored)
            if known is None or known.print != file.print:
                known = self._read(file)
            if known is not None:
                self.state.files[file.stored] = known

    def _read(self, file: Found) -> Known | None:
        """What the file says, or None when it asks to stay hidden or has gone."""
        try:
            data, seen = self._files.read(file.stored)
            found = note.read(file.rel_path, data)
            if found is None:
                return Known(file.stored, file.rel_path, seen)
            found.draft()
        except MemoryFailure as failure:
            if failure.code == "ERR_NOTE_GONE":
                return None
            problem = Problem(file.rel_path, failure.code, failure.message)
            # A busy file is read again in the next round.
            seen = file.print if failure.code != "ERR_NOTE_BUSY" else Print(0, 0, 0, 0, 0)
            return Known(file.stored, file.rel_path, seen, problem=problem)
        return Known(
            file.stored, file.rel_path, seen, found.note_id, found.project, found.source_sha256
        )

    def _send(self, project: str, stamps: dict[str, str]) -> set[str]:
        """Sends what the kernel wants of one project. Returns the notes that changed before they
        could be sent."""
        answer = self._index.sync(project, sorted(stamps.items()))
        news = [note_id for note_id in answer["wanted"] if self._is_news(note_id, stamps)]
        missed: set[str] = set()
        for refusal in self._index.send(project, self._drafts(news, missed)):
            problem = Problem(refusal["rel_path"], refusal["code"], refusal["message"])
            self.state.refused[refusal["note_id"]] = (stamps.get(refusal["note_id"], ""), problem)
        return missed

    def _is_news(self, note_id: str, stamps: dict[str, str]) -> bool:
        """The kernel asks again for a note that it refused. The same bytes would be refused
        again."""
        before = self.state.refused.get(note_id)
        if before is not None and before[0] == stamps[note_id]:
            return False
        self.state.refused.pop(note_id, None)
        return True

    def _drafts(self, note_ids: list[str], missed: set[str]) -> Iterator[dict[str, Any]]:
        for note_id in note_ids:
            known = self.state.by_id[note_id]
            try:
                data, _ = self._files.read(known.stored)
                found = note.read(known.rel_path, data)
            except MemoryFailure:
                found = None  # intentionally ignored: it changed just now; the next round sees it
            if found is not None and found.source_sha256 == known.source_sha256:
                yield found.draft()
            else:
                missed.add(note_id)


def _twins(files: dict[str, Known]) -> tuple[list[Known], list[Problem]]:
    """The notes whose ID and path belong to them alone, and a problem for each of the others.
    Nobody can say which of two files with one ID is the note, so none of them is."""
    ids: dict[str, list[Known]] = defaultdict(list)
    paths: dict[str, list[Known]] = defaultdict(list)
    for file in files.values():
        if file.note_id:
            ids[file.note_id].append(file)
            paths[file.rel_path].append(file)
    good, problems = [], []
    for file in files.values():
        if not file.note_id:
            continue
        if len(ids[file.note_id]) > 1:
            reason = f"{len(ids[file.note_id])} files have the ID {file.note_id}; give each its own"
            problems.append(Problem(file.rel_path, "ERR_NOTE_TWICE", reason))
        elif len(paths[file.rel_path]) > 1:
            reason = "two files have this name, with composed and with separate accents"
            problems.append(Problem(file.rel_path, "ERR_NOTE_TWICE", reason))
        else:
            good.append(file)
    return good, problems
