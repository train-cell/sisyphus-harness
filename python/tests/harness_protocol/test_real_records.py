"""Records that a real run writes are valid, exactly up to the limits, in all three languages.

A limit that is too small loses a receipt or a measurement, and nobody notices before that day.
"""

from __future__ import annotations

import copy
import json
import tomllib
from typing import NamedTuple

from harness_protocol import validate
from tests.harness_protocol.protocol_fixtures import REPO, contracts_root, load_example
from tests.harness_protocol.test_differential import assert_three_languages_agree

SAFE_MAX = 2**53 - 1
DEEP_PATH = "/".join(["πολύ-βαθύς-φάκελος"] * 215) + "/αρχείο.py"


class Limit(NamedTuple):
    """The largest value of a field, and one that is just too large."""

    example: str
    field: str
    largest: object
    too_large: object
    code: str


def ids(count: int) -> list[str]:
    return [f"id-{index}" for index in range(count)]


def handles(count: int) -> list[str]:
    return [f"evidence://{name}" for name in ids(count)]


def effects(count: int) -> list[object]:
    return [
        {"effect_id": name, "run_id": "r", "kind": "file_write", "target": "a", "state": "unknown"}
        for name in ids(count)
    ]


LENGTH, ITEMS, RANGE = "ERR_SCHEMA_LENGTH", "ERR_SCHEMA_ITEMS", "ERR_SCHEMA_RANGE"
RECEIPT = "run/good/result-receipt-greek-english"
CONTRACT = "run/good/task-contract-greek-mixed"
APPROVAL = "eval/good/approval-record-pending"
EVALUATION = "eval/good/eval-receipt-undecided"
TELEMETRY = "telemetry/good/telemetry-event-task-done"
TOKENIZER = "tokenizer/good/tokenizer-profile-greek-search"
PINNED = "context-policy/good/pinned-state-greek-repo"
GRANT = "organ/good/permission-grant-model-call"

LIMITS = [
    Limit(RECEIPT, "/approvals", ids(10_000), ids(10_001), ITEMS),
    Limit(RECEIPT, "/evidence", handles(10_000), handles(10_001), ITEMS),
    Limit(RECEIPT, "/outstanding_effects", effects(10_000), effects(10_001), ITEMS),
    Limit(RECEIPT, "/outstanding_effects/0/target", "ω" * 4096, "ω" * 4097, LENGTH),
    Limit(CONTRACT, "/acceptance_checks/0/target", "x" * 4096, "x" * 4097, LENGTH),
    Limit(CONTRACT, "/goal", "ώ" * 100_000, "ώ" * 100_001, LENGTH),
    Limit(CONTRACT, "/project/root", "/" + "a" * 4095, "/" + "a" * 4096, LENGTH),
    Limit(CONTRACT, "/editable_scope/0", "a" * 4096, "a" * 4097, LENGTH),
    Limit(APPROVAL, "/target", "x" * 4096, "x" * 4097, LENGTH),
    Limit(APPROVAL, "/scopes/0", "x" * 4096, "x" * 4097, LENGTH),
    Limit(GRANT, "/scopes/0", "x" * 4096, "x" * 4097, LENGTH),
    Limit(EVALUATION, "/effect", 1000, 1000.5, RANGE),
    Limit(EVALUATION, "/ci_low", -1000, -1000.5, RANGE),
    Limit(EVALUATION, "/ci_high", 1000, 1001, RANGE),
    Limit(TELEMETRY, "/prompt_tokens", SAFE_MAX, SAFE_MAX + 1, RANGE),
    Limit(TELEMETRY, "/completion_tokens", SAFE_MAX, SAFE_MAX + 1, RANGE),
    Limit(TELEMETRY, "/wall_ms", SAFE_MAX, SAFE_MAX + 1, RANGE),
    Limit(TELEMETRY, "/model_id", "μ" * 512, "μ" * 513, LENGTH),
    Limit("cron/good/cron-execution-skipped-quiet", "/tokens_used", SAFE_MAX, 2**53, RANGE),
    Limit("context-policy/good/context-usage-by-slot", "/history", SAFE_MAX, 2**53, RANGE),
    Limit("tokenizer/good/token-count-exact", "/upper_bound", SAFE_MAX, 2**53, RANGE),
    Limit(TOKENIZER, "/special_tokens", ids(16_384), ids(16_385), ITEMS),
    Limit(TOKENIZER, "/observed_drift_mape", 1000, 1000.5, RANGE),
    Limit(PINNED, "/modified_files", ids(10_000), ids(10_001), ITEMS),
    Limit(PINNED, "/active_constraints", ["ά" * 4096] * 256, ["ά" * 4096] * 257, ITEMS),
    Limit("hook/good/hook-input-greek-prompt", "/prompt", "ω" * 1_000_000, "ω" * 1_000_001, LENGTH),
    Limit("hook/good/hook-input-greek-prompt", "/tool_name", "T" * 128, "T" * 129, LENGTH),
]


