"""Results with numbers that a test chooses, as if an experiment had been run with them. Each task
is a family of its own, so that there can be enough of them for a verdict.

stands in: for the attempts of a real run. A verdict needs 125 pairs in 29 families, and that many
real runs of the program take about half an hour. Only the numbers are made up: the result, the
statistics of the Arena and the report that get them are the real ones. `test_run.py` shows with
real runs that the numbers of an attempt arrive there."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from harness_eval.stats import TaskFacts
from harness_experiments.result import EARLIER, MAIN, AttemptNumbers, Result, RunFacts

SUITE = "a" * 64
ARMS = ("baseline", "baseline-again", "other")
# (arm, task number, repetition) -> tokens and whether it was solved
Tokens = Callable[[str, int, int], tuple[int, bool]]


def attempt(part: str, number: int, arm: str, task: int, turn: int, **more: Any) -> AttemptNumbers:
    values: dict[str, Any] = {
        "outcome": "solved",
        "incident": False,
        "isolation": None,
        "fresh_tokens": 1000,
        "cached_tokens": 0,
        "output_tokens": 0,
        "usd": 0.001,
        "program_ms": 1000,
        "around_ms": 100,
        "turns": 2,
        "repeated": 0,
        "repairs": 0,
        "helpers": 0,
        "calls": 1,
        "specials": {"false_blocks": 0.0},
        "why": None,
        **more,
    }
    return AttemptNumbers(
        part=part, attempt=number, arm=arm, task=f"task-{task:02}", repetition=turn, **values
    )


def result(tokens: Tokens, *, tasks: int = 32, repetitions: int = 5, **settings: Any) -> Result:
    attempts = [
        attempt(EARLIER, task + 1, "baseline", task, 0, fresh_tokens=1000) for task in range(tasks)
    ]
    number = 0
    for task in range(tasks):
        for turn in range(repetitions):
            start = (task + turn) % len(ARMS)
            for arm in ARMS[start:] + ARMS[:start]:
                number += 1
                used, solved = tokens(arm, task, turn)
                attempts.append(
                    attempt(
                        *(MAIN, number, arm, task, turn),
                        fresh_tokens=used,
                        usd=used / 1e6,
                        outcome="solved" if solved else "failed",
                    )
                )
    names = [f"task-{task:02}" for task in range(tasks)]
    return Result(
        settings={
            "id": "e1",
            "title": "Made for a test",
            "question": "Is it seen?",
            "hypothesis": "It is.",
            "change": "The numbers.",
            "same": "The rest.",
            "stop_rule": "After the last planned attempt.",
            "win": "Fewer tokens for each solved task.",
            "excluded": ["Greek tasks, because this one has none."],
            "cannot_say": ["Anything about a real model."],
            "specials": ["false_blocks"],
            "arms": {
                "baseline": {"role": "baseline", "what": "as delivered", "setup": {}},
                "baseline-again": {"role": "noise", "what": "the same again", "setup": {}},
                "other": {"role": "candidate", "what": "the change", "setup": {}},
            },
            "measure": {
                "primary": "tokens",
                "target": 1.0,
                "allowed": {},
                "limit": 4,
                "margin": 0.1,
            },
            **settings,
        },
        protocol={
            "is_quick": False,
            "arms": list(ARMS),
            "tasks": names,
            "suite_sha256": SUITE,
            "earlier_repetitions": 1,
            "repetitions": repetitions,
            "order_seed": 7,
        },
        registered_utc="2026-12-24T08:00:00Z",
        registration_sha256="b" * 64,
        facts=tuple(TaskFacts(name, name, False) for name in names),
        runs=tuple(
            RunFacts(
                part=part,
                journal_sha256=digit * 64,
                judge_sha256="d" * 64,
                suite_sha256=SUITE,
                started_utc=f"2026-12-24T08:0{at}:00Z",
                finished_utc=f"2026-12-24T08:0{at + 1}:00Z",
                elapsed_ms=2_000_000,
                warnings=(),
            )
            for at, (part, digit) in enumerate(((EARLIER, "e"), (MAIN, "f")), start=1)
        ),
        attempts=tuple(attempts),
        computer={"system": "test"},
    )
