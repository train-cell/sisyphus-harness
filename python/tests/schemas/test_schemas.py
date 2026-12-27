"""Checks on the contract schemas and their examples.

Standard library only. These tests read the files; they do not validate values. The rules come from
docs/decisions/0001-contract-dialect.md and from the SQL comments in docs/PLAN.md Appendix A.
"""

import json
import math
import re
import string
from collections import Counter
from collections.abc import Iterator
from pathlib import Path
from typing import Any

ROOT = Path(__file__).parents[3]
SCHEMA_DIR = ROOT / "schemas"
EXAMPLE_DIR = SCHEMA_DIR / "examples"
PLAN = ROOT / "docs" / "PLAN.md"
ADR = ROOT / "docs" / "decisions" / "0001-contract-dialect.md"

STEMS = [
    "rpc",
    "run",
    "artifact",
    "organ",
    "place",
    "hook",
    "context-policy",
    "tokenizer",
    "telemetry",
    "memory",
    "cron",
    "eval",
    "change-contract",
    "model-profile",
    "arena-run",
    "feature-flag",
    "reuse-manifest",
    "ability",
]
ROOT_KEYS = {"$schema", "$id", "title", "description", "x-version", "$defs"}
NODE_KEYS = {
    "type",
    "description",
    "default",
    "$ref",
    "const",
    "enum",
    "minLength",
    "maxLength",
    "pattern",
    "format",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "items",
    "minItems",
    "maxItems",
    "uniqueItems",
    "properties",
    "required",
    "additionalProperties",
    "x-any",
    "x-key-pattern",
    "oneOf",
    "x-discriminator",
    "x-error",
}
JSON_TYPES = {"string", "integer", "number", "boolean", "object", "array"}
# Keywords that only make sense for one kind of value (ADR 0001, table "Keywords").
TYPE_KEYWORDS: dict[str, set[str]] = {
    "string": {"minLength", "maxLength", "pattern", "format", "enum"},
    "integer": {"minimum", "maximum", "exclusiveMinimum"},
    "number": {"minimum", "maximum", "exclusiveMinimum"},
    "boolean": set(),
    "array": {"items", "minItems", "maxItems", "uniqueItems"},
    "object": {
        "properties",
        "required",
        "additionalProperties",
        "x-key-pattern",
        "oneOf",
        "x-discriminator",
    },
}
SPECIAL_ERRORS = {"ERR_UNKNOWN_PERMISSION", "ERR_UNKNOWN_ACTION"}
DEPTH_LIMIT = 64
MIN_GOOD = 3
MIN_BAD = 6
PUNCTUATION = frozenset(string.punctuation)
QUANTIFIER = re.compile(r"\{[0-9]+(,[0-9]*)?\}")
TYPE_NAME = re.compile(r"[A-Z][A-Za-z0-9]*")
REFERENCE = re.compile(r"(?:([a-z-]+)\.schema\.json)?#/\$defs/([A-Za-z0-9]+)")
ADR_CODE = re.compile(r"ERR_[A-Z_]+")
SECRET_FIELD = re.compile(r"password|passwd|secret|api_?key|private_key|credential|(^|_)token$")

# The brief asks for Handshake.session_token. It is the one field that can carry a credential.
# Examples never hold it (see test_examples_never_hold_a_session_token).
SECRET_FIELD_ALLOWED = {("rpc", "Handshake", "session_token")}

# Integers that are not counters. A JSON-RPC error code is negative, for example -32601.
SIGNED_INTEGER_FIELDS = {("rpc", "RpcError", "code")}

