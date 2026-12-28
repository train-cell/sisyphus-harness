"""Who looks for a reason against a change (plan §10.3). It is asked by a run in the kernel, and the
gate reads its answer there. Nothing that this program prints counts."""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from typing import Final, Protocol

from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.errors import ArenaError
from harness_memory.long_command import told_first

SAID_BYTES: Final = 64 * 1024
GRACE_SECONDS: Final = 10.0


class Critic(Protocol):
    def look(self, candidate_id: str, experiment_id: str) -> str:
        """Why there was no answer, or "" when there may be one."""
        ...


class CommandCritic:
    """A program that gets the candidate and the experiment as its last two words. Ours is
    `evolve critic` of the command line."""

    def __init__(self, command: list[str], *, seconds: float = 1200.0) -> None:
        self._command = command
        self._seconds = seconds

    def look(self, candidate_id: str, experiment_id: str) -> str:
        mark = f"critic-{secrets.token_hex(16)}"
        try:
            with told_first() as begins:
                done = run_bounded(
                    [*self._command, candidate_id, experiment_id],
                    cwd=Path.cwd(),
                    env={**os.environ, "HARNESS_CRITIC": mark},
                    deadline_s=self._seconds,
                    grace_s=min(GRACE_SECONDS, self._seconds),
                    output_limit=SAID_BYTES,
                    copy_dir=None,
                    stdin_text="",
                    mark=mark,
                    on_start=begins,
                )
        except ArenaError as problem:
            return problem.message
        if done.timed_out:
            return f"no answer in {self._seconds:g} s"
        if done.exit_code != 0:
            return done.stderr.decode("utf-8", "replace").strip()[-300:] or "it failed"
        return ""
