"""A scripted arm: any command that the user lists.

Without a dialect its whole output is its final text and every usage count is unknown. With
`usage_dialect` it prints one JSON object per line: `{"usage": {...}}` for each call of a model,
exactly as the provider sent it, and `{"final_text": "..."}` as the last line. The dialect turns
the counts of the provider into ours. A command that names one of the other agents is foreign and
is refused the same way.
"""

from __future__ import annotations

from harness_eval.arena.adapters.base import (
    PROMPT_SLOT,
    Adapter,
    AdapterReport,
    UnreadableError,
    foreign_word,
    json_lines,
)
from harness_eval.usage import DIALECTS, total_usage


class GenericAdapter(Adapter):
    name = "generic"

    def __init__(self, argv: list[str], stdin: str | None, dialect: str | None = None) -> None:
        self._argv = list(argv)
        self._stdin = stdin
        self.usage_dialect = dialect
        self.foreign = foreign_word(self._argv) is not None

    def command(self, prompt: str) -> list[str]:
        return [prompt if part == PROMPT_SLOT else part for part in self._argv]

    def stdin_text(self, prompt: str) -> str | None:
        return prompt if self._stdin == "prompt" else None

    def read(self, stdout: str) -> AdapterReport:
        if self.usage_dialect is not None:
            return self._read_calls(stdout, self.usage_dialect)
        return AdapterReport(
            complete=True,
            usage=None,
            turns=None,
            tool_errors=None,
            final_text=stdout,
            notes=("generic arm: no usage is reported",),
        )

    def _read_calls(self, stdout: str, dialect: str) -> AdapterReport:
        lines = json_lines(stdout)
        text = lines.pop().get("final_text") if lines and set(lines[-1]) == {"final_text"} else None
        if not isinstance(text, str):
            raise UnreadableError("the last line has no final_text")
        calls = [line.get("usage") for line in lines if set(line) == {"usage"}]
        reported = [call for call in calls if isinstance(call, dict)]
        if len(reported) != len(lines):
            raise UnreadableError("a line before the last one is not the usage of a call")
        return AdapterReport(
            complete=True,
            usage=total_usage(DIALECTS[dialect](call) for call in reported) if reported else None,
            turns=len(reported),
            tool_errors=None,
            final_text=text,
        )