# SQL enum comment in Appendix A (table, column) -> the schema type with the same values.
SQL_ENUMS: dict[tuple[str, str], tuple[str, str]] = {
    ("sessions", "surface"): ("run", "Surface"),
    ("sessions", "mode"): ("run", "RunMode"),
    ("sessions", "status"): ("run", "SessionStatus"),
    ("pending_approvals", "kind"): ("eval", "ApprovalKind"),
    ("pending_approvals", "status"): ("eval", "ApprovalStatus"),
    ("telemetry_events", "event_kind"): ("telemetry", "TelemetryKind"),
    ("otel_spans", "name"): ("telemetry", "SpanName"),
    ("otel_spans", "status_code"): ("telemetry", "SpanStatus"),
    ("stream_events", "event_type"): ("run", "RunEventType"),
    ("evolution_candidates", "mode"): ("change-contract", "CandidateMode"),
    ("evolution_candidates", "organ_kind"): ("organ", "OrganKind"),
    ("evolution_candidates", "trust_ring"): ("change-contract", "CandidateTrustRing"),
    ("evolution_candidates", "status"): ("change-contract", "CandidateStatus"),
    ("organ_metrics", "state"): ("organ", "OrganState"),
    ("durable_outbox", "status"): ("run", "OutboxStatus"),
    ("cron_jobs", "origin_kind"): ("cron", "CronOriginKind"),
    ("session_entries", "role"): ("memory", "SessionRole"),
    ("model_profiles", "status"): ("model-profile", "ProfileStatus"),
    ("experiments", "verdict"): ("eval", "Verdict"),
    ("validation_queries", "split"): ("arena-run", "ValidationSplit"),
    ("arena_runs", "purpose"): ("arena-run", "ArenaPurpose"),
    ("arena_results", "outcome"): ("arena-run", "AttemptOutcome"),
    ("canary_state", "verdict"): ("change-contract", "CanaryVerdict"),
    ("evolution_economics", "exempt_reason"): ("change-contract", "ExemptReason"),
    ("idea_cards", "state"): ("change-contract", "IdeaState"),
    ("runs", "state"): ("run", "RunState"),
    ("effects", "state"): ("run", "EffectState"),
    ("budget_entries", "kind"): ("run", "BudgetEntryKind"),
    ("promotion_journal", "state"): ("artifact", "PromotionState"),
    ("blob_refs", "owner_kind"): ("artifact", "BlobOwnerKind"),
}
# The SQL comment for otel_spans.name lists names without the harness. prefix, except harness.turn.
# Section 15 also lists harness.memory.retrieve, which the SQL comment leaves out. The schema keeps
# it, and this is the only value allowed on one side only.
SPAN_NAME_EXTRA = {"harness.memory.retrieve"}
# The comment in a landed migration stays as it was. Values that came later have a decision.
LATER_VALUES = {
    ("otel_spans", "name"): SPAN_NAME_EXTRA,
    # D61: what the harness itself says to the model.
    ("session_entries", "role"): {"program"},
}


class _Probe(Exception):
    """Raised by a json hook when it sees a reader problem."""


def _load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


SCHEMAS: dict[str, dict[str, Any]] = {
    path.name.removesuffix(".schema.json"): _load(path)
    for path in sorted(SCHEMA_DIR.glob("*.schema.json"))
}
DEFS: dict[str, dict[str, dict[str, Any]]] = {stem: doc["$defs"] for stem, doc in SCHEMAS.items()}
ALL_TYPES = {name for defs in DEFS.values() for name in defs}
ADR_CODES = set(ADR_CODE.findall(ADR.read_text(encoding="utf-8")))


def _subschemas(node: Any) -> Iterator[dict[str, Any]]:
    """Every schema node inside `node`, the node first. Data (default, const, enum) is skipped."""
    if not isinstance(node, dict):
        return
    yield node
    for child in node.get("properties", {}).values():
        yield from _subschemas(child)
    for key in ("items", "additionalProperties"):
        yield from _subschemas(node.get(key))
    for variant in node.get("oneOf", []):
        yield from _subschemas(variant)


def _all_nodes() -> Iterator[tuple[str, str, dict[str, Any]]]:
    for stem, defs in DEFS.items():
        for name, node in defs.items():
            for sub in _subschemas(node):
                yield stem, name, sub