def with_field(example: str, pointer: str, new: object) -> tuple[str, object]:
    """The example with one field replaced. The field must exist, or its parent must be a record."""
    data = load_example(contracts_root() / "examples" / f"{example}.json")
    value = copy.deepcopy(data["value"])
    *parents, last = pointer.split("/")[1:]
    node = value
    for step in parents:
        node = node[int(step)] if isinstance(node, list) else node[step]  # type: ignore[index]
    if isinstance(node, list):
        node[int(last)] = new
    else:
        node[last] = new  # type: ignore[index]
    return str(data["type"]), value


def test_every_limit_is_exact_and_large_enough() -> None:
    lines: list[str] = []
    wanted: list[tuple[str, str] | None] = []
    for limit in LIMITS:
        for new, expected in ((limit.largest, None), (limit.too_large, (limit.code, limit.field))):
            name, value = with_field(limit.example, limit.field, new)
            # Only the text of a value may be larger than one line of the tools.
            lines.append(json.dumps({"type": name, "value": value}, ensure_ascii=False))
            wanted.append(expected)
    outputs = [json.loads(line) for line in assert_three_languages_agree(lines)]
    got = [None if out["ok"] else (out["code"], out["path"]) for out in outputs]
    wrong = [
        f"{LIMITS[index // 2].example}{LIMITS[index // 2].field}: {seen}, expected {expected}"
        for index, (seen, expected) in enumerate(zip(got, wanted, strict=True))
        if seen != expected
    ]
    assert not wrong, "\n".join(wrong)


def test_a_deep_greek_path_fits_everywhere() -> None:
    assert 4000 < len(DEEP_PATH) <= 4096
    for example, field in (
        (CONTRACT, "/editable_scope/0"),
        (PINNED, "/modified_files/0"),
        (RECEIPT, "/outstanding_effects/0/target"),
    ):
        assert validate(*with_field(example, field, DEEP_PATH)) is None, field


def test_names_of_models_and_tools_as_programs_write_them() -> None:
    models = [
        "/Users/example/models/Qwen3-8B Q4_K_M.gguf",
        "C:\\models\\qwen.gguf",
        "@cf/meta/llama-3.1-8b-instruct",
        "accounts/example/models/m#deployments/d",
        "~openai/latest",
        "Μοντέλο δοκιμής 🚀",
        "*",
    ]
    for model in models:
        assert validate("ModelId", model) is None, model
        assert validate(*with_field(TELEMETRY, "/model_id", model)) is None, model
    for bad in ("", "a\nb", "a\x1b[2J", "a\x7f", "a\u009b2J"):
        assert validate("ModelId", bad) is not None, ascii(bad)
    for tool in ("Bash", "mcp__GitHub__createPR", "server/tool.name-2", "read_file", "_private"):
        assert validate("ToolName", tool) is None, tool
        assert (
            validate(*with_field("hook/good/hook-input-greek-prompt", "/tool_name", tool)) is None
        )
    for bad in ("", "Web Search", "εργαλείο", "a|b", "a\n"):
        assert validate("ToolName", bad) is not None, ascii(bad)


def test_the_manifest_of_this_repository_is_valid() -> None:
    text = (REPO / "reuse" / "MANIFEST.toml").read_text(encoding="utf-8")
    assert validate("ReuseManifest", tomllib.loads(text)) is None
    # The comments show how a file and an asset are recorded. They must be right as well.
    shown = [line.removeprefix("# ") for line in text.splitlines() if line.startswith("# ")]
    start = shown.index("[[file]]")
    entries = "\n".join(line for line in shown[start:] if line.startswith("[[") or " = " in line)
    entries = entries.replace('"copied" | "changed" | "ported"', '"changed"')
    entries = entries.replace('sha256 = "..."', f'sha256 = "{"0" * 64}"')
    assert validate("ReuseManifest", tomllib.loads(f"{text}\n{entries}")) is None
    assert set(tomllib.loads(entries)) == {"file", "asset"}
