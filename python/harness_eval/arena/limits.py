"""Tighter limits for one run (plan §11.4, decision D17).

The limits in a task file are wide enough for every arm. The bounds of a comparison of cost hold
only where no attempt can use more than a few times what its task usually takes. So a run may bring
a file that names every task of its suite:

    {"py-bug": {"time_limit_s": 30, "token_limit": 9000}}

It can only tighten the limits of a task, and a name that is there twice is refused. The limits
stand in the header of the journal, and a run goes on only with the same ones. The time is enforced:
the runner stops the arm. The tokens are judged after the attempt, because the runner does not see
them while a program works.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.task import Suite, Task

FIELDS = ("time_limit_s", "token_limit")
Limits = Mapping[str, Mapping[str, int]]


def load_limits(path: Path) -> Limits:
    try:
        text = path.read_text(encoding="utf-8")
        entries: Any = json.loads(text, object_pairs_hook=_once)
    except (OSError, ValueError) as error:
        raise ArenaError(
            "ERR_LIMITS_FILE", "the file of limits is no JSON with each name once"
        ) from error
    if not isinstance(entries, dict) or not entries or not all(map(_is_limit, entries.values())):
        raise ArenaError(
            "ERR_LIMITS_FILE",
            f"the file of limits has {' and '.join(FIELDS)}, whole numbers from 1, for each task",
        )
    return entries


def _once(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """JSON lets the last of two equal names win in silence. A reader may have seen the first."""
    found = dict(pairs)
    if len(found) != len(pairs):
        raise ValueError("a name is there twice")
    return found


def _is_limit(entry: object) -> bool:
    return (
        isinstance(entry, dict)
        and set(entry) == set(FIELDS)
        and all(type(value) is int and value > 0 for value in entry.values())
    )


def with_limits(suite: Suite, limits: Limits) -> Suite:
    """The same suite, with the limits that hold in this run."""
    unknown = sorted(set(limits) - {task.spec.id for task in suite.tasks})
    if unknown:
        raise ArenaError("ERR_LIMITS_TASK", f"the suite has no task {unknown[0]}")
    return replace(suite, tasks=tuple(_limited(task, limits) for task in suite.tasks))


def _limited(task: Task, limits: Limits) -> Task:
    name = task.spec.id
    if name not in limits:
        raise ArenaError("ERR_LIMITS_TASK", f"there is no limit for the task {name}")
    for field in FIELDS:
        if limits[name][field] > getattr(task.spec, field):
            raise ArenaError("ERR_LIMITS_TASK", f"{field} of {name} is above that of the task")
    time_limit_s, token_limit = (limits[name][field] for field in FIELDS)
    spec = replace(task.spec, time_limit_s=time_limit_s, token_limit=token_limit)
    return replace(task, spec=spec)


def limits_of(suite: Suite) -> dict[str, dict[str, int]]:
    """The limits that hold for each task, for the record of the run."""
    return {
        task.spec.id: {field: getattr(task.spec, field) for field in FIELDS} for task in suite.tasks
    }
