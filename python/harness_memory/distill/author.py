"""Who writes the skill. A strong model as a rule, behind a program that gets a request and answers.

The author sees the lesson and what went wrong on the example that it knows. About the examples that
it does not know it hears only that the students failed, so it cannot write for them.
"""

from __future__ import annotations

import json
import os
import secrets
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final, Protocol

from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.errors import ArenaError
from harness_eval.usage.common import count, dollars
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_memory.distill.lesson import Lesson
from harness_memory.errors import MemoryFailure
from harness_memory.long_command import told_first

ANSWER_BYTES: Final = 256 * 1024
# Between the request to end and the end.
GRACE_SECONDS: Final = 5.0
# The author did not start, so nobody asked for money.
NOT_STARTED: Final = "ERR_AUTHOR_START"
_BEFORE_IT_RAN: Final = frozenset({"ERR_ARM_COMMAND", "ERR_ARM_START", "ERR_NOT_STARTED"})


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
        return self.ask(asdict(request))

    def ask(self, request: Mapping[str, Any]) -> Written:
        """Neither the time nor the size of the answer is without an end, and nothing that the
        author started is left when this returns."""
        mark = f"author-{secrets.token_hex(16)}"
        try:
            with told_first() as begins:
                done = run_bounded(
                    self._command,
                    cwd=Path.cwd(),
                    env={**os.environ, "HARNESS_AUTHOR": mark},
                    deadline_s=self._seconds,
                    grace_s=min(GRACE_SECONDS, self._seconds),
                    output_limit=ANSWER_BYTES,
                    copy_dir=None,
                    stdin_text=json.dumps(request, ensure_ascii=False),
                    mark=mark,
                    on_start=begins,
                )
        except ArenaError as problem:
            code = NOT_STARTED if problem.code in _BEFORE_IT_RAN else "ERR_AUTHOR"
            raise MemoryFailure(code, f"the author: {problem.message}") from None
        if done.timed_out:
            raise MemoryFailure("ERR_AUTHOR", f"no answer of the author in {self._seconds:g} s")
        if done.output_exceeded:
            raise MemoryFailure("ERR_AUTHOR", f"the author said more than {ANSWER_BYTES} bytes")
        if done.exit_code != 0:
            raise MemoryFailure(
                "ERR_AUTHOR",
                f"the author ended with {done.exit_code}: "
                + done.stderr.decode("utf-8", "replace").strip()[-300:],
            )
        try:
            answer = parse_strict(done.stdout.decode())
        except (UnicodeDecodeError, ContractError):
            raise MemoryFailure("ERR_AUTHOR", "the answer of the author is no JSON") from None
        if not isinstance(answer, dict) or not isinstance(answer.get("text"), str):
            raise MemoryFailure("ERR_AUTHOR", "the answer of the author has no text")
        tokens, cost = answer.get("tokens"), answer.get("cost_usd")
        if isinstance(cost, bool) or not isinstance(cost, int | float):
            cost = None
        return Written(str(answer["text"]), count(tokens), dollars(cost))