def _target(stem: str, ref: str) -> dict[str, Any]:
    match = REFERENCE.fullmatch(ref)
    assert match is not None, ref
    return DEFS[match.group(1) or stem][match.group(2)]


def _pattern_problems(pattern: str) -> list[str]:
    """Check a pattern against the dialect: ^...$ with literals, classes, groups and quantifiers."""
    if len(pattern) < 2 or not pattern.startswith("^") or not pattern.endswith("$"):
        return ["pattern must start with ^ and end with $"]
    body = pattern[1:-1]
    problems: list[str] = []
    depth = 0
    i = 0
    while i < len(body):
        ch = body[i]
        if ch == "\\":
            if body[i + 1 : i + 2] not in PUNCTUATION or i + 1 >= len(body):
                problems.append(f"escape at {i} is not escaped punctuation")
            i += 2
            continue
        if ch == "[":
            i = _skip_class(body, i, problems)
            continue
        if ch == "(":
            if body[i + 1 : i + 2] == "?":
                problems.append(f"(? at {i} is a lookaround or extension")
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth < 0:
                problems.append(f"unmatched ) at {i}")
        elif ch == "{":
            quantifier = QUANTIFIER.match(body, i)
            if quantifier is None:
                problems.append(f"{{ at {i} is not a {{m,n}} quantifier")
            else:
                i = quantifier.end()
                continue
        elif ch in ".^$]}":
            problems.append(f"unescaped {ch} at {i}")
        i += 1
    if depth != 0:
        problems.append("unclosed (")
    if not problems:
        try:
            re.compile(pattern)
        except re.error as error:
            problems.append(str(error))
    return problems


def _skip_class(body: str, start: int, problems: list[str]) -> int:
    """Walk a [...] class that starts at `start`; return the index after its closing ]."""
    i = start + 1
    if body[i : i + 1] == "^":
        i += 1
    if body[i : i + 1] == "]":
        problems.append(f"empty class at {start}")
    while i < len(body):
        ch = body[i]
        if ch == "]":
            return i + 1
        if ch == "\\":
            if body[i + 1 : i + 2] not in PUNCTUATION or i + 1 >= len(body):
                problems.append(f"escape at {i} inside a class is not escaped punctuation")
            i += 2
            continue
        if ch == "[":
            problems.append(f"nested [ at {i}")
        i += 1
    problems.append(f"unclosed [ at {start}")
    return len(body)


