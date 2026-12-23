"""The other agents as arms. Each one is refused unless the user allows it live (see `gate.py`).

The commands and output shapes come from the vendors' public pages, read on 2026-12-23 (sources in
each class). Each command has the smallest documented rights with which the agent can edit files
and run commands inside its folder; no command switches all protection off. Where a page does not
say what a field means, the value stays unknown.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from harness_protocol.run_generated import Usage

from harness_eval.arena.adapters.base import (
    Adapter,
    AdapterReport,
    UnreadableError,
    json_lines,
    one_object,
)
from harness_eval.usage.common import count, make_usage
from harness_eval.usage.dialects import by_total, inside
from harness_eval.usage.totals import add_counts, total_usage


def _table(value: object) -> Mapping[str, Any]:
    """The value when it is an object, else an empty one, in which every count is unknown."""
    return value if isinstance(value, dict) else {}


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _of_type(events: Iterable[dict[str, Any]], kind: str) -> list[dict[str, Any]]:
    return [event for event in events if event.get("type") == kind]


class CodexAdapter(Adapter):
    """`codex exec --json --sandbox workspace-write <prompt>`: JSONL events.

    Without `--sandbox workspace-write` the program may only read. Sources:
    https://learn.chatgpt.com/docs/non-interactive-mode.md (command, events);
    https://openai.github.io/openai-agents-python/beta/v1/ref/codex/usage/ ("Cached and reasoning
    tokens are subsets of input and output.");
    https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs (each
    `turn.completed` counts the tokens "used during the turn", so several turns are added)."""

    name = "codex"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["codex", "exec", "--json", "--sandbox", "workspace-write", prompt]

    def version_command(self) -> list[str] | None:
        return ["codex", "--version"]

    def read(self, stdout: str) -> AdapterReport:
        events = json_lines(stdout)
        finished = _of_type(events, "turn.completed")
        failed = _of_type(events, "turn.failed")
        if not finished and not failed:
            raise UnreadableError("no turn.completed event")
        items = [_table(event.get("item")) for event in _of_type(events, "item.completed")]
        messages = [item for item in items if item.get("type") == "agent_message"]
        return AdapterReport(
            complete=True,
            # A failed turn reports no usage, so the sum over the turns is not known then.
            usage=None if failed else total_usage(self._usage(event) for event in finished),
            turns=None,
            tool_errors=sum(1 for item in items if item.get("status") == "failed"),
            final_text=_text(messages[-1].get("text")) if messages else None,
            notes=("turn events count requests of the user, so model turns are unknown",),
            error="the output reports turn.failed" if failed else None,
        )

    def _usage(self, event: dict[str, Any]) -> Usage:
        raw = _table(event.get("usage"))
        fresh, cached, written = inside(
            count(raw.get("input_tokens")),
            count(raw.get("cached_input_tokens")),
            count(raw.get("cache_write_input_tokens")),
        )
        return make_usage(
            fresh,
            cached,
            count(raw.get("output_tokens")),
            cache_write=written,
            reasoning=count(raw.get("reasoning_output_tokens")),
        )


class ClaudeCodeAdapter(Adapter):
    """`claude -p <prompt> --output-format json --bare` with rights to edit and to run commands.

    In `-p` mode a tool that needs a confirmation is denied, so without rights the agent cannot
    work. `acceptEdits` allows edits inside the working folder and `Bash` is allowed by name.
    Sources: https://code.claude.com/docs/en/headless.md, .../cli-reference.md (flags),
    .../agent-sdk/typescript.md (result record), .../agent-sdk/cost-tracking.md: `usage` leaves
    out subagents, `modelUsage` covers the whole run, `outputTokens` holds the thinking tokens.
    `total_cost_usd` is an estimate of the client and is not used."""

    name = "claude_code"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        rights = ["--permission-mode", "acceptEdits", "--allowedTools", "Bash"]
        return ["claude", "-p", prompt, "--output-format", "json", "--bare", *rights]

    def version_command(self) -> list[str] | None:
        return ["claude", "--version"]

    def read(self, stdout: str) -> AdapterReport:
        value = one_object(stdout)
        if value.get("type") != "result" or not isinstance(value.get("is_error"), bool):
            raise UnreadableError("the object is not a result record")
        subtype = value.get("subtype")
        failed = value["is_error"] or subtype != "success"
        models = [_table(entry) for entry in _table(value.get("modelUsage")).values()]
        usage = total_usage(self._usage(model) for model in models) if models else None
        if usage is not None and failed and not usage.output_tokens:
            # A run that broke off may carry a record of zeros. That is not a measurement.
            usage = None
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=count(value.get("num_turns")),
            tool_errors=None,
            final_text=_text(value.get("result")),
            notes=() if usage is not None else ("the result has no usable modelUsage",),
            error=f"the result reports an error ({subtype})" if failed else None,
            write_durations=self._durations(models),
            first_token_ms=count(value.get("ttft_ms")),
        )

    def _usage(self, model: Mapping[str, Any]) -> Usage:
        written = count(model.get("cacheCreationInputTokens"))
        return make_usage(
            add_counts(count(model.get("inputTokens")), written),
            count(model.get("cacheReadInputTokens")),
            count(model.get("outputTokens")),
            cache_write=written,
            reasoning=count(model.get("thinkingTokens")),
        )

    def _durations(self, models: list[Mapping[str, Any]]) -> dict[str, int] | None:
        """Written tokens by lifetime. The total "can exceed their sum"; the price step notices."""
        found: dict[str, int] = {}
        for name, key in (("5m", "Ephemeral5m"), ("1h", "Ephemeral1h")):
            counts = [count(model.get(f"cacheCreation{key}InputTokens")) for model in models]
            if not counts or any(value is None for value in counts):
                return None
            found[name] = sum(value for value in counts if value is not None)
        return found


class PiAdapter(Adapter):
    """`pi --mode json <prompt>`: JSONL; `agent_settled` says that no work is left.

    Every model response has its own usage, in the `message_end` event of the assistant message.
    Tool results may carry the usage of nested model work, and a compaction has its own. All of
    them are added. The page does not say whether `input` holds the cached tokens, but every
    record has a total, and the total decides. This agent asks for no confirmation.
    Sources: https://docs.earendil.com/pi/latest/json, .../message-types, .../usage."""

    name = "pi"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["pi", "--mode", "json", prompt]

    def version_command(self) -> list[str] | None:
        return ["pi", "--version"]

    def read(self, stdout: str) -> AdapterReport:
        events = json_lines(stdout)
        settled = _of_type(events, "agent_settled")
        if not settled:
            raise UnreadableError("no agent_settled event: the run did not finish")
        messages = [_table(event.get("message")) for event in _of_type(events, "message_end")]
        answers = [message for message in messages if message.get("role") == "assistant"]
        nested = [part for part in messages if part.get("role") != "assistant" and "usage" in part]
        # A compaction that broke off has no result. Its tokens are unknown, not zero.
        compactions = [_table(event.get("result")) for event in _of_type(events, "compaction_end")]
        spent = [*answers, *nested, *compactions]
        ends = _of_type(events, "tool_execution_end")
        stop = answers[-1].get("stopReason") if answers else None
        failed = bool(settled[-1].get("aborted")) or stop in ("error", "aborted")
        return AdapterReport(
            complete=True,
            usage=total_usage(self._usage(part) for part in spent) if answers else None,
            turns=len(answers),
            tool_errors=sum(1 for event in ends if event.get("isError") is True),
            final_text=self._answer(answers[-1]) if answers else None,
            error=f"the run ended with {stop or 'no answer'}" if failed or not answers else None,
        )

    def _usage(self, part: Mapping[str, Any]) -> Usage:
        raw = _table(part.get("usage"))
        return by_total(
            count(raw.get("input")),
            count(raw.get("output")),
            count(raw.get("cacheRead")),
            count(raw.get("cacheWrite")),
            count(raw.get("totalTokens")),
        )

    def _answer(self, message: Mapping[str, Any]) -> str | None:
        content = message.get("content")
        if isinstance(content, str):
            return content
        if not isinstance(content, list):
            return None
        texts = [block for block in map(_table, content) if block.get("type") == "text"]
        return "".join(str(block.get("text", "")) for block in texts)


