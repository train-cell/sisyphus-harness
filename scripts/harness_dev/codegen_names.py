"""Names and pattern rules shared by the dialect reader and the three generators (ADR 0001)."""

from __future__ import annotations

import re

NAME_PATTERN = re.compile(r"^[A-Z][A-Za-z0-9]*$")
PROPERTY_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9_-]*$")
QUANTIFIER = re.compile(r"\{[0-9]+(,[0-9]*)?\}")
# Escapes that keep their meaning in JavaScript (u flag), Python and the Rust regex crate.
ESCAPE_OUTSIDE = set("\\^$.|?*+()[]{}")
ESCAPE_INSIDE = set("\\]^-[")
# Set operators of the Rust regex crate. The dialect leaves them out, so all three engines agree.
CLASS_OPERATORS = ("&", "~")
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


def normalize_pattern(body: str) -> str:
    """Rewrite a dialect pattern (without its ^ and $) into the one form all three engines read.

    Only the escapes in ESCAPE_OUTSIDE and ESCAPE_INSIDE stay escaped; other punctuation is written
    as itself. Anything the dialect leaves out is refused with the reason.
    """
    out: list[str] = []
    index = 0
    in_class = False
    class_start = False
    while index < len(body):
        char = body[index]
        nxt = body[index + 1] if index + 1 < len(body) else ""
        if char == "\\":
            if not nxt or not (nxt.isascii() and not nxt.isalnum()):
                raise ValueError("only escaped punctuation is allowed in a pattern")
            keep = ESCAPE_INSIDE if in_class else ESCAPE_OUTSIDE
            out.append("\\" + nxt if nxt in keep else nxt)
            index += 2
            class_start = False
            continue
        if in_class:
            if char == "]" and class_start:
                raise ValueError(
                    'an empty or leading "]" in a character class is outside the dialect'
                )
            if char == "]":
                in_class = False
                out.append(char)
            elif char == "[" or (char in CLASS_OPERATORS and nxt == char):
                # Rust reads "&&", "~~" as set operators and "[" as a nested class; single ones are
                # literals.
                raise ValueError(
                    f'"{char}{nxt if char != "[" else ""}" inside a character class is outside the dialect'  # noqa: E501
                )
            elif char == "-" and nxt == "-":
                raise ValueError('"--" inside a character class is outside the dialect')
            else:
                out.append(char)
                class_start = False
            index += 1
            continue
        if char == "[":
            in_class = True
            class_start = True
            out.append(char)
            if nxt == "^":
                out.append("^")
                index += 1
            index += 1
            continue
        if char == "(":
            if nxt == "?":
                raise ValueError("lookaround and special groups are outside the dialect")
            out.append(char)
        elif char in ")|":
            out.append(char)
        elif char in "?*+":
            if nxt in ("?", "+"):
                raise ValueError("lazy or possessive quantifiers are outside the dialect")
            out.append(char)
        elif char == "{":
            match = QUANTIFIER.match(body, index)
            if match is None:
                raise ValueError('"{" must start a quantifier such as {2,5}')
            out.append(match.group(0))
            index = match.end()
            continue
        elif char in ".^$}]":
            raise ValueError(f'"{char}" must be escaped in a pattern')
        else:
            out.append(char)
        index += 1
    if in_class:
        raise ValueError("a character class is not closed")
    result = "".join(out)
    try:
        re.compile(f"(?:{result})")
    except re.error as error:
        raise ValueError(f"pattern does not compile: {error}") from error
    return result


def is_rust_keyword(name: str) -> bool:
    return name in RUST_KEYWORDS


def is_python_safe(name: str) -> bool:
    return name.isidentifier() and name not in PYTHON_KEYWORDS and name not in PYDANTIC_RESERVED
