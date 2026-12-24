"""What the next comparison will probably cost (plan §10.5). The best that anybody knows is what the
earlier ones have used with the same model."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Final

from harness_evolve.economics.amounts import Amount
from harness_evolve.economics.used import OPEN, used_in

# So many attempts of all kinds of tasks show what one of them needs. A trial that was stopped soon
# after its beginning says nothing.
ENOUGH_ATTEMPTS: Final = 100
# The model, its settings and the tasks change with the months.
NEWEST: Final = 3


def each_attempt(app_home: Path, model_id: str | None) -> Amount | None:
    """What one attempt has used on average, in the dearest of the newest trials with this model.
    None when no trial says enough."""
    found: list[tuple[float, float | None]] = []
    for folder in _trials(app_home, model_id):
        used = used_in(folder)
        if used.tokens is None or used.attempts < ENOUGH_ATTEMPTS:
            continue
        cost = None if used.cost_usd is None else used.cost_usd / used.attempts
        found.append((used.tokens / used.attempts, cost))
        if len(found) == NEWEST:
            break
    if not found:
        return None
    costs = [cost for _, cost in found if cost is not None]
    dearest = max(costs) if len(costs) == len(found) else None
    return Amount.of(dearest, round(max(tokens for tokens, _ in found)))


def _trials(app_home: Path, model_id: str | None) -> list[Path]:
    """The trials that somebody has begun with this model, the newest first."""
    trials = app_home / "evals" / "trials"
    folders = [place.parent for place in trials.glob("*/arms.json")]
    mine = [one for one in folders if not one.name.startswith(OPEN) and _is_with(one, model_id)]
    return sorted(mine, key=lambda one: (one / "arms.json").stat().st_mtime, reverse=True)


def _is_with(folder: Path, model_id: str | None) -> bool:
    """An arm names its model with the provider in front of it, and a case does not."""
    try:
        arms = json.loads((folder / "arms.json").read_text(encoding="utf-8"))
        names = {str(one["model_id"]) for one in arms}
    except (ValueError, KeyError, TypeError):
        # intentionally ignored: a file that somebody has damaged says nothing about the costs.
        return False
    if not names or model_id is None:
        return False
    return all(name == model_id or name.endswith(f"/{model_id}") for name in names)
