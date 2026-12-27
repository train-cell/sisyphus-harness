"""The adapter contract (plan §11.3): what one arm is asked to run, and what its output says.

An adapter never guesses. When the output is truncated or garbled it says `complete=False`, and
the runner records a crash. When the output does not say how many tokens were used, the usage is
`None`, which means unknown. Zero is never used for unknown.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date
from types import MappingProxyType
from typing import Any

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import make_usage, read_json

NOT_PERMITTED = "not permitted to run here"
NOT_MEASURED = "stated, not measured"
PROMPT_SLOT = "{prompt}"
# Programs and packages of the other agents. A renamed copy is not recognized; the guide says so.
FOREIGN_NAMES = frozenset(
    {
        "agy",
        "antigravity",
        "antigravity-cli",
        "claude",
        "claude-code",
        "codex",
        "codex-cli",
        "hermes",
        "hermes-agent",
        "hermes_agent",
        "hermes_cli",
        "pi",
        "pi-coding-agent",
    }
)
SCRIPT_ENDINGS = (".js", ".mjs", ".cjs", ".ts", ".py", ".sh", ".exe", ".cmd", ".bat")
# Everything that separates words in a shell command, and the two path separators.
SEPARATORS = re.compile(r"[\s;&|()<>`'\"$={},:/\\]+")


def foreign_word(argv: Iterable[str]) -> str | None:
    """The first word in a command that names another agent, in any case, or None.

    Every argument counts, not only the program: `env`, `sh -c`, `npx` and `node` start a program
    that is named later. A word that only looks like one is refused too; that is the safe side."""
    for argument in argv:
        for word in SEPARATORS.split(argument):
            name = word.casefold()
            # A package may carry its version: @openai/codex@1.2.3
            name = name.split("@")[0] if not name.startswith("@") else name
            for ending in SCRIPT_ENDINGS:
                name = name.removesuffix(ending)
            if name in FOREIGN_NAMES:
                return word
    return None


def unknown_usage() -> Usage:
    """A usage record in which every count is unknown."""
    return make_usage(None, None, None)


@dataclass(frozen=True)
class AdapterReport:
    """What the output of one run says. None always means that the output did not report it.

    `error` is set when the output is readable and says that the run failed: the attempt is a
    crash, and its tokens still count."""

    complete: bool
    usage: Usage | None
    turns: int | None
    tool_errors: int | None
    final_text: str | None
    notes: tuple[str, ...] = ()
    error: str | None = None
    write_durations: Mapping[str, int] | None = None
    first_token_ms: int | None = None
    human_corrections: int | None = None
    false_blocks: int | None = None


def incomplete(reason: str) -> AdapterReport:
    """The output cannot be trusted. Nothing is read from it."""
    return AdapterReport(
        complete=False, usage=None, turns=None, tool_errors=None, final_text=None, notes=(reason,)
    )


class UnreadableError(ValueError):
    """The output is not what the program prints when it finishes."""


def one_object(stdout: str, *, each_name_once: bool = False) -> dict[str, Any]:
    """The output as one JSON object. `each_name_once`: of two values for one name nobody knows
    which one counts, so there is none."""
    try:
        value = read_json(stdout, each_name_once=each_name_once)
    except (ValueError, RecursionError) as error:
        raise UnreadableError("the output is not one JSON object") from error
    if not isinstance(value, dict):
        raise UnreadableError("the output is not one JSON object")
    return value


def json_lines(stdout: str) -> list[dict[str, Any]]:
    """Every non-empty line as a JSON object. Lines end at "\\n" only: other characters that some
    programs treat as a line end, such as U+2028, may stand inside a JSON text."""
    records: list[dict[str, Any]] = []
    for line in stdout.split("\n"):
        if not line.strip():
            continue
        try:
            value = read_json(line)
        except (ValueError, RecursionError) as error:
            raise UnreadableError("a line of the output is not JSON") from error
        if not isinstance(value, dict):
            raise UnreadableError("a line of the output is not an object")
        records.append(value)
    return records


class Adapter(ABC):
    name: str
    foreign: bool = False
    prompts_on_input: bool = False
    usage_dialect: str | None = None
    # What stands in the app home of every attempt before the program starts: its place, its text.
    home_files: Mapping[str, str] = MappingProxyType({})

    @abstractmethod
    def command(self, prompt: str) -> list[str]:
        """The exact argument list of one headless run."""

    def stdin_text(self, prompt: str) -> str | None:
        """What is written to the arm's input: the prompt, or None when it is in the arguments."""
        return prompt if self.prompts_on_input else None

    def check_command(self) -> list[str] | None:
        """A command that says before the first attempt whether the arm can work here, or None.

        It runs in the folders and with the environment of an attempt, and asks no model. It prints
        `{"program_sha256": …}`, a digest over the program that would work, or it ends with an
        error and says on its last line what is missing."""
        return None

    def program_command(self) -> list[str] | None:
        """A command that prints the same digest and does nothing else, or None. It runs before
        every attempt, so it is quick, and it is the same one for every arm of this program."""
        return None

    def settings_sha256(self) -> str | None:
        """A digest over what the owner chose for this arm, when the command does not show it."""
        return None

    def version_command(self) -> list[str] | None:
        """The command that prints the version. It is recorded, never run by the runner."""
        return None

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        """Read one run's output. Anything unreadable gives an incomplete report."""
        try:
            return self.read(stdout)
        except UnreadableError as error:
            return incomplete(str(error))

    @abstractmethod
    def read(self, stdout: str) -> AdapterReport:
        """The report of a finished run, or UnreadableError."""


@dataclass(frozen=True)
class Route:
    """Why a foreign arm may run here: the terms that allow it, when they were read, and what
    exactly they allow."""

    terms_url: str
    read_on: date
    allows: str


@dataclass(frozen=True)
class Arm:
    name: str
    version: str
    adapter: Adapter
    permitted_route: Route | None = None
    model_id: str = "unstated"
    local: bool = False

    @property
    def foreign(self) -> bool:
        return self.adapter.foreign
