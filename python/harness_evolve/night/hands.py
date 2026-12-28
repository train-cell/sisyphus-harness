"""With what the night works: this harness with one model of the person as an arm of the arena, and
another model as the critic. The program of the night makes the file from the settings of the
person (`packages/cli/src/daemon/night-hands.ts`). Which of them is used is decided here, because a
weakness belongs to the model in which it was seen."""

from __future__ import annotations

import json
import math
import socket
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.usage import PriceTable, load_prices

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import of_model
from harness_evolve.prove import Tried

ANSWER_S: Final = 3.0
WRONG: Final = "ERR_HANDS"


@dataclass(frozen=True, slots=True)
class Hand:
    """One model of the person. `arm` is an arm of the arena with `{part}` in its command."""

    # `provider/model`, as the person writes it.
    model: str
    arm: Json
    # Where its server listens on this computer, or None for another place.
    server: tuple[str, int] | None
    critic: tuple[str, ...]
    critic_model: str
    # The most dollars that one question to the critic may cost. None: nobody is paid for it.
    critic_most: float | None = None
    prices: Path | None = None

    @property
    def tried(self) -> Tried:
        return Tried(self.arm, is_live=not self.is_local)

    @property
    def is_local(self) -> bool:
        return self.arm.get("local") is True

    @property
    def is_free(self) -> bool:
        """Neither the model that works nor the one that judges costs anything."""
        return self.is_local and self.critic_most is None

    @property
    def model_id(self) -> str:
        return self.model.partition("/")[2]

    @property
    def price_table(self) -> PriceTable | None:
        return None if self.prices is None else load_prices(self.prices)

    def is_away(self) -> bool:
        """Whether nobody listens there. An attempt without a model would count against a change."""
        if self.server is None:
            return False
        try:
            socket.create_connection(self.server, timeout=ANSWER_S).close()
        except OSError:
            # intentionally ignored: that is the answer to the question
            return True
        return False


@dataclass(frozen=True, slots=True)
class Hands:
    all: tuple[Hand, ...]
    # Why there are not more of them: codes of `words.py`, each with the model and with what the arm
    # itself has said.
    without: tuple[tuple[str, str, str], ...] = ()

    def of_case(self, model_id: str | None, provider_id: str) -> Hand | None:
        """The model of a case, from the same provider when that is known. A case without a model
        gets the first one, which is the one that the person works with."""
        if model_id is None:
            return self.all[0] if self.all else None
        mine = [one for one in self.all if one.model_id == model_id]
        same = [one for one in mine if one.model == f"{provider_id}/{model_id}"]
        return next(iter(same or mine), None)

    def of_part(self, artifact_id: str) -> Hand | None:
        """A setting and a line of the prompt belong to one model, and their names say which one."""
        _, is_for_one, model = artifact_id.partition(".for-")
        if not is_for_one:
            return self.all[0] if self.all else None
        return next((one for one in self.all if of_model(one.model_id) == model), None)


NO_HANDS: Final = Hands(())


def hands_in(place: Path) -> Hands:
    try:
        told = json.loads(place.read_text(encoding="utf-8"))
        return Hands(
            tuple(_hand(one) for one in told["hands"]),
            tuple(
                (str(one["code"]), str(one["model"]), str(one.get("why", "")))
                for one in told["without"]
            ),
        )
    except (OSError, ValueError, KeyError, TypeError) as problem:
        raise EvolveFailure(WRONG, f"{place} does not say with what to work: {problem}") from None


def _hand(told: Mapping[str, Any]) -> Hand:
    server, prices, critic = told["server"], told["prices"], told["critic"]
    if not (critic and all(isinstance(word, str) and word for word in critic["command"])):
        raise ValueError("a critic is a list of words")
    most = critic["most_usd"]
    if most is not None and not (math.isfinite(most) and most >= 0):
        raise ValueError("most_usd is an amount of dollars, or null")
    return Hand(
        model=str(told["model"]),
        arm=dict(told["arm"]),
        server=None if server is None else (str(server["host"]), int(server["port"])),
        critic=tuple(critic["command"]),
        critic_model=str(critic["model"]),
        critic_most=None if most is None else float(most),
        prices=None if prices is None else Path(prices),
    )
