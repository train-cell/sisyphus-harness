"""What a night has done, in `evals/nights/<day>.json` of the home: codes, numbers and names, and no
word of a conversation. The program of the night, `history` and the pages read it. It is written
before a step begins and after its end, so a night that was cut off says so."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any, Final

from harness_memory.distill.place import keep

from harness_evolve.clock import Clock, utc_text
from harness_evolve.errors import EvolveFailure
from harness_evolve.night.words import Said
from harness_evolve.observe.record import Json

FORMAT: Final = "night/1"
DAY: Final = re.compile(r"\d{4}-\d{2}-\d{2}")
FOLDER: Final = Path("evals") / "nights"
PROVE: Final = "prove"
PROPOSE: Final = "propose"
SHOW: Final = "reproduce"
STOPPED: Final = "stopped"


class Book:
    def __init__(self, app_home: Path, clock: Clock, night: str) -> None:
        if DAY.fullmatch(night) is None:
            raise EvolveFailure("ERR_NIGHT", "a night is named by its day, as 2026-12-27")
        self._place = app_home / FOLDER / f"{night}.json"
        self._clock = clock
        known = _read(self._place)
        self._told: Json = known or {
            **{"format": FORMAT, "night": night, "began_utc": utc_text(clock.now())},
            **{"ended_utc": None, "code": None, "said": None, "steps": []},
        }
        for step in self._told["steps"]:
            # Whoever worked here was killed.
            if step["result"] is None:
                step["result"] = STOPPED

    @property
    def told(self) -> Json:
        return self._told

    @property
    def steps(self) -> list[Json]:
        steps: list[Json] = self._told["steps"]
        return steps

    def has_ended(self, what: str) -> bool:
        """Whether this night has brought such a step to its end already."""
        return any(one["what"] == what and one["result"] != STOPPED for one in self.steps)

    @contextmanager
    def step(self, what: str, about: str, **more: Any) -> Iterator[Json]:
        """The step in the work. Whoever does it writes `result` and what it has used into it."""
        began = time.monotonic()
        step: Json = {
            **{"what": what, "about": about, "began_utc": utc_text(self._clock.now())},
            **{"seconds": None, "tokens": None, "cost_usd": None, "result": None, "why": None},
            **more,
        }
        self.steps.append(step)
        self._write()
        try:
            yield step
        except BaseException:
            step["result"] = STOPPED
            raise
        finally:
            step["seconds"] = round(time.monotonic() - began, 1)
            self._write()

    def leaves(self, said: Said) -> None:
        """What a reader hears as long as nobody has gone on."""
        self._told |= {"ended_utc": None, "code": said.code, "said": said.text}
        self._write()

    def end(self, said: Said) -> Json:
        self._told |= {"ended_utc": utc_text(self._clock.now()), "code": said.code}
        self._told["said"] = said.text
        self._write()
        return self._told

    def _write(self) -> None:
        self._place.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        keep(self._place, self._told)


def last_nights(app_home: Path, clock: Clock, days: int) -> dict[str, Json | None]:
    """The nights of the last days by their day, the newest first. One that cannot be read is None:
    it says nothing, and nobody may take it for a night in which nothing was spent."""
    since = (clock.now() - timedelta(days=days)).date().isoformat()
    places: Sequence[Path] = sorted((app_home / FOLDER).glob("*.json"), reverse=True)
    return {place.stem: _read(place) for place in places if place.stem >= since}


def _read(place: Path) -> Json | None:
    try:
        told = json.loads(place.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        # intentionally ignored: a night that nobody can read says nothing. The kernel knows what
        # was proposed and proven, and nothing is decided by this file.
        return None
    is_ours = isinstance(told, dict) and told.get("format") == FORMAT
    return told if is_ours and isinstance(told.get("steps"), list) else None
