"""Our own harness as an arm (plan H12): the product command, run with `--mode worktree --json -`.

The plan says `--json -` prints one ResultReceipt. The prompt is passed on the input. The plan does
not say how the prompt reaches the command, so that is an assumption (see docs/guides/ARENA.md).
"""

from __future__ import annotations

from harness_protocol.brand_generated import COMMAND
from harness_protocol.decode import decode
from harness_protocol.errors import ContractError
from harness_protocol.run_generated import ResultReceipt

from harness_eval.arena.adapters.base import Adapter, AdapterReport, UnreadableError, one_object

# The plan names the all-off benchmark (§11.1, §10.2) but not the flag that switches everything
# off. This name is an assumption, to be replaced by the real flag before any measured run.
ALL_OFF_FLAG = "--all-off"
OURS_ARGV = [COMMAND, "run", "--mode", "worktree", "--project", ".", "--json", "-"]


class OursAdapter(Adapter):
    name = "ours"
    prompts_on_input = True
    tells_final_text = False

    def command(self, prompt: str) -> list[str]:
        return list(OURS_ARGV)

    def version_command(self) -> list[str] | None:
        return [COMMAND, "--version"]

    def read(self, stdout: str) -> AdapterReport:
        try:
            receipt = decode(ResultReceipt, one_object(stdout))
        except ContractError as error:
            raise UnreadableError(f"the output is not a ResultReceipt: {error}") from error
        state = str(receipt.terminal_state)
        return AdapterReport(
            complete=True,
            usage=receipt.usage,
            turns=None,
            tool_errors=None,
            final_text=None,
            notes=("turns, tool errors and the final text are not in the receipt",),
            error=None if state == "succeeded" else f"the run ended as {state}",
            human_corrections=len(receipt.corrections),
        )


class OursAllOffAdapter(OursAdapter):
    name = "ours-all-off"

    def command(self, prompt: str) -> list[str]:
        return [*OURS_ARGV, ALL_OFF_FLAG]
