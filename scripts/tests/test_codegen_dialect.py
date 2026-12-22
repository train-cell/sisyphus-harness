"""The generator refuses everything outside the dialect of ADR 0001, and says where.

What it accepts here, three validators and three type systems must read the same way. So each case
is a small schema file that a careless generator would take.
"""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from typing import Any

import codegen
import pytest
from harness_dev.codegen_patterns import normalize_pattern

REPO = Path(__file__).resolve().parents[2]
TEXT = {"type": "string"}


def record(properties: dict[str, Any], **more: Any) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "additionalProperties": False, **more}


def variant(const: str = "v", **more: Any) -> dict[str, Any]:
    return record({"kind": {"type": "string", "const": const}}, required=["kind"], **more)


def union(*names: str, **more: Any) -> dict[str, Any]:
    refs = [{"$ref": f"#/$defs/{name}"} for name in names]
    return {"oneOf": refs, "x-discriminator": "kind", **more}


def generate(tmp_path: Path, defs: dict[str, Any] | str, **root: Any) -> int:
    """Run the generator on one schema file. Text is used as the raw JSON of `$defs`."""
    schemas = tmp_path / "schemas"
    schemas.mkdir()
    shutil.copy(REPO / "brand.toml", tmp_path / "brand.toml")
    document = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://harness.invalid/schemas/x.schema.json",
        "title": "t",
        "description": "d",
        "x-version": "1.0.0",
        **root,
        "$defs": "HERE",
    }
    body = defs if isinstance(defs, str) else json.dumps(defs)
    text = json.dumps(document).replace('"HERE"', body)
    (schemas / "x.schema.json").write_text(text, encoding="utf-8")
    return codegen.main(["--root", str(tmp_path)])


def test_the_helpers_build_schemas_that_are_accepted(tmp_path: Path) -> None:
    """Without this, a mistake in a helper would make every refusal below pass."""
    defs = {"T": TEXT, "A": record({"a": TEXT}), "V": variant(), "W": variant("w")}
    assert generate(tmp_path, {**defs, "U": union("V", "W", type="object")}) == 0


UNKNOWN = {
    "multipleOf": ({"type": "integer", "multipleOf": 2}, "multipleOf"),
    "exclusiveMaximum": ({"type": "number", "exclusiveMaximum": 2}, "exclusiveMaximum"),
    "minProperties": (record({}, minProperties=1), "minProperties"),
    "patternProperties": (record({}, patternProperties={}), "patternProperties"),
    "map with minProperties": (
        {"type": "object", "additionalProperties": TEXT, "minProperties": 1},
        "minProperties",
    ),
    "prefixItems": ({"type": "array", "items": TEXT, "prefixItems": []}, "prefixItems"),
    "contains": ({"type": "array", "items": TEXT, "contains": TEXT}, "contains"),
    "anyOf": ({"type": "string", "anyOf": [TEXT]}, "anyOf"),
    "not": ({"type": "string", "not": TEXT}, "not"),
    "typo": ({"type": "string", "maxLenght": 5}, "maxLenght"),
    "typo in a union": (union("V", descripton="x"), "descripton"),
    "typo beside x-any": ({"x-any": True, "typ": "object"}, "typ"),
    "keyword beside a reference": ({"$ref": "#/$defs/V", "minLength": 1}, "minLength"),
    "default beside a reference": ({"$ref": "#/$defs/V", "default": {}}, "default"),
    "maxLength on a number": ({"type": "number", "maxLength": 1}, "maxLength"),
    "$comment": ({"type": "string", "$comment": "x"}, "$comment"),
}


# A union is always a type of its own, so it has no case as a field.
PLACES = [(case, False) for case in UNKNOWN] + [
    (case, True) for case, (node, _keyword) in UNKNOWN.items() if "oneOf" not in node
]


@pytest.mark.parametrize(("case", "nested"), PLACES)
def test_an_unknown_keyword_is_refused_by_name(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], case: str, nested: bool
) -> None:
    node, keyword = UNKNOWN[case]
    body = record({"field": node}) if nested else node
    assert generate(tmp_path, {"V": variant(), "A": body}) == 2
    error = capsys.readouterr().err
    assert f'keyword "{keyword}" is outside the dialect' in error
    assert f"x.schema.json at /$defs/A/{'properties/field/' if nested else ''}{keyword}" in error


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (record({"a": {"type": "string", "description": 5}}), "description must be text"),
        (record({"a": {"$ref": "#/$defs/V", "description": 5}}), "description must be text"),
        (record({"a": {"$ref": "#/$defs/V\n"}}), "references must be"),
        (record({"a\n": TEXT}), "property names are"),
        (union("V", type="string"), 'type of a union is "object"'),
        (union("V", type=["object", "null"]), 'type of a union is "object"'),
        ({**union("V"), "x-discriminator": "name"}, 'x-discriminator must be "kind"'),
        ({"type": "number", "maximum": 1, "exclusiveMinimum": 1}, "leaves no number"),
        ({"type": "string", "enum": ["a", "bcd"], "maxLength": 2}, '"bcd" breaks its own length'),
        ({"type": "string", "const": "", "minLength": 1}, '"" breaks its own length'),
        ({"type": "string", "enum": ["a1"], "pattern": "^[a-z]+$"}, '"a1" breaks its own pattern'),
        ({"type": "integer", "const": 5, "maximum": 4}, "const is outside its own range"),
    ],
)
def test_a_node_that_cannot_work_is_refused(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], body: dict[str, Any], message: str
) -> None:
    assert generate(tmp_path, {"V": variant(), "A": body}) == 2
    assert message in capsys.readouterr().err


