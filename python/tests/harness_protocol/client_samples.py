"""Sample values from a method's description, for the tests of the Python method table.

A sample is valid for the checker it was made from. A contract type takes its sample from the
schemas' good examples; the primitive names and the enumerations take theirs from the schemas.
This mirrors packages/protocol/test/client/support/samples.ts."""

from __future__ import annotations

import json
from functools import cache
from typing import Final, cast

from harness_protocol.client.checks import Desc
from tests.harness_protocol.protocol_fixtures import contracts_root

PRIMITIVES: Final[dict[str, object]] = {"Id": "sample-id", "Sha256": "0" * 64}


@cache
def _good_examples() -> dict[str, object]:
    found: dict[str, object] = {}
    files = sorted((contracts_root() / "examples").rglob("good/*.json"))
    if not files:
        raise FileNotFoundError(f"no good examples under {contracts_root()}/examples")
    for path in files:
        doc = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(doc, dict) and isinstance(doc.get("type"), str) and "value" in doc:
            found.setdefault(doc["type"], doc["value"])
    return found


@cache
def _enum_sample(name: str) -> object:
    for path in sorted(contracts_root().glob("*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        defs = doc.get("$defs") if isinstance(doc, dict) else None
        entry = defs.get(name) if isinstance(defs, dict) else None
        values = entry.get("enum") if isinstance(entry, dict) else None
        if isinstance(values, list) and values:
            return values[0]
    raise LookupError(f"no sample for the contract type {name}")


def _contract_sample(name: str) -> object:
    examples = _good_examples()
    if name in examples:
        return examples[name]
    if name in PRIMITIVES:
        return PRIMITIVES[name]
    return _enum_sample(name)


def _of(desc: Desc) -> Desc:
    return cast(Desc, desc["of"])


def sample(desc: Desc) -> object:
    """A value the checker of this description accepts. A `never` description has none."""
    kind = desc["t"]
    if kind == "str":
        return "x"
    if kind == "int":
        return 1
    if kind == "num":
        return 1.5
    if kind == "bool":
        return True
    if kind == "lit":
        return desc["v"]
    if kind == "enum":
        return cast(list[object], desc["v"])[0]
    if kind == "json":
        return {"note": "x"}
    if kind == "list":
        return [sample(_of(desc))]
    if kind == "tuple":
        return [sample(cast(Desc, item)) for item in cast(list[object], desc["items"])]
    if kind == "contract":
        return _contract_sample(str(desc["name"]))
    if kind in ("optional", "nullable", "command"):
        return sample(_of(desc))
    if kind == "object":
        fields = cast(dict[str, Desc], desc["fields"])
        return {key: sample(field) for key, field in fields.items()}
    raise ValueError(f"a {kind} description has no sample")


def with_unknown_key(desc: Desc, value: object) -> object:
    """The same value with one key the description does not have, where it checks an object."""
    kind = desc["t"]
    if kind in ("object", "contract"):
        assert isinstance(value, dict), f"a {kind} sample is an object"
        return {**value, "unknown_field": 1}
    if kind == "list":
        assert isinstance(value, list) and value, "a list sample has one item"
        return [with_unknown_key(_of(desc), value[0])]
    if kind in ("optional", "nullable", "command"):
        return with_unknown_key(_of(desc), value)
    raise ValueError(f"a {kind} description has no key to add")


def has_keys(desc: Desc) -> bool:
    """Whether the description has an object a key can be added to, through a list or optional."""
    kind = desc["t"]
    if kind in ("object", "contract"):
        return True
    if kind in ("list", "optional", "nullable", "command"):
        return has_keys(_of(desc))
    return False
