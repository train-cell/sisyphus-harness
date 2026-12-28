"""The answer of a model that writes a change, kept from the moment when it is asked until its trial
has an end.

A stop in between loses no answer that somebody has paid for, and asks nobody more often than the
money was set aside for. That is once, if the caller does not say something else. It lies in a file
beside the unfinished candidates, in the home that no run may read.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable
from dataclasses import asdict
from pathlib import Path
from typing import Final

from harness_memory.distill.author import Written
from harness_memory.distill.place import keep

_ENDING: Final = ".answer.json"
# How often it was asked. An older file has `true` there, which counts as one.
_ASKED: Final = "asked"
_LOST: Final = "lost"


class LostAnswer(Exception):
    """It was asked, and the program was stopped before the answer was kept."""


def answer_of(app_home: Path, run_id: str, ask: Callable[[], Written]) -> Written:
    """What was answered in this run, also before a stop."""
    return answer_in(app_home, run_id, ask, times=1)[0]


def answer_in(
    app_home: Path, run_id: str, ask: Callable[[], Written], *, times: int
) -> tuple[Written, int]:
    """The same when the money is there for `times` answers. The number says how many of them were
    lost before, and nobody knows what those have used."""
    place = _place(app_home, run_id)
    lost = 0
    if place.is_file():
        kept = json.loads(place.read_text(encoding="utf-8"))
        if _ASKED not in kept:
            return Written(kept["text"], kept["tokens"], kept["cost_usd"]), kept.get(_LOST, 0)
        lost = int(kept[_ASKED])
        if lost >= times:
            raise LostAnswer
    place.parent.mkdir(mode=0o700, exist_ok=True)
    keep(place, {_ASKED: lost + 1})
    written = ask()
    keep(place, {**asdict(written), _LOST: lost})
    return written, lost


def forget(app_home: Path, run_id: str) -> None:
    """Its trial has an end, or its text is in the store."""
    _place(app_home, run_id).unlink(missing_ok=True)


def forget_others(app_home: Path, open_runs: Iterable[str]) -> None:
    """Takes away what a stop has left after the end of a trial. `open_runs` still need theirs."""
    needed = tuple(open_runs)
    # `keep` writes beside the file first, under the same name with another ending.
    for place in (app_home / "candidates").glob("*.answer.*"):
        run_id = place.name.rpartition(".answer.")[0]
        # An author with more than one step has an answer for each, below the name of the run.
        if not any(run_id == name or run_id.startswith(f"{name}.") for name in needed):
            place.unlink(missing_ok=True)


def _place(app_home: Path, run_id: str) -> Path:
    return app_home / "candidates" / f"{run_id}{_ENDING}"
