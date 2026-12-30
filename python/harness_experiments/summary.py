"""The numbers of each arm, each kind for itself (plan §11.6): success, time, fresh, cached and
written tokens, money, repeats, helpers, and what the experiment itself has cost."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from harness_experiments.measures import percentile, together
from harness_experiments.result import MAIN, AttemptNumbers, Result

SOLVED, TIMED_OUT = "solved", "timeout"


def _sum(items: Sequence[AttemptNumbers], name: str) -> float | None:
    """One unknown attempt makes the sum unknown. It is not zero."""
    values = [getattr(item, name) for item in items]
    return None if None in values or not values else sum(values)


def _middle(items: Sequence[AttemptNumbers], name: str) -> float | None:
    values = [getattr(item, name) for item in items]
    return None if None in values else percentile(values, 0.5)


def _special(items: Sequence[AttemptNumbers], name: str) -> float | None:
    """An attempt without an account could have had any number, so the arm has none either. With an
    account and without the number, the number does not belong to the task."""
    if any(item.program_ms is None for item in items):
        return None
    return together(name, [item.specials[name] for item in items])


def arm_numbers(result: Result, arm: str) -> dict[str, Any]:
    items = result.of(arm)
    return {
        "arm": arm,
        "role": result.settings["arms"][arm]["role"],
        "what": result.settings["arms"][arm]["what"],
        "attempts": len(items),
        "solved": sum(item.outcome == SOLVED for item in items),
        "timed_out": sum(item.outcome == TIMED_OUT for item in items),
        "incidents": sum(item.incident for item in items),
        "program_ms_middle": _middle(items, "program_ms"),
        "fresh_tokens": _sum(items, "fresh_tokens"),
        "cached_tokens": _sum(items, "cached_tokens"),
        "output_tokens": _sum(items, "output_tokens"),
        "usd": _sum(items, "usd"),
        "turns": _sum(items, "turns"),
        "calls": _sum(items, "calls"),
        "repeated": _sum(items, "repeated"),
        "repairs": _sum(items, "repairs"),
        "helpers": _sum(items, "helpers"),
        "around_ms": _sum(items, "around_ms"),
        "specials": {name: _special(items, name) for name in result.settings["specials"]},
    }


def task_numbers(result: Result, arm: str, task: str) -> dict[str, float | None]:
    """The middle attempt of a task, so that one slow moment of the computer does not show."""
    items = [item for item in result.of(arm) if item.task == task]
    return {
        "attempts": len(items),
        "solved": sum(item.outcome == SOLVED for item in items),
        **{name: _middle(items, name) for name in ("tokens", "calls", "program_ms")},
    }


def overhead(result: Result) -> dict[str, float | None]:
    """The time of the experiment itself. `around_ms` belongs to the arms, and `arena_ms` is what
    is left: copies of the tasks, watching, graders. The earlier run is a cost of it too."""
    program = _sum(result.attempts, "program_ms")
    around = _sum(result.attempts, "around_ms")
    elapsed = sum(run.elapsed_ms for run in result.runs)
    earlier = [item for item in result.attempts if item.part != MAIN]
    return {
        "elapsed_ms": elapsed,
        "program_ms": program,
        "around_ms": around,
        "arena_ms": None if program is None or around is None else elapsed - program - around,
        "earlier_attempts": len(earlier),
        "earlier_usd": _sum(earlier, "usd"),
    }


def left_out(result: Result) -> list[dict[str, Any]]:
    """Attempts that do not count, and attempts that ended early, each with its reason."""
    return [
        {
            "part": item.part,
            "arm": item.arm,
            "task": item.task,
            "repetition": item.repetition,
            "counts_as_failure": not item.incident,
            "why": item.why,
        }
        for item in result.attempts
        if item.why is not None
    ]


def plain(result: Result) -> dict[str, Any]:
    """Everything that a surface shows, without a path of the computer."""
    verdicts = {name: result.verdict(name) for name in result.role("candidate")}
    settings = result.settings
    return {
        "id": result.id,
        "title": settings["title"],
        "question": settings["question"],
        "status": result.status,
        # The names of the models of the person, and none when they are played.
        "asked": [model["name"] for model in result.protocol["live"]["models"]]
        if result.is_live
        else [],
        "is_quick": result.protocol["is_quick"],
        "registered_utc": result.registered_utc,
        "registration_sha256": result.registration_sha256,
        "primary": settings["measure"]["primary"],
        "tasks": len(result.protocol["tasks"]),
        "repetitions": result.protocol["repetitions"],
        "arms": [arm_numbers(result, name) for name in result.arms],
        "verdicts": [
            {"candidate": name, "verdict": word, "reasons": list(reasons)}
            for name, (word, reasons) in verdicts.items()
        ],
        "overhead": overhead(result),
        "preparation": result.preparation,
        "left_out": left_out(result),
    }