@pytest.mark.parametrize(
    ("variants", "message"),
    [
        ({"V": record({"kind": {"type": "string", "const": "v"}})}, "must require"),
        ({"V": record({"kind": TEXT}, required=["kind"])}, "must require"),
        (
            {"V": record({"kind": {"type": ["string", "null"], "const": "v"}}, required=["kind"])},
            "must require",
        ),
        ({"V": {**variant(), "type": ["object", "null"]}}, "must require"),
        ({"V": TEXT}, "must require"),
        ({"V": variant(), "W": variant()}, 'both "V" and "W" have the kind "v"'),
    ],
    ids=["optional kind", "free kind", "nullable kind", "nullable variant", "text", "same kind"],
)
def test_a_union_variant_must_be_told_apart_by_its_kind(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], variants: dict[str, Any], message: str
) -> None:
    assert generate(tmp_path, {**variants, "U": union(*variants)}) == 2
    assert message in capsys.readouterr().err


@pytest.mark.parametrize(
    "defs",
    [
        '{"A":{"type":"number","minimum":-1e400}}',
        '{"A":{"type":"integer","maximum":1e400}}',
        '{"A":{"type":"number","const":1e400}}',
        '{"A":{"type":"number","maximum":1' + "0" * 400 + "}}",
        '{"A":{"type":"string","enum":["\\ud800"]}}',
        '{"A\\n":{"type":"string"}}',
        '{"A":' + '{"type":"array","items":' * 3000 + '{"type":"string"}' + "}" * 3000 + "}",
    ],
    ids=["low", "high", "const", "whole", "half a surrogate pair", "line end in a name", "deep"],
)
def test_text_that_no_language_can_hold_is_refused_without_a_traceback(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], defs: str
) -> None:
    assert generate(tmp_path, defs) == 2
    assert "codegen: " in capsys.readouterr().err


def test_a_version_with_a_line_end_is_refused(tmp_path: Path) -> None:
    assert generate(tmp_path, {"A": TEXT}, **{"x-version": "1.0.0\n"}) == 2


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        (r"[a-z\&\&aeiou]", "set operator"),
        (r"[a-z\&&b]", "set operator"),
        (r"[a\~\~b]", "set operator"),
        (r"[a&&b]", "set operator"),
        ("x|y", "in a group"),
        ("a{1,4294967296}", "at most 1000"),
        ("a{1001}", "at most 1000"),
        ("(a{1000}b){6}", "too large"),
        ("(a+)+", "two ways"),
        ("(a*b?)+x", "can be empty"),
        ("(a|a)*", "two ways"),
        ("([a-z]+|[0-9a-f]+)*", "two ways"),
        ("(a+b?)+", "two ways"),
        ("(ab|a|b)+", "two ways"),
        ("(a{1,2}){1,30}", "two ways"),
        ("(|a)*", "can be empty"),
        ("(a?){5}", "can be empty"),
        ("(a((b)?)?)+", "can be empty"),
        ("((([^b])*)?b)*", "can be empty"),
        ("(a(b?|c*))+", "two choices"),
    ],
)
def test_a_pattern_that_engines_read_differently_or_slowly_is_refused(
    body: str, reason: str
) -> None:
    with pytest.raises(ValueError, match=reason):
        normalize_pattern(body)


@pytest.mark.parametrize(
    ("body", "written"),
    [
        (r"[a\-z\&\_]+", r"[a\-z&_]+"),
        (r"(x|y)\/\.", r"(x|y)/\."),
        ("a{1000}", "a{1000}"),
        (r"([a-z]+/)*[a-z]+", r"([a-z]+/)*[a-z]+"),
        (r"(0|[1-9][0-9]*)(\.[0-9]+)?", r"(0|[1-9][0-9]*)(\.[0-9]+)?"),
        ("([^,]*,){2,5}[^,]*", "([^,]*,){2,5}[^,]*"),
        ("[α-ω]+( [α-ω]+)*", "[α-ω]+( [α-ω]+)*"),
    ],
)
def test_a_useful_pattern_is_accepted(body: str, written: str) -> None:
    assert normalize_pattern(body) == written


def test_every_real_pattern_is_fast_on_long_text_that_almost_matches() -> None:
    """A map key has no length limit, so a slow pattern would stop a worker (plan H1)."""
    import re

    patterns: set[str] = set()

    def collect(node: object) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if key in ("pattern", "x-key-pattern") and isinstance(value, str):
                    patterns.add(value)
                collect(value)
        elif isinstance(node, list):
            for item in node:
                collect(item)

    for path in (REPO / "schemas").glob("*.schema.json"):
        collect(json.loads(path.read_text(encoding="utf-8")))
    assert len(patterns) >= 20
    pieces = ["a", ".", "a/", "../", ".../", "0", "a.", "a_", "α", " ", "https://a/", "-", "*/"]
    start = time.monotonic()
    for pattern in patterns:
        for piece in pieces:
            for head in ("", "a", "https://", "evidence://", "ERR_"):
                re.fullmatch(pattern[1:-1], head + piece * 20_000 + "\n")
    assert time.monotonic() - start < 20
