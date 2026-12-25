"""Tells the kernel what each attempt of a trial has shown, before the next one begins (H11, 4).

A journal belongs to the one who runs the trial. Whoever does not like its numbers could cut it off
and let the same command make the attempts once more. The kernel keeps what it was told, so the
second journal is not the one that it knows, and the gate refuses it.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.finished import run_so_far
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.record import Attempt
from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.client import KernelClient, KernelError
from harness_protocol.decode import encode_named

from harness_evolve.observe.record import Json

# The kernel knows another attempt under this number.
OTHER: Final = "ERR_COMMAND_CONFLICT"
CHANGED: Final = "ERR_EVIDENCE_CHANGED"


class Telling:
    """What was told once is not told again by the same process. For the kernel it is the same
    command, so a second time does no harm."""

    def __init__(self, system: KernelClient) -> None:
        self._system = system
        self._read: dict[Path, int] = {}
        self._told: set[tuple[str, int]] = set()

    def so_far(self, folder: Path) -> None:
        """Every run in the folder of a trial in which the versions take turns. The kernel does not
        know the runs from before, which only show what is usual."""
        for place in sorted(folder.glob(f"*/{JOURNAL}")):
            size = place.stat().st_size
            if size == 0 or self._read.get(place) == size:
                continue
            header, attempts, _ = run_so_far(place.parent)
            if header["identity"]["labels"]["experiment_id"] is not None:
                self.of(header["run"], attempts)
            self._read[place] = size

    def of(self, run: Mapping[str, Any], attempts: Iterable[Attempt]) -> None:
        """An attempt without a verdict gets one later, so it waits until then."""
        for item in attempts:
            run_id, number = run["arena_run_ids"][item.arm], item.record.attempt
            if item.ungraded or (run_id, number) in self._told:
                continue
            result = encode_named(ArenaAttempt.__name__, item.record)
            told: Json = {"arena_run_id": run_id, "result": result}
            try:
                wish = {"command_id": f"{run_id}.{number}", **told}
                self._system.call("arena.record_result", wish)
            except KernelError as problem:
                if problem.code != OTHER:
                    raise
                text = f"the kernel was told another result of the attempt {number} of {run_id}"
                raise ArenaError(CHANGED, text) from None
            self._told.add((run_id, number))
