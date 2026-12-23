"""The other agents as arms. Each one is refused unless the user allows it live (see `check_gate`).

The commands and output shapes come from the vendors' headless docs, read on 2026-12-23 (sources
in each class). Where a doc does not say what a field means, the adapter reports the value as
unknown rather than guessing: for cache counts the convention is not stated for most of them, so
only the cache-read count is kept and the uncached count is left unknown.
"""

from __future__ import annotations

import json
from typing import Any

from harness_protocol.run_generated import Usage

from harness_eval.arena.adapters.base import Adapter, AdapterReport, incomplete
from harness_eval.usage.common import count
from harness_eval.usage.dialects import cache_read_only

CACHE_NOT_STATED = "the cache convention (inside or outside the input count) is not stated"


def _json_lines(stdout: str) -> list[dict[str, Any]]:
    """Every non-empty line must be a JSON object. A cut or garbled line raises ValueError."""
    records: list[dict[str, Any]] = []
    for line in stdout.splitlines():
        if not line.strip():
            continue
        value = json.loads(line)
        if not isinstance(value, dict):
            raise TypeError("a line is not an object")
        records.append(value)
    return records


def _one_object(stdout: str) -> dict[str, Any]:
    value = json.loads(stdout)
    if not isinstance(value, dict):
        raise TypeError("the output is not an object")
    return value


def _cache_only(usage: object, cache_key: str, output_key: str) -> Usage | None:
    if not isinstance(usage, dict):
        return None
    return cache_read_only(count(usage.get(cache_key)), count(usage.get(output_key)))


class CodexAdapter(Adapter):
    """`codex exec --json <prompt>`: JSONL events; `turn.completed` carries the usage.
    Source: https://learn.chatgpt.com/docs/non-interactive-mode.md (read 2026-12-23)."""

    name = "codex"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["codex", "exec", "--json", prompt]

    def version_command(self) -> list[str] | None:
        return ["codex", "--version"]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        try:
            events = _json_lines(stdout)
        except (ValueError, TypeError):
            return incomplete("a line of the output is not JSON")
        finished = [event for event in events if event.get("type") == "turn.completed"]
        if not finished:
            return incomplete("no turn.completed event")
        usage = _cache_only(finished[-1].get("usage"), "cached_input_tokens", "output_tokens")
        if usage is None:
            return incomplete("turn.completed has no usage object")
        turns = sum(1 for event in events if event.get("type") == "turn.started")
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=turns,
            tool_errors=None,
            final_text=None,
            notes=(CACHE_NOT_STATED,),
        )


class ClaudeCodeAdapter(Adapter):
    """`claude -p <prompt> --output-format json --bare`: one JSON result object.
    The usage field names are not on the page read (2026-12-23), so usage is unknown. The
    `total_cost_usd` field is a client-side estimate and is not used.
    Source: https://code.claude.com/docs/en/headless.md (read 2026-12-23)."""

    name = "claude_code"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["claude", "-p", prompt, "--output-format", "json", "--bare"]

    def version_command(self) -> list[str] | None:
        return ["claude", "--version"]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        try:
            value = _one_object(stdout)
        except (ValueError, TypeError):
            return incomplete("the output is not one JSON object")
        if value.get("type") != "result" or "is_error" not in value:
            return incomplete("the object is not a result record")
        final = value.get("result")
        return AdapterReport(
            complete=True,
            usage=None,
            turns=None,
            tool_errors=None,
            final_text=final if isinstance(final, str) else None,
            notes=("usage field names not verified; total_cost_usd not used",),
        )


class PiAdapter(Adapter):
    """`pi --mode json <prompt>`: JSONL; the run ends with `agent_end`.
    Source: https://docs.earendil.com/pi/latest/json (read 2026-12-23)."""

    name = "pi"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["pi", "--mode", "json", prompt]

    def version_command(self) -> list[str] | None:
        return ["pi", "--version"]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        try:
            events = _json_lines(stdout)
        except (ValueError, TypeError):
            return incomplete("a line of the output is not JSON")
        if not any(event.get("type") == "agent_end" for event in events):
            return incomplete("no agent_end event: the run did not finish")
        with_usage = [event for event in events if isinstance(event.get("usage"), dict)]
        usage = _cache_only(with_usage[-1]["usage"], "cacheRead", "output") if with_usage else None
        turns = sum(1 for event in events if event.get("type") == "turn_end")
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=turns,
            tool_errors=None,
            final_text=None,
            notes=(CACHE_NOT_STATED,),
        )


class HermesAdapter(Adapter):
    """`hermes -q <prompt> --oneshot --format stream-json`: every stdout line is JSON; the final
    record has type `result` and a `tokens` object.
    Source: https://hermesagent.com/docs/reference/cli-commands (read 2026-12-23)."""

    name = "hermes"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["hermes", "-q", prompt, "--oneshot", "--format", "stream-json"]

    def version_command(self) -> list[str] | None:
        return ["hermes", "--version"]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        try:
            records = _json_lines(stdout)
        except (ValueError, TypeError):
            return incomplete("a line of the output is not JSON")
        finals = [record for record in records if record.get("type") == "result"]
        if not finals:
            return incomplete("no result record")
        usage = _cache_only(finals[-1].get("tokens"), "cache_read", "output")
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=None,
            tool_errors=None,
            final_text=None,
            notes=(CACHE_NOT_STATED, "final text field is not stated"),
        )


class AntigravityAdapter(Adapter):
    """`agy -p <prompt> --output-format json`: one envelope with `status`, `response`,
    `num_turns` and a `usage` object.
    Source: https://antigravity.google/docs/cli/headless.md (read 2026-12-23)."""

    name = "antigravity"
    foreign = True

    def command(self, prompt: str) -> list[str]:
        return ["agy", "-p", prompt, "--output-format", "json"]

    def version_command(self) -> list[str] | None:
        return ["agy", "--version"]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        try:
            value = _one_object(stdout)
        except (ValueError, TypeError):
            return incomplete("the output is not one JSON object")
        if "status" not in value:
            return incomplete("the envelope has no status")
        usage = _cache_only(value.get("usage"), "cache_read_tokens", "output_tokens")
        turns = count(value.get("num_turns"))
        response = value.get("response")
        notes = [CACHE_NOT_STATED]
        if value.get("error") is not None:
            notes.append("the envelope reports an error")
        return AdapterReport(
            complete=True,
            usage=usage,
            turns=turns,
            tool_errors=None,
            final_text=response if isinstance(response, str) else None,
            notes=tuple(notes),
        )