def _string_problems(node: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    limit = node.get("maxLength")
    if not isinstance(limit, int) or limit < 1:
        return ["string without a maxLength"]
    if node.get("minLength", 0) > limit:
        problems.append("minLength above maxLength")
    if "format" in node and node["format"] != "date-time":
        problems.append(f"unknown format {node['format']!r}")
    values = node.get("enum")
    if values is not None:
        if len(set(values)) != len(values):
            problems.append("duplicate enum value")
        if any(len(value) > limit for value in values):
            problems.append("enum value longer than maxLength")
    if "x-error" in node and node["x-error"] not in SPECIAL_ERRORS:
        problems.append(f"unknown x-error {node['x-error']!r}")
    return problems


def _numeric_problems(kind: str, node: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    lower = node.get("minimum", node.get("exclusiveMinimum"))
    if lower is None:
        problems.append(f"{kind} without a lower bound")
    if kind == "number" and "maximum" not in node:
        problems.append("number without a maximum")
    if lower is not None and "maximum" in node and lower > node["maximum"]:
        problems.append("lower bound above maximum")
    return problems


def _object_problems(node: dict[str, Any]) -> list[str]:
    if "oneOf" in node:
        return [] if node.get("x-discriminator") == "kind" else ["union without kind discriminator"]
    if "properties" in node:
        props = node["properties"]
        required = node.get("required", [])
        problems = []
        if node.get("additionalProperties") is not False:
            problems.append("closed object must set additionalProperties to false")
        if len(set(required)) != len(required) or not set(required) <= set(props):
            problems.append("required lists a missing or repeated field")
        if "x-key-pattern" in node:
            problems.append("x-key-pattern on an object with properties")
        return problems
    if isinstance(node.get("additionalProperties"), dict):
        return ["map must not list required"] if "required" in node else []
    return ["object without properties, a map or x-any"]


def _node_problems(node: dict[str, Any]) -> list[str]:
    if "$ref" in node:
        return [] if set(node) <= {"$ref", "description"} else ["a reference must stand alone"]
    if "x-any" in node:
        ok = node["x-any"] is True and set(node) <= {"x-any", "type", "description"}
        return [] if ok else ["bad x-any node"]
    kind = node.get("type")
    if isinstance(kind, list):
        if len(kind) != 2 or "null" not in kind:
            return ["nullable type must be one type plus null"]
        kind = next(item for item in kind if item != "null")
    if kind not in JSON_TYPES:
        return [f"unknown type {kind!r}"]
    all_owned = set().union(*TYPE_KEYWORDS.values())
    stray = sorted(set(node) & (all_owned - TYPE_KEYWORDS[kind]))
    if stray:
        return [f"keywords {stray} do not belong to a {kind}"]
    if "x-error" in node and "enum" not in node:
        return ["x-error only goes on an enum"]
    if kind == "string":
        return _string_problems(node)
    if kind == "boolean":
        return []
    if kind in ("integer", "number"):
        return _numeric_problems(kind, node)
    if kind == "array":
        problems = [] if isinstance(node.get("items"), dict) else ["array without items"]
        limit = node.get("maxItems")
        if not isinstance(limit, int) or limit < 1:
            problems.append("array without maxItems")
        elif node.get("minItems", 0) > limit:
            problems.append("minItems above maxItems")
        return problems
    return _object_problems(node)


def _strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)


def _depth(value: Any) -> int:
    if isinstance(value, dict):
        return 1 + max((_depth(item) for item in value.values()), default=0)
    if isinstance(value, list):
        return 1 + max((_depth(item) for item in value), default=0)
    return 0


def _pointer_exists(value: Any, pointer: str) -> bool:
    """True when an RFC 6901 pointer names a place inside `value`."""
    if pointer == "":
        return True
    if not pointer.startswith("/"):
        return False
    node = value
    for raw in pointer[1:].split("/"):
        token = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and token in node:
            node = node[token]
        elif isinstance(node, list) and token.isdigit() and int(token) < len(node):
            node = node[int(token)]
        else:
            return False
    return True


def _has_greek(text: str) -> bool:
    return any("\u0370" <= ch <= "\u03ff" or "\u1f00" <= ch <= "\u1fff" for ch in text)


def _has_surrogate(value: Any) -> bool:
    return any("\ud800" <= ch <= "\udfff" for text in _strings(value) for ch in text)


def _examples(kind: str) -> Iterator[tuple[Path, str, dict[str, Any]]]:
    for stem in STEMS:
        for path in sorted((EXAMPLE_DIR / stem / kind).glob("*.json")):
            yield path, stem, _load(path)


def _no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    keys = [key for key, _ in pairs]
    if len(keys) != len(set(keys)):
        raise _Probe
    return dict(pairs)


def _no_non_finite(name: str) -> float:
    raise _Probe


def _no_overflow(text: str) -> float:
    number = float(text)
    if math.isinf(number):
        raise _Probe
    return number


def _probe(text: str, **hooks: Any) -> bool:
    """True when the hooks raise the probe error. Other syntax errors count as not a match."""
    try:
        json.loads(text, **hooks)
    except _Probe:
        return True
    except json.JSONDecodeError:
        return False
    return False


def _reader_fails(code: str, text: str, max_bytes: int | None) -> bool:
    """Does `text` really cause the reader error `code`? Standard json plus strict hooks."""
    if code == "ERR_JSON_SYNTAX":
        try:
            json.loads(text)
        except json.JSONDecodeError:
            return True
        return False
    if code == "ERR_JSON_SIZE":
        return max_bytes is not None and len(text.encode("utf-8")) > max_bytes
    if code == "ERR_JSON_DUPLICATE_KEY":
        return _probe(text, object_pairs_hook=_no_duplicate_keys)
    if code == "ERR_JSON_NUMBER":
        return _probe(text, parse_constant=_no_non_finite, parse_float=_no_overflow)
    if code == "ERR_JSON_DEPTH":
        try:
            return _depth(json.loads(text)) > DEPTH_LIMIT
        except json.JSONDecodeError:
            return False
    if code == "ERR_JSON_UNICODE":
        try:
            return _has_surrogate(json.loads(text))
        except json.JSONDecodeError:
            return False
    return False


def test_the_schema_files_are_the_listed_ones() -> None:
    assert sorted(SCHEMAS) == sorted(STEMS)


def test_root_keys_and_version() -> None:
    for stem, doc in SCHEMAS.items():
        assert set(doc) == ROOT_KEYS, stem
        assert doc["x-version"] == "1.0.0", stem
        assert doc["$id"] == f"https://harness.invalid/schemas/{stem}.schema.json", stem
        assert doc["$schema"] == "https://json-schema.org/draft/2020-12/schema", stem
        assert doc["title"] and doc["description"], stem
        assert doc["$defs"], stem


def test_only_dialect_keywords_are_used() -> None:
    unknown = [
        f"{stem}/{name}: {sorted(set(node) - NODE_KEYS)}"
        for stem, name, node in _all_nodes()
        if set(node) - NODE_KEYS
    ]
    assert unknown == []


def test_type_names_are_unique_and_pascal_case() -> None:
    names = [name for defs in DEFS.values() for name in defs]
    duplicates = sorted(name for name, count in Counter(names).items() if count > 1)
    not_pascal = [name for name in names if not TYPE_NAME.fullmatch(name)]
    assert duplicates == []
    assert not_pascal == []


def test_references_resolve() -> None:
    problems = []
    for stem, name, node in _all_nodes():
        ref = node.get("$ref")
        if ref is None:
            continue
        match = REFERENCE.fullmatch(ref)
        target_defs = DEFS.get(match.group(1) or stem, {}) if match else {}
        if not match or match.group(2) not in target_defs:
            problems.append(f"{stem}/{name}: {ref}")
    assert problems == []


def test_union_variants_carry_a_kind_constant() -> None:
    problems = []
    for stem, name, node in _all_nodes():
        for variant in node.get("oneOf", []):
            target = _target(stem, variant["$ref"])
            kind = target.get("properties", {}).get("kind", {})
            if (
                kind.get("type") != "string"
                or "const" not in kind
                or "kind" not in target.get("required", [])
            ):
                problems.append(f"{stem}/{name} -> {variant['$ref']}")
    assert problems == []


def test_patterns_follow_the_rules() -> None:
    problems = []
    for stem, name, node in _all_nodes():
        for key in ("pattern", "x-key-pattern"):
            if key in node:
                problems += [f"{stem}/{name}: {issue}" for issue in _pattern_problems(node[key])]
    assert problems == []


def test_every_node_has_the_required_shape() -> None:
    problems = []
    for stem, name, node in _all_nodes():
        problems += [f"{stem}/{name}: {issue}" for issue in _node_problems(node)]
    assert problems == []


def test_every_type_has_a_description() -> None:
    # Fields whose meaning is obvious may go without one; the README says which ones need text.
    missing = [
        f"{stem}/{name}"
        for stem, defs in DEFS.items()
        for name, node in defs.items()
        if not node.get("description")
    ]
    assert missing == []


def test_counters_start_at_zero() -> None:
    signed = [
        f"{stem}/{name}.{key}"
        for stem, defs in DEFS.items()
        for name, node in defs.items()
        for key, prop in node.get("properties", {}).items()
        if prop.get("type") == "integer"
        and prop.get("minimum", 0) < 0
        and (stem, name, key) not in SIGNED_INTEGER_FIELDS
    ]
    assert signed == []


def test_no_field_holds_a_secret() -> None:
    problems = [
        f"{stem}/{name}.{key}"
        for stem, defs in DEFS.items()
        for name, node in defs.items()
        for key in node.get("properties", {})
        if SECRET_FIELD.search(key) and (stem, name, key) not in SECRET_FIELD_ALLOWED
    ]
    assert problems == []


def _sql_enum_columns() -> dict[tuple[str, str], list[str]]:
    """Every enum comment (values joined by |) in the SQL of Appendix A."""
    text = PLAN.read_text(encoding="utf-8")
    start = text.index("## Appendix A")
    end = text.index("## Appendix B", start)
    found: dict[tuple[str, str], list[str]] = {}
    table = ""
    for raw in text[start:end].splitlines():
        line = raw.strip()
        create = re.match(r"CREATE TABLE (\w+) \(", line)
        if create:
            table = create.group(1)
            continue
        column = re.match(r"(\w+) TEXT\b[^-]*--\s*(.*)$", line)
        if column and " | " in column.group(2):
            found[(table, column.group(1))] = [v.strip() for v in column.group(2).split(" | ")]
    return found


def test_sql_enums_have_the_schema_values() -> None:
    found = _sql_enum_columns()
    assert set(found) == set(SQL_ENUMS), sorted(set(found) ^ set(SQL_ENUMS))
    for key, (stem, name) in SQL_ENUMS.items():
        sql_values = found[key]
        if key == ("otel_spans", "name"):
            sql_values = [v if v.startswith("harness.") else f"harness.{v}" for v in sql_values]
        schema_values = DEFS[stem][name]["enum"]
        assert len(set(schema_values)) == len(schema_values), key
        assert len(set(sql_values)) == len(sql_values), key
        assert set(sql_values) <= set(schema_values), key
        assert set(schema_values) - set(sql_values) == LATER_VALUES.get(key, set()), key


def test_every_schema_has_its_examples() -> None:
    folders = {path.name for path in EXAMPLE_DIR.iterdir() if path.is_dir()}
    assert folders == set(STEMS)
    for stem in STEMS:
        good = list((EXAMPLE_DIR / stem / "good").glob("*.json"))
        bad = list((EXAMPLE_DIR / stem / "bad").glob("*.json"))
        assert len(good) >= MIN_GOOD, stem
        assert len(bad) >= MIN_BAD, stem


def test_good_examples_have_a_known_type_and_value() -> None:
    for path, stem, doc in _examples("good"):
        assert set(doc) == {"type", "value"}, path
        assert doc["type"] in DEFS[stem], path


def test_bad_examples_have_a_known_expectation() -> None:
    for path, stem, doc in _examples("bad"):
        expect = doc.get("expect")
        assert isinstance(expect, dict) and set(expect) == {"code", "path"}, path
        code, pointer = expect["code"], expect["path"]
        assert code in ADR_CODES, path
        assert isinstance(pointer, str) and (pointer == "" or pointer.startswith("/")), path
        assert set(doc) <= {"type", "expect", "value", "text", "max_bytes"}, path
        assert ("text" in doc) != ("value" in doc), path
        if "max_bytes" in doc:
            assert "text" in doc and isinstance(doc["max_bytes"], int), path
        if code == "ERR_JSON_SIZE":
            assert "max_bytes" in doc, path
        if code.startswith("ERR_JSON_"):
            assert "text" in doc and pointer == "", path
        else:
            assert "value" in doc, path
        if code == "ERR_UNKNOWN_TYPE":
            assert pointer == "" and doc["type"] not in ALL_TYPES, path
        else:
            assert doc["type"] in DEFS[stem], path
            assert _pointer_exists(doc.get("value"), pointer), path
        if code in ("ERR_SCHEMA_DEPTH", "ERR_JSON_DEPTH") and "value" in doc:
            assert _depth(doc["value"]) > DEPTH_LIMIT, path


def test_reader_examples_really_fail_for_their_code() -> None:
    for path, _stem, doc in _examples("bad"):
        code = doc["expect"]["code"]
        if code.startswith("ERR_JSON_"):
            assert _reader_fails(code, doc["text"], doc.get("max_bytes")), path


def test_every_type_has_a_good_example() -> None:
    covered: set[tuple[str, str]] = set()

    def mark(node: dict[str, Any], value: Any, here: str) -> None:
        if "$ref" in node:
            match = REFERENCE.fullmatch(node["$ref"])
            assert match is not None, node["$ref"]
            stem = match.group(1) or here
            covered.add((stem, match.group(2)))
            mark(DEFS[stem][match.group(2)], value, stem)
            return
        if value is None:
            return
        if "oneOf" in node and isinstance(value, dict):
            for variant in node["oneOf"]:
                if _target(here, variant["$ref"])["properties"]["kind"]["const"] == value.get(
                    "kind"
                ):
                    mark(variant, value, here)
                    return
            return
        if isinstance(value, dict) and "properties" in node:
            for key, sub in node["properties"].items():
                if key in value:
                    mark(sub, value[key], here)
        elif isinstance(value, dict) and isinstance(node.get("additionalProperties"), dict):
            for item in value.values():
                mark(node["additionalProperties"], item, here)
        elif isinstance(value, list) and isinstance(node.get("items"), dict):
            for item in value:
                mark(node["items"], item, here)

    for _path, stem, doc in _examples("good"):
        covered.add((stem, doc["type"]))
        mark(DEFS[stem][doc["type"]], doc["value"], stem)
    every = {(stem, name) for stem, defs in DEFS.items() for name in defs}
    assert sorted(every - covered) == []


def test_every_error_code_of_the_decision_record_has_a_bad_example() -> None:
    codes = {doc["expect"]["code"] for _path, _stem, doc in _examples("bad")}
    assert sorted(ADR_CODES - codes) == []


def test_good_examples_include_greek_and_mixed_text() -> None:
    texts = [text for _path, _stem, doc in _examples("good") for text in _strings(doc["value"])]
    assert any(_has_greek(text) for text in texts)
    assert any(
        _has_greek(text) and any(ch.isascii() and ch.isalpha() for ch in text) for text in texts
    )


def test_examples_never_hold_a_session_token() -> None:
    for path in EXAMPLE_DIR.rglob("*.json"):
        assert '"session_token"' not in path.read_text(encoding="utf-8"), path


def test_the_changelog_names_every_public_interface_and_its_version() -> None:
    """One public changelog for CLI JSON, HTTP, events and plugin manifests (plan H1)."""
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    section = text.partition("## Public contracts\n")[2].partition("\n## ")[0]
    latest = section.partition("\n### ")[2].partition("\n### ")[0]
    versions = {doc["x-version"] for doc in SCHEMAS.values()}
    assert latest.startswith(f"Contracts {max(versions)}"), "the newest version comes first"
    for interface in ("CLI JSON", "HTTP", "Events", "Plugin manifests"):
        assert f"- **{interface}:**" in latest, interface
    named = {word for word in re.findall(r"`([A-Z][A-Za-z0-9]+)`", latest)}
    assert named and named <= ALL_TYPES, sorted(named - ALL_TYPES)


def test_the_readme_names_the_rules_that_the_kernel_checks() -> None:
    """A rule over several fields is in no schema, so the README is its only contract."""
    text = " ".join((SCHEMA_DIR / "README.md").read_text(encoding="utf-8").split())
    rules = text.partition("- **Cross-field rules**")[2].partition("- **Secrets.**")[0]
    fields = ("tokenizer_file", "tokenizer_sha256", "chat_template_sha256", "commit", "version")
    for field in (*fields, "upper_bound", "state_reason", "ci_low"):
        assert f"`{field}`" in rules, field
