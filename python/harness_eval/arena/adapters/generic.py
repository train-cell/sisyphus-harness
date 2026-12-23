"""A scripted arm: any command the user lists. It reports no usage, so every usage count is
unknown. A command that names one of the other agents is foreign and is refused the same way.
"""

from __future__ import annotations

from harness_eval.arena.adapters.base import PROMPT_SLOT, Adapter, AdapterReport, foreign_word


class GenericAdapter(Adapter):
    name = "generic"

    def __init__(self, argv: list[str], stdin: str | None) -> None:
        self._argv = list(argv)
        self._stdin = stdin
        self.foreign = foreign_word(self._argv) is not None

    def command(self, prompt: str) -> list[str]:
        return [prompt if part == PROMPT_SLOT else part for part in self._argv]

    def stdin_text(self, prompt: str) -> str | None:
        return prompt if self._stdin == "prompt" else None

    def read(self, stdout: str) -> AdapterReport:
        return AdapterReport(
            complete=True,
            usage=None,
            turns=None,
            tool_errors=None,
            final_text=stdout,
            notes=("generic arm: no usage is reported",),
        )
