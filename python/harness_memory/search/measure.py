"""How good a search is: how often the right note is among the first five (Hit@5), how high it
stands (mean reciprocal rank), and what it costs in time. The experiment on retrieval (§11.5, E4)
and the choice of the limits in `Limits` use this."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from statistics import fmean, median

from harness_memory.search.retriever import Answer


@dataclass(frozen=True, slots=True)
class Quality:
    questions: int
    hit_at_5: float
    mrr: float
    median_ms: float
    # Hits that must never be there. Anything but zero is a fault, whatever the other numbers say.
    leaks: int


def measure(
    ask: Callable[[str], Answer],
    questions: Iterable[tuple[str, str]],
    hidden: frozenset[str] = frozenset(),
) -> Quality:
    """Asks every question and looks for the note that answers it. `hidden` are notes that no answer
    may have."""
    ranks: list[int | None] = []
    times: list[float] = []
    leaks = 0
    for query, wanted in questions:
        answer = ask(query)
        found = [str(hit["note_id"]) for hit in answer.hits]
        ranks.append(found.index(wanted) + 1 if wanted in found else None)
        times.append(answer.latency_ms)
        leaks += len(hidden.intersection(found))
    if not ranks:
        return Quality(0, 0.0, 0.0, 0.0, 0)
    return Quality(
        questions=len(ranks),
        hit_at_5=fmean(rank is not None and rank <= 5 for rank in ranks),
        mrr=fmean(1 / rank if rank else 0.0 for rank in ranks),
        median_ms=median(times),
        leaks=leaks,
    )
