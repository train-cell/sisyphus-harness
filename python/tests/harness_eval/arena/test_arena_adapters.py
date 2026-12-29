"""Adapters (plan §11.3, card M0.4 item 4): exact commands; each output read as recorded.

Every recording under fixtures/<adapter>/ is synthetic: written from the vendor's headless docs (the
source in its header) or from our own protocol schema. Truncated and garbled recordings must give
an incomplete report with unknown usage, never a zero.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.adapters import ADAPTERS, OURS, GenericAdapter
from harness_eval.arena.adapters.base import (
    Adapter,
    AdapterReport,
    incomplete,
    unknown_usage,
)
from harness_eval.arena.adapters.foreign import (
    AntigravityAdapter,
    ClaudeCodeAdapter,
    CodexAdapter,
    HermesAdapter,
    PiAdapter,
)
from harness_eval.arena.adapters.ours import START, OursAdapter
from harness_protocol.decode import encode_named
from tests.harness_eval.arena.arena_kit import PLACED, adapter_named, our_receipt

FIXTURES = Path(__file__).parent / "fixtures"
GREEK = "Διόρθωσε τη συνάρτηση total(xs) ώστε να αθροίζει σωστά."
FOREIGN = (CodexAdapter, ClaudeCodeAdapter, PiAdapter, HermesAdapter, AntigravityAdapter)
RECORDINGS = sorted(FIXTURES.glob("*/*.json"))


def _incomplete_expected(path: Path) -> bool:
    expected: bool = not json.loads(path.read_text(encoding="utf-8"))["expected"]["complete"]
    return expected


INCOMPLETE = [path for path in RECORDINGS if _incomplete_expected(path)]


def _recording(path: Path) -> dict[str, Any]:
    value: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return value


@pytest.mark.parametrize("path", RECORDINGS, ids=lambda path: f"{path.parent.name}-{path.stem}")
def test_a_recording_is_read_as_its_expected_values_say(path: Path) -> None:
    case = _recording(path)
    header = case["header"]
    assert header["synthetic"] is True
    assert header["read_on"] in {"2026-12-23", "2026-12-26", "2026-12-29"}
    if header["adapter"] in {"codex", "claude_code", "pi", "hermes", "antigravity"}:
        assert header["source"].startswith("https://"), "a foreign recording needs its doc link"
    adapter = adapter_named(header["adapter"])

    report = adapter.parse(case["stdout"], case["stderr"], case["exit_code"])

    expected = case["expected"]
    assert report.complete is expected["complete"]
    got = None
    if report.usage is not None:
        got = {
            "input_uncached_tokens": report.usage.input_uncached_tokens,
            "input_cached_tokens": report.usage.input_cached_tokens,
            "cache_write_tokens": report.usage.cache_write_tokens,
            "output_tokens": report.usage.output_tokens,
        }
        assert report.usage.cost_usd is None, "no adapter prices a run; that is accounting's job"
    assert got == expected["usage"]
    assert report.turns == expected["turns"]
    assert report.tool_errors == expected["tool_errors"]
    assert report.final_text == expected["final_text"]
    assert (report.error is not None) is expected["error"]
    assert report.first_token_ms == expected["first_token_ms"]
    assert report.write_durations == expected["write_durations"]


@pytest.mark.parametrize("path", INCOMPLETE, ids=lambda path: f"{path.parent.name}-{path.stem}")
def test_an_incomplete_recording_gives_no_counts_at_all(path: Path) -> None:
    case = _recording(path)
    report = adapter_named(case["header"]["adapter"]).parse(
        case["stdout"], case["stderr"], case["exit_code"]
    )

    assert report.complete is False
    assert report.usage is None, "a cut or garbled output must not give a count, not even zero"
    assert report.turns is None
    assert report.tool_errors is None
    assert report.final_text is None


def test_every_adapter_has_a_good_a_truncated_and_a_garbled_recording() -> None:
    for name in ADAPTERS:
        cases = {_recording(path)["header"]["case"] for path in (FIXTURES / name).glob("*.json")}
        assert {"good", "truncated", "garbled"} <= cases, name


def test_each_command_is_the_documented_argument_list_with_the_greek_prompt_whole() -> None:
    assert CodexAdapter().command(GREEK) == [
        "codex",
        "exec",
        "--json",
        "--sandbox",
        "workspace-write",
        GREEK,
    ]
    assert ClaudeCodeAdapter().command(GREEK) == [
        "claude",
        "-p",
        GREEK,
        "--output-format",
        "json",
        "--bare",
        "--permission-mode",
        "acceptEdits",
        "--allowedTools",
        "Bash",
    ]
    assert PiAdapter().command(GREEK) == ["pi", "--mode", "json", GREEK]
    assert HermesAdapter().command(GREEK) == [
        "hermes",
        "chat",
        "--oneshot",
        "-q",
        GREEK,
        "--format",
        "stream-json",
    ]
    assert AntigravityAdapter().command(GREEK) == [
        "agy",
        "-p",
        GREEK,
        "--output-format",
        "json",
        "--mode",
        "auto",
    ]
    assert OursAdapter("m", True, PLACED).command(GREEK) == [
        "node",
        str(START),
        "work",
        "--model",
        "m",
        "--local",
    ]
    assert START.is_file()


def test_ours_takes_the_prompt_on_its_input_and_the_others_on_the_command_line() -> None:
    for name in OURS:
        assert adapter_named(name).stdin_text(GREEK) == GREEK
        assert GREEK not in adapter_named(name).command(GREEK)
    for adapter in FOREIGN:
        assert adapter().stdin_text(GREEK) is None


def test_the_check_of_ours_is_the_same_command_with_another_first_word() -> None:
    for name in OURS:
        adapter = adapter_named(name)
        command = adapter.command(GREEK)
        assert adapter.check_command() == [*command[:2], "check", *command[3:]]


def test_ours_says_its_program_without_a_word_about_the_arm() -> None:
    """Both arms are the same program, so it is asked once for both of them."""
    for name in OURS:
        assert adapter_named(name).program_command() == ["node", str(START), "program"]
    for adapter in FOREIGN:
        assert adapter().program_command() is None


def test_ours_all_off_adds_one_word_to_the_same_command() -> None:
    assert adapter_named("ours-all-off").command(GREEK) == [
        *adapter_named("ours").command(GREEK),
        "--all-off",
    ]


def test_a_model_of_somebody_else_is_not_called_local() -> None:
    assert "--local" in OursAdapter("m", True, PLACED).command(GREEK)
    assert "--local" not in OursAdapter("m", False, PLACED).command(GREEK)


def test_no_command_switches_all_protection_off() -> None:
    """The documented flags that skip every confirmation or the sandbox never appear."""
    for adapter in FOREIGN:
        command = " ".join(adapter().command("prompt")).casefold()
        for word in ("dangerously", "yolo", "bypass", "danger-full-access", "full-auto"):
            assert word not in command, adapter.__name__


@pytest.mark.parametrize("adapter", FOREIGN)
@pytest.mark.parametrize("text", ["", "[]", "null", "3", '"x"', "[" * 100_000, "{}"])
def test_an_output_of_another_kind_is_incomplete_and_never_an_exception(
    adapter: type[Adapter], text: str
) -> None:
    report = adapter().parse(text, "", 0)

    assert report.complete is False
    assert report.usage is None


@pytest.mark.parametrize(
    ("said", "instead"),
    [
        ('"runs": 2', '"runs": 0'),
        ('"runs": 2', '"runs": -1'),
        ('"runs": 2', '"runs": null'),
        ('"runs": 2', '"runs": "2"'),
        ('"runs": 2', f'"runs": {10**30}'),
        ('"turns": 3, ', ""),
        ('"turns": 3', '"turns": 3, "requests": 3'),
        ('"turns": 3', '"turns": 3, "turns": 4'),
        ('"run_id": "run-1"', '"run_id": "run-1", "run_id": "run-2"'),
        # A name that nobody here knows may change what the others mean.
        ('"run_id": "run-1"', '"run_id": "run-1", "is_a_rehearsal": true'),
    ],
)
def test_an_output_of_ours_that_makes_no_sense_is_not_read_in_part(said: str, instead: str) -> None:
    """A task without a run has taken nothing, and of two values nobody knows which one counts."""
    whole = our_receipt()
    assert whole.count(said) == 1
    adapter = adapter_named("ours")
    assert adapter.parse(whole, "", 0).complete is True

    report = adapter.parse(whole.replace(said, instead), "", 0)

    assert (report.complete, report.usage, report.turns) == (False, None, None)


def test_a_task_of_ours_has_its_corrections_and_says_what_nobody_counted() -> None:
    text = our_receipt(corrections=["The other file.", "Στα ελληνικά."])

    report = adapter_named("ours").parse(text.replace('"turns": 3', '"turns": null'), "", 0)

    assert (report.complete, report.turns, report.human_corrections) == (True, None, 2)
    assert report.notes == ("turns: nobody knows them for the whole task",)


@pytest.mark.parametrize("state", ["failed", "cancelled", "budget_exhausted"])
def test_a_run_of_ours_that_did_not_succeed_is_an_error_and_its_tokens_count(state: str) -> None:
    text = our_receipt(terminal_state=state, state_reason="why_it_ended")

    report = adapter_named("ours").parse(text, "", 1)

    assert (report.complete, report.turns) == (True, 3)
    assert report.error == f"the run ended as {state} (why_it_ended)"
    assert report.usage is not None and report.usage.output_tokens == 90


def test_only_the_other_agents_are_foreign() -> None:
    for adapter in FOREIGN:
        assert adapter().foreign is True
    for name in OURS:
        assert adapter_named(name).foreign is False


def test_a_generic_arm_fills_the_prompt_slot_and_knows_when_it_starts_another_agent() -> None:
    arm = GenericAdapter(["python3", "scripts/solve.py", "{prompt}"], None)
    assert arm.command(GREEK) == ["python3", "scripts/solve.py", GREEK]
    assert arm.stdin_text(GREEK) is None
    assert GenericAdapter(["python3", "x.py"], "prompt").stdin_text(GREEK) == GREEK


def test_the_version_command_is_recorded_for_each_real_adapter_and_not_run() -> None:
    for name in ADAPTERS:
        command = adapter_named(name).version_command()
        assert command is not None
        assert command[0] in {"node", "codex", "claude", "pi", "hermes", "agy"}
        assert command[-1] in {"--version"}


def test_an_unknown_usage_record_has_every_count_unknown() -> None:
    usage = encode_named("Usage", unknown_usage())
    assert isinstance(usage, dict)
    assert usage["input_uncached_tokens"] is None
    assert usage["input_cached_tokens"] is None
    assert usage["output_tokens"] is None


def test_an_incomplete_report_is_built_without_usage_or_text() -> None:
    report = incomplete("cut")
    assert isinstance(report, AdapterReport)
    assert report.complete is False
    assert report.usage is None
    assert report.notes == ("cut",)
