"""Finding notes, in steps that go only as far as needed (plan §9.1, H7).

First the words, which cost nothing: the kernel answers with notes that have the words of the
question, then other forms of them, then some of them. When that is too little, the search by
meaning adds notes that say the same in other words. When the best answers are close or contradict
each other, a few of them are read piece by piece. Every hit says why it is there, and the answer
says how far the search went and what it could not do.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import partial
from typing import Final

from harness_memory.errors import MemoryFailure
from harness_memory.search.embedding import Embedder, Vector, likeness
from harness_memory.search.vectors import Near, Vectors, pieces_of
from harness_memory.vault import note
from harness_memory.vault.index import Json
from harness_memory.vault.vault import Vault

MODES: Final = ("auto", "keyword", "hybrid", "deep")
PASSAGE_LETTERS: Final = 1000


@dataclass(frozen=True, slots=True)
class Limits:
    """When a step is enough. The defaults are guesses that lean to the cheap side, until an
    experiment with a real embedding model sets them (docs/guides/MEMORY.md)."""

    # The kernel scores all words of the question from 0.4 up, and only some of them below.
    enough: float = 0.4
    # Less alike than this is another subject.
    floor: float = 0.45
    # Two best hits that are closer than this are read again.
    close: float = 0.05
    # How many notes the search by meaning asks the kernel about.
    near: int = 40
    # How many notes are read piece by piece, and how large a piece is.
    read: int = 12
    piece_letters: int = 280
    pieces: int = 8


@dataclass(slots=True)
class Answer:
    """The hits (contract `MemoryHit`), best first, and what the reader has to know about them."""

    hits: list[Json]
    # The step that the search ended with.
    mode: str = "keyword"
    # What was not possible, and which hits contradict each other. For the AI and for the person.
    remarks: list[str] = field(default_factory=list)
    # Groups of notes that answer the same question differently. None of them is chosen.
    contradictions: list[list[str]] = field(default_factory=list)
    top_score: float = 0.0
    latency_ms: float = 0.0


@dataclass(slots=True)
class _Candidate:
    """A hit while it is weighed: what the words say about it, and how alike it is in meaning."""

    hit: Json
    words: float
    said: str
    near: Near | None = None
    how: float = 0.0

    def weighed(self, mode: str) -> Json:
        """The hit with its score. Half of it is the words and half is the meaning, so that the
        reason can be told in one line."""
        parts = [self.said] if self.said else []
        if self.how > 0:
            parts.append(f"alike in meaning ({self.how:.2f})")
        score = self.hit["score"] | {
            "semantic": self.how,
            "fused": 0.5 * self.words + 0.5 * self.how,
            "reason": " and ".join(parts),
        }
        return self.hit | {"search_mode": mode, "score": score}


class Retriever:
    def __init__(
        self,
        vault: Vault,
        vectors: Vectors | None = None,
        embedder: Embedder | None = None,
        limits: Limits | None = None,
    ) -> None:
        self._vault = vault
        self._vectors = vectors
        self._embedder = embedder
        self.limits = limits or Limits()

    def search(self, project: str, query: str, *, mode: str = "auto", limit: int = 8) -> Answer:
        """Answers a question for the AI. Only notes of this project that are in force are looked
        at."""
        if mode not in MODES:
            raise MemoryFailure("ERR_SCHEMA_ENUM", f"the modes are {', '.join(MODES)}")
        started = time.perf_counter()
        answer = Answer(self._certain(partial(self._by_words, project, query, limit)))
        needs_more = self._is_little(answer.hits) or _disagree(answer.hits)
        if mode in ("hybrid", "deep") or (mode == "auto" and needs_more):
            asked = self._question(query, answer, is_wanted=mode != "auto")
            if asked is not None:
                candidates = self._by_meaning(project, query, asked, limit)
                _rank(answer, candidates, "hybrid", limit)
                if mode == "deep" or (mode == "auto" and self._is_close(answer.hits)):
                    self._read_again(project, asked, candidates, answer, limit)
        self._name_contradictions(answer)
        answer.top_score = answer.hits[0]["score"]["fused"] if answer.hits else 0.0
        answer.latency_ms = (time.perf_counter() - started) * 1000
        return answer

    def still_there(self, project: str, note_ids: list[str]) -> list[str]:
        """Which of these notes the AI may still see. A conversation that goes on, or that was
        forked, asks this about the notes that it was shown."""
        seen: list[str] = []
        for start in range(0, len(note_ids), 100):
            part = note_ids[start : start + 100]
            hits = self._certain(partial(self._among, project, "", part))
            seen += [hit["note_id"] for hit in hits]
        return [note_id for note_id in note_ids if note_id in seen]

    # Step 1: the words

    def _by_words(self, project: str, query: str, limit: int) -> list[Json]:
        return self._vault.index.search(project, query, limit=limit)

    def _is_little(self, hits: list[Json]) -> bool:
        return not hits or hits[0]["score"]["fused"] < self.limits.enough

    # Step 2: the meaning

    def _question(self, query: str, answer: Answer, *, is_wanted: bool) -> Vector | None:
        """The vector of the question, or None with the reason in the answer."""
        if self._embedder is None or self._vectors is None:
            if is_wanted or not answer.hits:
                answer.remarks.append(
                    "Only words were searched: no embedding model is set up, so notes that say the"
                    " same in other words are not found."
                )
            return None
        try:
            if self._embedder.ready():
                return self._embedder.embed([query])[0]
            reason = "the embedding server does not answer"
        except MemoryFailure as failure:
            reason = failure.message
        answer.remarks.append(f"Only words were searched: {reason}.")
        return None

    def _by_meaning(self, project: str, query: str, asked: Vector, limit: int) -> list[_Candidate]:
        """The notes that have the words, and the ones that are alike in meaning, each weighed by
        both."""
        assert self._embedder is not None and self._vectors is not None
        nearest = self._vectors.nearest(
            project, self._embedder.name, asked, most=self.limits.near, floor=self.limits.floor
        )
        candidates: list[_Candidate] = []

        def both() -> list[Json]:
            # A vector of an older text says nothing about the note that is there now.
            sources = self._vault.stamps().get(project, {})
            near = {
                entry.note_id: entry
                for entry in nearest
                if sources.get(entry.note_id) == entry.source_sha256
            }
            worded = self._by_words(project, query, max(limit, self.limits.read))
            candidates[:] = [
                _Candidate(
                    hit,
                    hit["score"]["fused"],
                    hit["score"]["reason"],
                    near.pop(hit["note_id"], None),
                )
                for hit in worded
            ]
            alike = self._among(project, query, list(near))
            passages = self._passages([near[hit["note_id"]] for hit in alike])
            for hit, passage in zip(alike, passages, strict=True):
                # The kernel was asked about this note by its ID, so its score says nothing about
                # the words.
                hit["score"] |= {"lexical": 0.0, "exact_terms": 0.0}
                hit["passage"] = passage or hit["passage"]
                candidates.append(_Candidate(hit, 0.0, "", near[hit["note_id"]]))
            return [candidate.hit for candidate in candidates]

        certain = {hit["note_id"] for hit in self._certain(both)}
        for candidate in candidates:
            candidate.how = candidate.near.likeness if candidate.near else 0.0
        return [candidate for candidate in candidates if candidate.hit["note_id"] in certain]

    def _among(self, project: str, query: str, note_ids: list[str]) -> list[Json]:
        if not note_ids:
            return []
        return self._vault.index.search(project, query, limit=100, among=note_ids)

    def _passages(self, places: list[Near]) -> list[str]:
        """The piece of each note that is like the question. It is empty when a stored secret stands
        in the note: a piece can begin or end in the middle of it, and nobody could hide the rest
        any more. The kernel hides secrets before it cuts, so its passage stays then."""
        found = [self._vault.text(near.note_id) for near in places]
        bodies = [note.body if note else "" for note in found]
        closed = self._vault.index.with_secrets(bodies)
        return [
            "" if at in closed else body[near.start : near.stop].strip()[:PASSAGE_LETTERS]
            for at, (near, body) in enumerate(zip(places, bodies, strict=True))
        ]

    # Step 3: a closer look at a few

    def _is_close(self, hits: list[Json]) -> bool:
        if len(hits) < 2:
            return False
        gap = hits[0]["score"]["fused"] - hits[1]["score"]["fused"]
        return gap < self.limits.close or _disagree(hits)

    def _read_again(
        self, project: str, asked: Vector, candidates: list[_Candidate], answer: Answer, limit: int
    ) -> None:
        """Reads the best notes in small pieces and ranks them by the piece that fits best."""
        assert self._embedder is not None
        best = {hit["note_id"] for hit in answer.hits[: self.limits.read]}
        few = [candidate for candidate in candidates if candidate.hit["note_id"] in best]
        pieces: list[tuple[_Candidate, str]] = []
        bodies: dict[str, str] = {}
        with self._vault.fresh():
            for candidate in few:
                found = self._vault.text(candidate.hit["note_id"])
                if found is None:
                    continue
                bodies[candidate.hit["note_id"]] = found.body
                near = candidate.near
                is_same = near is not None and near.source_sha256 == found.source_sha256
                text = found.body[near.start : near.stop] if near and is_same else found.body
                cuts = pieces_of(text, self.limits.piece_letters, apart=True)[: self.limits.pieces]
                pieces += [(candidate, text[start:stop].strip()) for start, stop in cuts]
        pieces = [(candidate, text) for candidate, text in pieces if text]
        try:
            vectors = self._embedder.embed([text for _, text in pieces])
        except MemoryFailure as failure:
            answer.remarks.append(f"The best notes were not read again: {failure.message}.")
            return
        names = list(bodies)
        closed = {names[at] for at in self._vault.index.with_secrets(list(bodies.values()))}
        for candidate in few:
            candidate.how = 0.0
        for (candidate, text), vector in zip(pieces, vectors, strict=True):
            how = likeness(asked, vector)
            if how > candidate.how:
                candidate.how = how
                if not candidate.said and candidate.hit["note_id"] not in closed:
                    candidate.hit["passage"] = text[:PASSAGE_LETTERS]
        still = self.still_there(project, sorted(best))
        _rank(answer, [one for one in few if one.hit["note_id"] in still], "deep", limit)

    # Shared

    def _certain(self, ask: Callable[[], list[Json]]) -> list[Json]:
        """Asks with the index in line with the files, and once more when a file changed under the
        answer."""
        for _ in range(3):
            with self._vault.fresh():
                hits: list[Json] = ask()
                if all(self._vault.is_unchanged(hit["note_id"]) for hit in hits):
                    return hits
        return [hit for hit in hits if self._vault.is_unchanged(hit["note_id"])]

    def _name_contradictions(self, answer: Answer) -> None:
        for hit in answer.hits:
            others = hit.get("conflicts_with", [])
            group = sorted({hit["note_id"], *others})
            if others and group not in answer.contradictions:
                answer.contradictions.append(group)
        for group in answer.contradictions:
            answer.remarks.append(
                f"{len(group)} notes answer the same question differently ({', '.join(group)})."
                " Do not choose one: say that they disagree, or ask."
            )

    # Making the vectors

    def learn(self, *, most: int = 64) -> int:
        """Makes vectors for notes that have none, at most this many. Returns how many are left. For
        idle time."""
        if self._embedder is None or self._vectors is None or not self._embedder.ready():
            return 0
        model = self._embedder.name
        todo: list[tuple[str, note.Note]] = []
        left = 0
        with self._vault.fresh():
            stamps = self._vault.stamps()
            for project in self._vectors.projects() - set(stamps):
                self._vectors.drop_project(project)
            for project, sources in stamps.items():
                known = self._vectors.known(project, model)
                gone = [
                    note_id for note_id, source in known.items() if sources.get(note_id) != source
                ]
                shown = self._shown(project, sorted(sources))
                self._vectors.drop([*gone, *(note_id for note_id in known if note_id not in shown)])
                new = [note_id for note_id in shown if known.get(note_id) != sources[note_id]]
                for note_id in new:
                    found = self._vault.text(note_id) if len(todo) < most else None
                    if found is None:
                        left += 1
                    else:
                        todo.append((project, found))
        for project, found in todo:
            cuts = pieces_of(found.body)
            texts = [f"{found.title}\n\n{found.body[start:stop]}" for start, stop in cuts]
            pieces = [
                (*cut, vector)
                for cut, vector in zip(cuts, self._embedder.embed(texts), strict=True)
            ]
            with self._vault.files.alone():
                # The model took its time. A note that was forgotten, hidden or changed meanwhile
                # leaves no vector.
                if self._vault.is_unchanged(found.note_id):
                    self._vectors.put(project, model, (found.note_id, found.source_sha256), pieces)
        return left

    def _shown(self, project: str, note_ids: list[str]) -> list[str]:
        shown: list[str] = []
        for start in range(0, len(note_ids), 100):
            shown += [
                hit["note_id"] for hit in self._among(project, "", note_ids[start : start + 100])
            ]
        return shown


def _disagree(hits: list[Json]) -> bool:
    """Whether the best two answer the same question differently."""
    return len(hits) > 1 and hits[1]["note_id"] in hits[0].get("conflicts_with", [])


def _rank(answer: Answer, candidates: list[_Candidate], mode: str, limit: int) -> None:
    """Puts the weighed hits into the answer: the best first, and of two equal ones the newer."""
    hits = sorted((one.weighed(mode) for one in candidates), key=lambda hit: str(hit["note_id"]))
    hits.sort(key=lambda hit: str(hit["valid_from"]), reverse=True)
    hits.sort(key=lambda hit: -float(hit["score"]["fused"]))
    answer.hits = hits[:limit]
    answer.mode = mode
