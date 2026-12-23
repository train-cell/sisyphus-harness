"""Our own harness as an arm (plan H12, PLAN line ~2279): `sisyphus run --mode worktree --json -`.

The plan says `--json -` prints one ResultReceipt. The prompt is passed on the input. The plan does
not say how the prompt reaches the command, so that is an assumption (see docs/guides/ARENA.md).
"""

from __future__ import annotations

import json

from harness_protocol.decode import decode
from harness_protocol.errors import ContractError
from harness_protocol.run_generated import ResultReceipt

from harness_eval.arena.adapters.base import Adapter, AdapterReport, incomplete

# The plan names the all-off benchmark (§11.1, §10.2) but not the flag that switches everything
# off. This name is an assumption, to be replaced by the real flag before any measured run.
ALL_OFF_FLAG = "--all-off"
OURS_ARGV = ["sisyphus", "run", "--mode", "worktree", "--project", ".", "--json", "-"]


class OursAdapter(Adapter):
    name = "ours"

    def command(self, prompt: str) -> list[str]:
        return list(OURS_ARGV)

    def stdin_text(self, prompt: str) -> str | None:
        return prompt

    def version_command(self) -> list[str] | None:
        return ["sisyphus", "--version"]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        try:
            value = json.loads(stdout)
        except ValueError:
            return incomplete("the output is not one JSON document")
        try:
            receipt = decode(ResultReceipt, value)
        except (ContractError, ValueError) as error:
            return incomplete(f"the output is not a ResultReceipt: {error}")
        return AdapterReport(
            complete=True,
            usage=receipt.usage,
            turns=None,
            tool_errors=None,
            final_text=None,
            notes=("turns and tool errors are not in the receipt",),
        )


class OursAllOffAdapter(OursAdapter):
    name = "ours-all-off"

    def command(self, prompt: str) -> list[str]:
        return [*OURS_ARGV, ALL_OFF_FLAG]
