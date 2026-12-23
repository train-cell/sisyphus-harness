"""The adapter contract (plan §11.3): what one arm is asked to run, and what its output says.

An adapter never guesses. When the output is truncated or garbled it says `complete=False`, and
the runner records a crash. When the output does not say how many tokens were used, the usage is
`None`, which means unknown. Zero is never used for unknown.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import PurePosixPath

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import make_usage

NOT_PERMITTED = "not permitted to run here"
FOREIGN_PROGRAMS = frozenset({"claude", "codex", "pi", "hermes", "agy", "antigravity"})


def is_foreign_program(argv0: str) -> bool:
    """True when the program is one of the other agents, whatever its path."""
    return PurePosixPath(argv0).name in FOREIGN_PROGRAMS


def unknown_usage() -> Usage:
    """A usage record in which every count is unknown."""
    return make_usage(None, None, None)


@dataclass(frozen=True)
class AdapterReport:
    """What the output of one run says. `usage=None` means the output did not report it."""

    complete: bool
    usage: Usage | None
    turns: int | None
    tool_errors: int | None
    final_text: str | None
    notes: tuple[str, ...] = ()


def incomplete(reason: str) -> AdapterReport:
    """The output cannot be trusted. Nothing is read from it."""
    return AdapterReport(
        complete=False, usage=None, turns=None, tool_errors=None, final_text=None, notes=(reason,)
    )


class Adapter(ABC):
    name: str
    foreign: bool = False
    prompts_on_input: bool = False

    @abstractmethod
    def command(self, prompt: str) -> list[str]:
        """The exact argument list of one headless run."""

    def stdin_text(self, prompt: str) -> str | None:
        """What is written to the arm's input: the prompt, or None when it is in the arguments."""
        return prompt if self.prompts_on_input else None

    def version_command(self) -> list[str] | None:
        """The command that prints the version. It is recorded, never run by the runner."""
        return None

    @abstractmethod
    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        """Read one run's output. Anything unreadable gives an incomplete report."""


@dataclass(frozen=True)
class Arm:
    name: str
    version: str
    adapter: Adapter
    permitted_route: str | None = None

    @property
    def foreign(self) -> bool:
        return self.adapter.foreign
