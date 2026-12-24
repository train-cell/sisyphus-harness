"""The arm of the flag lab: a program that is given its flags in a file, and that says at its end
which of them ran (plan §10.2, §11.3).

The program prints one JSON object per line: `{"usage": {...}}` for each call of a model, and as
its last line `{"final_text": "...", "flags_fired": ["..."]}`. The answer is graded by the judge,
never by this adapter. What the program says about its flags is data: this adapter only counts the
flags that were on, and it hands them to a `note` that the lab gives. The note is called when the
output is read, so a stop after it loses nothing that the kernel was told.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Sequence
from typing import Final

from harness_eval.arena.adapters.base import (
    Adapter,
    AdapterReport,
    UnreadableError,
    json_lines,
)
from harness_eval.usage import DIALECTS, total_usage

from harness_evolve.observe.record import Json

FLAGS_SLOT: Final = "{flags}"
# The flags of a run are read from one file: `{"on": ["flag.id", ...]}`. Nothing else is read.
ON_KEY: Final = "on"
# Called with the flags that ran (among those that were on), and the digest of the output.
type Note = Callable[[list[str], str], None]


class FlagArm(Adapter):
    """One arm of a comparison. Its command has `{flags}` where the lab puts the file of the
    flags."""

    name = "flag-lab"
    prompts_on_input = True

    def __init__(self, argv: Sequence[str], dialect: str, on: Sequence[str], note: Note) -> None:
        if dialect not in DIALECTS:
            raise UnreadableError(f"no usage dialect {dialect!r}")
        self._argv = list(argv)
        self._on = frozenset(on)
        self._note = note
        self.usage_dialect = dialect
        self._dialect: str = dialect

    def command(self, prompt: str) -> list[str]:
        return list(self._argv)

    def read(self, stdout: str) -> AdapterReport:
        lines = json_lines(stdout)
        last = lines.pop() if lines else {}
        if set(last) != {"final_text", "flags_fired"} or not isinstance(last["final_text"], str):
            raise UnreadableError("the last line has final_text and flags_fired and nothing else")
        fired = _names(last["flags_fired"])
        calls = [line.get("usage") for line in lines if set(line) == {"usage"}]
        if len(calls) != len(lines):
            raise UnreadableError("a line before the last one is not the usage of a call")
        reported = [call for call in calls if isinstance(call, dict)]
        dialect = DIALECTS[self._dialect]
        digest = hashlib.sha256(stdout.encode("utf-8")).hexdigest()
        self._note([name for name in fired if name in self._on], digest)
        return AdapterReport(
            complete=True,
            usage=total_usage(dialect(call) for call in reported) if reported else None,
            turns=len(reported),
            tool_errors=None,
            final_text=last["final_text"],
            notes=("the flags that ran are told to the lab, not to the report",),
        )


def _names(value: object) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(one, str) for one in value):
        raise UnreadableError("flags_fired is a list of flag names")
    return list(value)


def config_of(on: Sequence[str]) -> Json:
    """The file of one arm: the flags that are on, sorted. Every other flag is off."""
    return {ON_KEY: sorted(set(on))}
