"""The negative cases of a grown tool pack: the ones that we write, and what the model's own have to
be (plan §10.7 "at least 10 negative cases", §11.5 G1 "ten meaningful negative tests").

A program that a model wrote is not judged only by cases that the same model wrote. From the schema
of each tool and one input that is right, we make inputs that are wrong in exactly one place, and
the kit asks the program all of them. The model's own cases have to be of several kinds, because ten
times the same mistake is one test.

What an input is refused for has a fixed code, so that a case of ours can name it. The model is told
these codes. They are the ones of the template (`templates/organs/toolpack_template`).
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping, Sequence
from typing import Any, Final

from harness_evolve.observe.record import Json

SHAPE: Final = "ERR_SHAPE"
FIELD: Final = "ERR_FIELD"
TOOL: Final = "ERR_TOOL"
ARGS: Final = "ERR_ARGS"
TYPE: Final = "ERR_ARG_TYPE"
LONG: Final = "ERR_TOO_LONG"
MANY: Final = "ERR_TOO_MANY"
RANGE: Final = "ERR_RANGE"
# What the model is told. Every other code is its own, for a value that fits the schema and that the
# tool cannot use all the same.
CODES: Final[Mapping[str, str]] = {
    SHAPE: "the input is no object",
    FIELD: "the input, or args, has a member that is not known",
    TOOL: "tool is missing, or is not exactly a name of tools.json",
    ARGS: "args is missing, or is no object",
    TYPE: "a required argument is missing, or a value has another type than its schema says",
    LONG: "a text has more letters than maxLength",
    MANY: "a list has more items than maxItems",
    RANGE: "a number is below minimum or above maximum, or a value is not in enum",
}
# A case of ours begins with this. A name of the model that does is refused.
OURS: Final = "ours-"
# The fewest cases of the model's own, and the fewest kinds of mistakes in them.
MIN_NEGATIVE: Final = 10
MIN_KINDS: Final = 5
# The kit takes no longer name of a case.
MOST_NAME: Final = 64
# Greek letters that look like Latin ones. A name with one of them is another name.
_ALIKE: Final = str.maketrans("aeiknoptuvxyABEHIKMNOPTXYZ", "αεικηορτυνχγΑΒΕΗΙΚΜΝΟΡΤΧΥΖ")
_OTHER_TYPES: Final[tuple[Any, ...]] = (5, "5", True, [])


def kind_of(value: Any, tools: Sequence[Json]) -> str:
    """What is wrong with an input, by the schemas alone. An input that fits its schema is refused
    for what it means, and only the program can say that: then the kind is empty."""
    if not isinstance(value, dict):
        return SHAPE
    if set(value) - {"tool", "args"}:
        return FIELD
    by_name = {tool["name"]: tool for tool in tools}
    name = value.get("tool")
    if not isinstance(name, str) or name not in by_name:
        return TOOL
    args = value.get("args")
    if not isinstance(args, dict):
        return ARGS
    schema = by_name[name]["input_schema"]
    known: Json = schema.get("properties", {})
    if set(args) - set(known):
        return FIELD
    if set(schema.get("required", [])) - set(args):
        return f"{TYPE} missing"
    wrong = (_wrong_with(one, known[key]) for key, one in args.items())
    return next((kind for kind in wrong if kind), "")


def kinds_in(negative: Sequence[Json], tools: Sequence[Json]) -> set[str]:
    """The different kinds of mistakes in cases. Of those that fit the schema each code is one."""
    return {kind_of(one["input"], tools) or str(one["refuse"]) for one in negative}


def _wrong_with(value: Any, schema: Json) -> str:
    if not _is_a(value, schema["type"]):
        return TYPE
    if "enum" in schema and value not in schema["enum"]:
        return RANGE
    if isinstance(value, str):
        return LONG if len(value) > schema.get("maxLength", len(value)) else ""
    if isinstance(value, list):
        if len(value) > schema.get("maxItems", len(value)):
            return MANY
        return next((kind for one in value if (kind := _wrong_with(one, schema["items"]))), "")
    if isinstance(value, bool) or value is None:
        return ""
    is_within = schema.get("minimum", value) <= value <= schema.get("maximum", value)
    return "" if is_within else RANGE


def _is_a(value: Any, wanted: str) -> bool:
    if isinstance(value, bool):
        return wanted == "boolean"
    if wanted == "integer":
        # So does JavaScript: a number that is too large for an `int` of the reader is whole too.
        return isinstance(value, int) or (isinstance(value, float) and value.is_integer())
    if wanted == "number":
        return isinstance(value, (int, float))
    return isinstance(value, {"string": str, "array": list}.get(wanted, ()))


def inputs_of(cases: Sequence[Json]) -> set[str]:
    """The different inputs of cases, however their members are ordered."""
    return {json.dumps(one["input"], sort_keys=True) for one in cases}


def ours_for(tools: Sequence[Json], positive: Sequence[Json]) -> list[Json]:
    """Our cases: about the input as a whole once, and about the arguments of each tool. Each is a
    right input of the pack with one mistake, so only that mistake can be what it is refused for."""
    right = {one["input"]["tool"]: one["input"] for one in reversed(positive)}
    first = tools[0]
    known = first["input_schema"].get("properties", {})
    found = [
        *_about_the_input(right[first["name"]], known),
        *_about_the_name(right[first["name"]], tools),
    ]
    for tool in tools:
        found += _about_the_arguments(right[tool["name"]], tool)
    # Two tools can give the same wrong input only when nothing of it depends on the tool.
    seen: dict[str, Json] = {}
    for number, (what, wrong, code) in enumerate(found, start=1):
        case_id = f"{OURS}{number}-{what}"[:MOST_NAME].rstrip("-_")
        case = {"case_id": case_id, "input": wrong, "refuse": code}
        seen.setdefault(json.dumps(wrong, sort_keys=True), case)
    return list(seen.values())


Wrong = tuple[str, Any, str]


def _about_the_input(right: Json, known: Json) -> Iterator[Wrong]:
    name, args = right["tool"], right["args"]
    more = "force"
    while more in known:
        more += "_all"
    yield "no-object", name, SHAPE
    yield "a-list", [right], SHAPE
    yield "unknown-member", {**right, "force": True}, FIELD
    yield "no-tool", {"args": args}, TOOL
    yield "no-args", {"tool": name}, ARGS
    yield "args-as-text", {"tool": name, "args": json.dumps(args, ensure_ascii=False)}, ARGS
    yield "unknown-argument", {"tool": name, "args": {**args, more: True}}, FIELD


def _about_the_name(right: Json, tools: Sequence[Json]) -> Iterator[Wrong]:
    names, args = {tool["name"] for tool in tools}, right["args"]
    others = {
        "other-tool": f"{right['tool']}_all",
        "a-word-of-the-language": "constructor",
        "look-alike": _alike(right["tool"]),
    }
    for what, name in others.items():
        if name not in names:
            yield what, {"tool": name, "args": args}, TOOL


def _alike(name: str) -> str:
    """The name with Greek letters that a person cannot tell from the Latin ones. A name without
    such a letter gets a mark that nobody sees."""
    other = name.translate(_ALIKE)
    return other if other != name else f"{name}\u0301"


def _about_the_arguments(right: Json, tool: Json) -> Iterator[Wrong]:
    name, args, schema = right["tool"], right["args"], tool["input_schema"]
    known: Json = schema.get("properties", {})
    for key, one in known.items():
        rest = {other: value for other, value in args.items() if other != key}
        if key in schema.get("required", []):
            yield f"{name}-{key}-missing", {"tool": name, "args": rest}, TYPE
        yield f"{name}-{key}-null", {"tool": name, "args": {**args, key: None}}, TYPE
        wrong = next(value for value in _OTHER_TYPES if not _is_a(value, one["type"]))
        yield f"{name}-{key}-other-type", {"tool": name, "args": {**args, key: wrong}}, TYPE
        for what, value, code in _beyond(one):
            yield f"{name}-{key}-{what}", {"tool": name, "args": {**args, key: value}}, code


def _beyond(schema: Json) -> Iterator[Wrong]:
    """Values of the right type outside of the limits of the schema."""
    kind = schema["type"]
    if "enum" in schema:
        yield "not-in-the-list", f"{max(schema['enum'], key=len)}x", RANGE
    elif kind == "string":
        yield "too-long", "a" * (schema["maxLength"] + 1), LONG
    elif kind == "array":
        item = _smallest(schema["items"])
        yield "too-many", [item] * (schema["maxItems"] + 1), MANY
        wrong = next(value for value in _OTHER_TYPES if not _is_a(value, schema["items"]["type"]))
        yield "wrong-item", [wrong], TYPE
    elif kind in ("integer", "number"):
        yield "too-small", schema["minimum"] - 1, RANGE
        yield "too-large", schema["maximum"] + 1, RANGE


def _smallest(schema: Json) -> Any:
    """A value that the schema of an item takes."""
    if "enum" in schema:
        return schema["enum"][0]
    return {"string": "a", "boolean": True}.get(schema["type"], schema.get("minimum", 0))
