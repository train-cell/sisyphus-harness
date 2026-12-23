"""The method table of the client.

Every method the kernel registers: who may call it, whether it writes, whether it takes a
command_id, how it repeats, and the description of its parameters and its answer. The table is
methods.json, which the TypeScript table writes (packages/protocol/scripts/describe-methods.ts); a
test keeps the two equal. The checks are in checks.py. Nothing here is written by hand, so the two
languages cannot disagree."""

from __future__ import annotations

import json
from dataclasses import dataclass
from importlib import resources
from typing import Final

from harness_protocol.client.checks import Desc, check, named

__all__ = ["METHODS", "Method", "named"]


@dataclass(frozen=True)
class Method:
    principals: tuple[str, ...]
    writes: bool
    command_id: bool
    repeat: str
    params_desc: Desc
    result_desc: Desc

    def params(self, value: object) -> None:
        """Accepts the parameters, or raises the ContractError of the first member refused."""
        check(self.params_desc, value)

    def result(self, value: object) -> None:
        """Accepts the answer or raises the ContractError of the first member that is refused."""
        check(self.result_desc, value)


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
            command_id=bool(entry["command_id"]),
            repeat=str(entry["repeat"]),
            params_desc=entry["params"],
            result_desc=entry["result"],
        )
    return table


METHODS: Final[dict[str, Method]] = _load()
