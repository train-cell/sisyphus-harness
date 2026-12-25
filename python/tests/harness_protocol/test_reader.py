"""The strict reader, canonical JSON and the line protocol of the command line tool (ADR 0001)."""

from __future__ import annotations

import hashlib

import pytest
from harness_protocol.canonical import canonical_json, canonical_sha256, number_text
from harness_protocol.contract_check import check_line, run
from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.reader import parse_strict

MAX = 1 << 20


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ('{"a":1,"a":2}', ErrorCode.JSON_DUPLICATE_KEY),
        ('{"a":NaN}', ErrorCode.JSON_NUMBER),
        ("-Infinity", ErrorCode.JSON_NUMBER),
        ("1e400", ErrorCode.JSON_NUMBER),
        ("[1,]", ErrorCode.JSON_SYNTAX),
        ("01", ErrorCode.JSON_SYNTAX),
        ('"\\ud800"', ErrorCode.JSON_UNICODE),
        ('"\\udc00"', ErrorCode.JSON_UNICODE),
        ('"a\nb"', ErrorCode.JSON_SYNTAX),
    ],
)
def test_refuses(text: str, code: ErrorCode) -> None:
    with pytest.raises(ContractError) as refused:
        parse_strict(text, MAX)
    assert refused.value.code is code


def test_raw_lone_surrogate_is_refused() -> None:
    # Kept out of the parameter list: its text would become the test id, and a lone surrogate
    # cannot be written to the UTF-8 result file.
    with pytest.raises(ContractError) as refused:
        parse_strict('"' + chr(0xD800) + '"', MAX)
    assert refused.value.code is ErrorCode.JSON_UNICODE


def test_depth_is_sixty_four_containers() -> None:
    assert parse_strict("[" * 64 + "]" * 64, MAX) is not None
    with pytest.raises(ContractError) as refused:
        parse_strict("[" * 65 + "]" * 65, MAX)
    assert refused.value.code is ErrorCode.JSON_DEPTH


def test_size_is_checked_first() -> None:
    with pytest.raises(ContractError) as refused:
        parse_strict("[1,2,3]", 3)
    assert refused.value.code is ErrorCode.JSON_SIZE


def test_proto_key_is_an_ordinary_key() -> None:
    value = parse_strict('{"__proto__": 1}', MAX)
    assert value == {"__proto__": 1}


def test_whole_numbers_become_int_and_greek_emoji_survive() -> None:
    assert parse_strict("[1.0, 2.5]", MAX) == [1, 2.5]
    assert parse_strict('"ελληνικά 🙂 \\ud83d\\ude00"', MAX) == "ελληνικά 🙂 😀"


@pytest.mark.parametrize(
    ("number", "text"),
    [
        (1.0, "1"),
        (-0.0, "0"),
        (0.1, "0.1"),
        (1e21, "1e+21"),
        (1e20, "100000000000000000000"),
        (1.5e-7, "1.5e-7"),
        (0.000001, "0.000001"),
        (123.456, "123.456"),
    ],
)
def test_numbers_follow_ecmascript(number: float, text: str) -> None:
    assert number_text(number) == text


def test_keys_sorted_by_code_point_and_escapes_match_json_stringify() -> None:
    assert canonical_json({"b": [1, "x\u0001"], "a": None}) == '{"a":null,"b":[1,"x\\u0001"]}'
    assert canonical_json({"😀": 1, "\uffff": 2}) == '{"\uffff":2,"😀":1}'


def test_digest_is_sha256_of_canonical_bytes() -> None:
    value = {"k": [1, 2.5, "ελ"]}
    expected = hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()
    assert canonical_sha256(value) == expected


def test_line_protocol_results() -> None:
    assert check_line(b'{"type":"Nope","value":1}') == (
        '{"code":"ERR_UNKNOWN_TYPE","ok":false,"path":""}'
    )
    assert check_line(b"[1]") == '{"code":"ERR_SCHEMA_TYPE","ok":false,"path":""}'
    assert check_line(b'{"value":1}') == '{"code":"ERR_SCHEMA_REQUIRED","ok":false,"path":""}'
    assert check_line(b'{"type":5,"value":1}') == (
        '{"code":"ERR_SCHEMA_TYPE","ok":false,"path":"/type"}'
    )
    assert check_line(b'{"type":"ArtifactFile","text":"[1"}') == (
        '{"code":"ERR_JSON_SYNTAX","ok":false,"path":""}'
    )
    assert check_line(b"\xff\xfe") == '{"code":"ERR_JSON_UNICODE","ok":false,"path":""}'


def test_blank_lines_are_skipped_and_only_space_tab_cr_are_blank() -> None:
    lines = run([b"", b"  \t\r", b'{"type":"Nope","value":1}'])
    assert lines == ['{"code":"ERR_UNKNOWN_TYPE","ok":false,"path":""}']
