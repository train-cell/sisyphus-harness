"""A scripted arm: any command the user lists. It reports no usage, so every usage count is
unknown. A command whose program is one of the other agents is foreign and is refused the same way.
"""

from __future__ import annotations

from harness_eval.arena.adapters.base import Adapter, AdapterReport, is_foreign_program

PROMPT_SLOT = "{prompt}"


class GenericAdapter(Adapter):
    name = "generic"

    def __init__(self, argv: list[str], stdin: str | None) -> None:
        self._argv = list(argv)
        self._stdin = stdin
        self.foreign = is_foreign_program(self._argv[0])

    def command(self, prompt: str) -> list[str]:
        return [prompt if part == PROMPT_SLOT else part for part in self._argv]

    def stdin_text(self, prompt: str) -> str | None:
        return prompt if self._stdin == "prompt" else None

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        return AdapterReport(
            complete=True,
            usage=None,
            turns=None,
            tool_errors=None,
            final_text=stdout,
            notes=("generic arm: no usage is reported",),
        )
