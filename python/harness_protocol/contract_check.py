"""Command `python -m harness_protocol.contract_check`: checks JSON lines from standard input.

Each line is `{"type": "Name", "value": ...}` or `{"type": "Name", "text": "<JSON text>"}`.
The output is one line per input line: `{"canonical_sha256": "...", "ok": true}` or
`{"code": "...", "ok": false, "path": "..."}`.
Blank lines are skipped. The same input gives the same output line in all three languages.
"""

from __future__ import annotations

import sys
from collections.abc import Iterable

from harness_protocol.canonical import canonical_json, canonical_sha256
from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.reader import JsonValue, parse_strict
from harness_protocol.schema import definitions
from harness_protocol.validate import validate

MAX_BYTES = 1 << 20


def check_line(line: bytes) -> str:
    try:
        return _result(_check(line.decode("utf-8")))
    except UnicodeDecodeError:
        return _failure(ErrorCode.JSON_UNICODE, "")
    except ContractError as error:
        return _failure(error.code, error.path)


def _check(line: str) -> str:
    envelope = parse_strict(line, MAX_BYTES)
    if not isinstance(envelope, dict):
        raise ContractError(ErrorCode.SCHEMA_TYPE, "", "the line must be an object")
    if "type" not in envelope:
        raise ContractError(ErrorCode.SCHEMA_REQUIRED, "", "type is missing")
    name = envelope["type"]
    if not isinstance(name, str):
        raise ContractError(ErrorCode.SCHEMA_TYPE, "/type", "a text is expected")
    if ("value" in envelope) == ("text" in envelope):
        raise ContractError(ErrorCode.SCHEMA_REQUIRED, "", "give exactly one of value and text")
    if name not in definitions():
        raise ContractError(ErrorCode.UNKNOWN_TYPE, "", f"there is no type {name}")
    value: JsonValue
    if "text" in envelope:
        text = envelope["text"]
        if not isinstance(text, str):
            raise ContractError(ErrorCode.SCHEMA_TYPE, "/text", "a text is expected")
        value = parse_strict(text, MAX_BYTES)
    else:
        value = envelope["value"]
    refused = validate(name, value)
    if refused is not None:
        raise refused
    return canonical_sha256(value)


def _result(digest: str) -> str:
    return canonical_json({"ok": True, "canonical_sha256": digest})


def _failure(code: ErrorCode, path: str) -> str:
    return canonical_json({"ok": False, "code": code.value, "path": path})


def run(lines: Iterable[bytes]) -> list[str]:
    """Blank lines (only space, tab and carriage return) are skipped."""
    return [check_line(line) for line in lines if line.strip(b" \t\r")]


def main() -> int:
    for output in run(sys.stdin.buffer.read().split(b"\n")):
        sys.stdout.write(output + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
