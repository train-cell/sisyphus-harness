"""Names shared by the dialect reader and the three generators (ADR 0001)."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable

NAME_PATTERN = re.compile(r"[A-Z][A-Za-z0-9]*")
PROPERTY_PATTERN = re.compile(r"[A-Za-z][A-Za-z0-9_-]*")
RUST_KEYWORDS = frozenset(
    [
        "as",
        "async",
        "await",
        "break",
        "const",
        "continue",
        "crate",
        "dyn",
        "else",
        "enum",
        "extern",
        "false",
        "fn",
        "for",
        "if",
        "impl",
        "in",
        "let",
        "loop",
        "match",
        "mod",
        "move",
        "mut",
        "pub",
        "ref",
        "return",
        "self",
        "Self",
        "static",
        "struct",
        "super",
        "trait",
        "true",
        "type",
        "unsafe",
        "use",
        "where",
        "while",
        "abstract",
        "become",
        "box",
        "do",
        "final",
        "gen",
        "macro",
        "override",
        "priv",
        "try",
        "typeof",
        "unsized",
        "virtual",
        "yield",
    ]
)
PYTHON_KEYWORDS = frozenset(
    [
        "False",
        "None",
        "True",
        "and",
        "as",
        "assert",
        "async",
        "await",
        "break",
        "class",
        "continue",
        "def",
        "del",
        "elif",
        "else",
        "except",
        "finally",
        "for",
        "from",
        "global",
        "if",
        "import",
        "in",
        "is",
        "lambda",
        "nonlocal",
        "not",
        "or",
        "pass",
        "raise",
        "return",
        "try",
        "while",
        "with",
        "yield",
    ]
)
# Names that pydantic reserves on every model, so a field may not use them.
PYDANTIC_RESERVED = frozenset(
    [
        "copy",
        "dict",
        "json",
        "schema",
        "schema_json",
        "validate",
        "construct",
        "fields",
        "from_orm",
        "parse_obj",
        "parse_raw",
        "parse_file",
        "model_fields",
        "model_config",
        "model_dump",
    ]
)


def escape_hidden(text: str, escape: Callable[[int], str]) -> str:
    """Writes control, format and line separator characters as escapes of the target language, so
    that a person who reads a generated file sees every character."""
    return "".join(
        escape(ord(char)) if unicodedata.category(char) in {"Cc", "Cf", "Zl", "Zp"} else char
        for char in text
    )


def pointer_escape(part: str) -> str:
    """RFC 6901 escaping of one reference token."""
    return part.replace("~", "~0").replace("/", "~1")


def pascal_case(text: str) -> str:
    """`max-steps` becomes `MaxSteps`, `core_code` becomes `CoreCode`."""
    parts = re.split(r"[^A-Za-z0-9]+", text)
    return "".join(part[:1].upper() + part[1:] for part in parts if part)


def snake_case(name: str) -> str:
    """`runId` becomes `run_id`, `max-steps` becomes `max_steps`."""
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name.replace("-", "_"))
    return spaced.lower()


def variant_name(value: str, index: int) -> str:
    """A Rust enum variant for one string value. Values without letters get a fixed fallback."""
    name = pascal_case(value)
    if not name:
        return f"Value{index}"
    if not name[0].isalpha():
        return "V" + name
    return name


def is_rust_keyword(name: str) -> bool:
    return name in RUST_KEYWORDS


def is_python_safe(name: str) -> bool:
    return name.isidentifier() and name not in PYTHON_KEYWORDS and name not in PYDANTIC_RESERVED
