"""Who writes a change of the program: a program that works in the checkout that it is given. Ours
is the harness itself (`harness_evolve.core.by_harness`).

It reads `{"step": "tests" | "patch", "tree": …, "order": …}` and answers `{"text": …, "tokens": …,
"cost_usd": …}`. What it says about its work does not count. What stands in the folder does.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Final

from harness_memory.distill.author import CommandAuthor, Written

from harness_evolve.core.pipeline import CoreAuthor
from harness_evolve.economics.amounts import Amount
from harness_evolve.errors import EvolveFailure
from harness_evolve.propose.writer import Model

# For each of the two steps.
SECONDS: Final = 3600.0
TOKENS: Final = 2_000_000


def by_command(
    command: list[str], model: Model, most: Amount, *, seconds: float = SECONDS
) -> CoreAuthor:
    asked = CommandAuthor(command, seconds=seconds)

    def write(step: str, tree: Path, order: str) -> Written:
        return asked.ask({"step": step, "tree": str(tree), "order": order})

    return CoreAuthor(model, most, write)


def from_file(told: dict[str, Any]) -> CoreAuthor:
    """The words of the program, the exact model behind it, and what both steps may use at most."""
    try:
        command, most_usd = told.pop("command"), told.pop("most_usd", None)
        tokens = told.pop("most_tokens", TOKENS)
        model = Model(**told)
    except (KeyError, TypeError):
        text = "wanted: command, provider_id, model_id, version, most_tokens, most_usd"
        raise EvolveFailure("ERR_AUTHOR", text) from None
    is_named = all(isinstance(one, str) and one for one in (model.model_id, model.version))
    is_command = isinstance(command, list) and all(isinstance(word, str) for word in command)
    is_price = most_usd is None or (type(most_usd) in (int, float) and 0 <= most_usd < math.inf)
    is_count = type(tokens) is int and tokens > 0
    if not (is_named and is_command and command and is_price and is_count):
        raise EvolveFailure("ERR_AUTHOR", "a word of the program, the model or a limit is missing")
    return by_command(command, model, Amount.of(most_usd, tokens, 0.0))
