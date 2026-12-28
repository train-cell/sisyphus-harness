"""What a night has done, in `evals/nights/<day>.json` of the home: codes, numbers and names, and no
word of a conversation. The program of the night, `history` and the pages read it. It is written
before a step begins and after its end, so a night that was cut off says so."""

from __future__ import annotations

import json
import math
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
# Something was missing or damaged, so nobody can go on with it as it is.
FAILED: Final = "failed"
NO_END: Final = frozenset({STOPPED, FAILED})
NEEDED: Final = frozenset({"what", "about", "result", "cost_usd"})
AMOUNTS: Final = ("cost_usd", "most_usd", "critic_most_usd")


class Book:
    def __init__(self, app_home: Path, clock: Clock, night: str) -> None:
        if DAY.fullmatch(night) is None:
            raise EvolveFailure("ERR_NIGHT", "a night is named by its day, as 2026-12-27")
        self._place = app_home / FOLDER / f"{night}.json"
        self._clock = clock
        known = _read(self._place)
        # Its dollars would be forgotten with the next word that is written into its place.
        self._is_damaged = known is None and self._place.exists()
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
        return any(one["what"] == what and one["result"] not in NO_END for one in self.steps)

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
            step["result"] = step["result"] or STOPPED
            raise
        finally:
            step["seconds"] = round(time.monotonic() - began, 1)
            self._write()

    def counts_critic(self, dollars: float) -> None:
        """The step in the work asks a critic that costs so much at most. Written down before it is
        asked, so a stop in the middle forgets nothing."""
        step = self.steps[-1]
        step["critic_most_usd"] = (step.get("critic_most_usd") or 0.0) + dollars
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
        if self._is_damaged:
            # Its new name begins with the day too, so it is found and does not read for a month.
            name = f"{self._place.stem}.damaged-{time.time_ns()}.json"
            self._place.rename(self._place.with_name(name))
            self._is_damaged = False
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
    steps = told.get("steps") if is_ours else None
    return told if isinstance(steps, list) and all(map(_is_step, steps)) else None


def _is_step(step: object) -> bool:
    """Whether everything is in it that somebody counts with."""
    if not (isinstance(step, dict) and step.keys() >= NEEDED):
        return False
    amounts = [step.get(name) for name in AMOUNTS]
    return all(
        one is None or (type(one) in (int, float) and math.isfinite(one) and one >= 0)
        for one in amounts
    )
