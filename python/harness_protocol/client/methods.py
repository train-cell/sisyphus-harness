"""The method table of the client.

Every method the kernel registers: who may call it, whether it writes, how it repeats, the names
of its parameter and answer types, and the description of its parameters and its answer. A write
that repeats by command_id or by key has its parameters in a command envelope. The table is
methods.json, which the TypeScript table writes (packages/protocol/scripts/describe-methods.ts); a
test keeps the two equal. The checks are in checks.py. Nothing here is written by hand, so the two
languages cannot disagree."""

from __future__ import annotations

import json
from dataclasses import dataclass
from importlib import resources
from typing import Final

from harness_protocol.client.checks import Desc, check, named
from harness_protocol.client.common import DEFAULT_CALL_MS

__all__ = ["METHODS", "Method", "named"]


@dataclass(frozen=True)
class Method:
    principals: tuple[str, ...]
    writes: bool
    repeat: str
    # How long a call waits when the caller does not say.
    deadline_ms: int
    params_type: str | None
    result_type: str
    params_desc: Desc
    result_desc: Desc

    def params(self, value: object) -> None:
        """Accepts the parameters, or raises the ContractError of the first member refused."""
        check(self.params_desc, value)

    def result(self, value: object) -> None:
        """Accepts the answer or raises the ContractError of the first member that is refused."""
        check(self.result_desc, value)


def _type_name(value: object) -> str | None:
    return None if value is None else str(value)


def _load() -> dict[str, Method]:
    text = resources.files("harness_protocol.client").joinpath("methods.json").read_text("utf-8")
    document = json.loads(text)
    if not isinstance(document, dict) or not isinstance(document.get("methods"), dict):
        raise TypeError("methods.json has no methods object")
    table: dict[str, Method] = {}
    for name, entry in document["methods"].items():
        table[name] = Method(
            principals=tuple(entry["principals"]),
            writes=bool(entry["writes"]),
            repeat=str(entry["repeat"]),
            deadline_ms=int(entry.get("deadline_ms", DEFAULT_CALL_MS)),
            params_type=_type_name(entry["types"]["params"]),
            result_type=str(entry["types"]["result"]),
            params_desc=entry["params"],
            result_desc=entry["result"],
        )
    return table


METHODS: Final[dict[str, Method]] = _load()