class HermesAdapter(Adapter):
    """`hermes chat --oneshot -q <prompt> --format stream-json`: every line is JSON; the last
    record has type `result` with `exit_code`, the whole reply in `text`, and `tokens`.

    The page does not say how cached tokens relate to `input`; the total decides. The page
    names one flag that skips all confirmations; it is not used.
    Source: https://hermesagent.com/docs/reference/cli-commands."""

    name = "hermes"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["hermes", "chat", "--oneshot", "-q", prompt, "--format", "stream-json"]

    def version_command(self) -> list[str] | None:
        return ["hermes", "--version"]

    def read(self, stdout: str) -> AdapterReport:
        records = json_lines(stdout)
        finals = _of_type(records, "result")
        if not finals:
            raise UnreadableError("no result record")
        final = finals[-1]
        raw = _table(final.get("tokens"))
        failed = final.get("error") is not None or final.get("exit_code") != 0
        results = _of_type(records, "tool_result")
        return AdapterReport(
            complete=True,
            usage=by_total(
                count(raw.get("input")),
                count(raw.get("output")),
                count(raw.get("cache_read")),
                count(raw.get("cache_write")),
                count(raw.get("total")),
            ),
            turns=None,
            tool_errors=sum(1 for record in results if record.get("is_error") is True),
            final_text=_text(final.get("text")),
            notes=("model turns are not reported",),
            error=f"the result has exit code {final.get('exit_code')}" if failed else None,
        )


class AntigravityAdapter(Adapter):
    """`agy -p <prompt> --output-format json --mode auto`: one envelope.

    `auto` allows edits in the working folder and safe commands without a confirmation. The page
    does not say how cached tokens relate to `input_tokens`; the total decides (its sample: 10415
    input + 657 output = 11072 total, with 8113 cached). `num_turns` counts requests of the user.
    Source: https://antigravity.google/docs/cli/headless.md."""

    name = "antigravity"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["agy", "-p", prompt, "--output-format", "json", "--mode", "auto"]

    def version_command(self) -> list[str] | None:
        return ["agy", "--version"]

    def read(self, stdout: str) -> AdapterReport:
        value = one_object(stdout)
        status = value.get("status")
        if not isinstance(status, str):
            raise UnreadableError("the envelope has no status")
        raw = _table(value.get("usage"))
        usage = by_total(
            count(raw.get("input_tokens")),
            count(raw.get("output_tokens")),
            count(raw.get("cache_read_tokens")),
            None,
            count(raw.get("total_tokens")),
        )
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=None,
            tool_errors=None,
            final_text=_text(value.get("response")),
            notes=("num_turns counts requests of the user, so model turns are unknown",),
            error=None if status == "SUCCESS" else f"the envelope has status {status}",
        )
