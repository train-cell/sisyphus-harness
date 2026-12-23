"""Who writes the skill. A strong model as a rule, behind a program that gets a request and answers.

The author sees the lesson and what went wrong on the example that it knows. About the examples that
it does not know it hears only that the students failed, so it cannot write for them.
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import asdict, dataclass
from typing import Final, Protocol

from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_memory.distill.lesson import Lesson
from harness_memory.errors import MemoryFailure

ANSWER_BYTES: Final = 256 * 1024


@dataclass(frozen=True, slots=True)
class Request:
    lesson: Lesson
    round: int
    # The skill of the round before, and what has to become better. Empty in the first round.
    before: str = ""
    faults: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Written:
    # The whole text of SKILL.md.
    text: str
    # None when the author does not know it. It is never zero then.
    tokens: int | None = None
    cost_usd: float | None = None


class Author(Protocol):
    def write(self, request: Request) -> Written: ...


class CommandAuthor:
    """A program that reads the request as JSON and writes `{"text": …, "tokens": …, "cost_usd":
    …}`."""

    def __init__(self, command: list[str], *, seconds: float = 600.0) -> None:
        self._command = command
        self._seconds = seconds

    def write(self, request: Request) -> Written:
        try:
            done = subprocess.run(
                self._command,
                input=json.dumps(asdict(request), ensure_ascii=False).encode(),
                capture_output=True,
                timeout=self._seconds,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as problem:
            raise MemoryFailure("ERR_AUTHOR", f"the author gave no answer: {problem}") from None
        if done.returncode != 0 or len(done.stdout) > ANSWER_BYTES:
            raise MemoryFailure("ERR_AUTHOR", f"the author ended with {done.returncode}")
        try:
            answer = parse_strict(done.stdout.decode())
        except (UnicodeDecodeError, ContractError):
            raise MemoryFailure("ERR_AUTHOR", "the answer of the author is no JSON") from None
        if not isinstance(answer, dict) or not isinstance(answer.get("text"), str):
            raise MemoryFailure("ERR_AUTHOR", "the answer of the author has no text")
        tokens, cost = answer.get("tokens"), answer.get("cost_usd")
        return Written(
            str(answer["text"]),
            tokens
            if isinstance(tokens, int) and not isinstance(tokens, bool) and tokens >= 0
            else None,
            float(cost)
            if isinstance(cost, int | float) and not isinstance(cost, bool) and cost >= 0
            else None,
        )
