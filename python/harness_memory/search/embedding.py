"""Turning text into vectors, for the search by meaning. It is optional: the harness starts no
server and loads no model, and asks only a server on this machine that the owner named and that
answers already.
"""

from __future__ import annotations

import http.client
import ipaddress
import json
import math
from array import array
from dataclasses import dataclass
from typing import Any, Final, Protocol
from urllib.parse import urlsplit

from harness_memory.errors import MemoryFailure

ANSWER_LIMIT: Final = 32 << 20
READY_SECONDS: Final = 1.0
EMBED_SECONDS: Final = 30.0
BATCH: Final = 16

type Vector = array[float]


class Embedder(Protocol):
    """The port. `name` belongs to the vectors: those of another model are never compared."""

    @property
    def name(self) -> str: ...

    def ready(self) -> bool:
        """Whether it answers now. It is asked before each use and never waits long."""
        ...

    def embed(self, texts: list[str]) -> list[Vector]:
        """One vector of length one for each text, or a MemoryFailure."""
        ...


@dataclass(frozen=True, slots=True)
class LocalEmbedder:
    """A server on this machine that speaks the usual `/v1/embeddings`."""

    url: str
    model: str

    def __post_init__(self) -> None:
        parts = urlsplit(self.url)
        if (
            parts.scheme != "http"
            or parts.username
            or parts.password
            or parts.query
            or parts.fragment
        ):
            raise MemoryFailure(
                "ERR_EMBEDDER", "the address is http://127.0.0.1:port, without a password"
            )
        try:
            is_here = ipaddress.ip_address(parts.hostname or "").is_loopback
        except ValueError:
            is_here = False
        if not is_here or parts.port is None:
            # A name could lead anywhere, and the notes must not leave this machine.
            raise MemoryFailure("ERR_EMBEDDER", "the server is on this machine: 127.0.0.1 or [::1]")

    @property
    def name(self) -> str:
        return self.model

    def ready(self) -> bool:
        try:
            listed = self._ask("GET", "/v1/models", None, READY_SECONDS)
        except MemoryFailure:
            return False
        models = listed.get("data") if isinstance(listed, dict) else None
        return isinstance(models, list) and any(
            isinstance(entry, dict) and entry.get("id") == self.model for entry in models
        )

    def embed(self, texts: list[str]) -> list[Vector]:
        vectors: list[Vector] = []
        for start in range(0, len(texts), BATCH):
            part = texts[start : start + BATCH]
            answer = self._ask(
                "POST", "/v1/embeddings", {"model": self.model, "input": part}, EMBED_SECONDS
            )
            vectors += _vectors(answer, len(part))
        return vectors

    def _ask(self, method: str, path: str, body: dict[str, Any] | None, seconds: float) -> Any:
        parts = urlsplit(self.url)
        # http.client follows no redirect and knows no proxy, so the text goes to this address only.
        connection = http.client.HTTPConnection(parts.hostname or "", parts.port, timeout=seconds)
        try:
            data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
            headers = {"Content-Type": "application/json"} if data else {}
            connection.request(method, parts.path.rstrip("/") + path, data, headers)
            answer = connection.getresponse()
            text = answer.read(ANSWER_LIMIT + 1)
            if answer.status != 200 or len(text) > ANSWER_LIMIT:
                raise MemoryFailure(
                    "ERR_EMBEDDER", f"the embedding server answered {answer.status}"
                )
            return json.loads(text)
        except (OSError, http.client.HTTPException, ValueError, RecursionError) as problem:
            kind = type(problem).__name__
            raise MemoryFailure(
                "ERR_EMBEDDER", f"no answer from the embedding server ({kind})"
            ) from None
        finally:
            connection.close()


def _vectors(answer: Any, count: int) -> list[Vector]:
    entries = answer.get("data") if isinstance(answer, dict) else None
    if not isinstance(entries, list) or len(entries) != count:
        raise MemoryFailure("ERR_EMBEDDER", "the embedding server did not answer for every text")
    found: dict[int, Vector] = {}
    for place, entry in enumerate(entries):
        index = entry.get("index", place) if isinstance(entry, dict) else None
        numbers = entry.get("embedding") if isinstance(entry, dict) else None
        if not isinstance(index, int) or not isinstance(numbers, list):
            raise MemoryFailure(
                "ERR_EMBEDDER", "the answer of the embedding server is not readable"
            )
        found[index] = unit(numbers)
    if sorted(found) != list(range(count)) or len({len(vector) for vector in found.values()}) != 1:
        raise MemoryFailure("ERR_EMBEDDER", "the vectors of one answer do not belong together")
    return [found[index] for index in range(count)]


def unit(numbers: list[Any]) -> Vector:
    """The vector with length one, so that a product of two is their likeness."""
    if not numbers or not all(isinstance(number, int | float) for number in numbers):
        raise MemoryFailure("ERR_EMBEDDER", "a vector is a list of numbers")
    length = math.hypot(*numbers)
    if not math.isfinite(length) or length == 0:
        raise MemoryFailure("ERR_EMBEDDER", "a vector has no length")
    return array("f", (number / length for number in numbers))


def likeness(one: Vector, other: Vector) -> float:
    """From 0 (nothing in common) to 1 (the same)."""
    if len(one) != len(other):
        return 0.0
    return min(1.0, max(0.0, math.sumprod(one, other)))
