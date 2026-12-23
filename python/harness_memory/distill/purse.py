"""Money and tokens for the runs are set aside before a round begins, and settled after it."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol

from harness_protocol.client import KernelError

from harness_memory.vault.index import Caller, Json

_NOT_ENOUGH: Final = frozenset(
    {"ERR_BUDGET_EXHAUSTED", "ERR_PRICE_UNKNOWN", "ERR_AWAY_REFUSED", "ERR_PAUSED"}
)


@dataclass(frozen=True, slots=True)
class Need:
    """The most that a round can use."""

    tokens: int
    cost_usd: float | None


class Purse(Protocol):
    def set_aside(self, name: str, attempt: int, need: Need) -> str:
        """Why there is not enough, or "" when it was set aside. The same round has the same name,
        also after a crash, and is set aside only once."""
        ...

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None: ...


class KernelPurse:
    """The budget of a run in the kernel (`guards.reserve`, `guards.settle`)."""

    def __init__(self, system: Caller, *, run_id: str, lease_epoch: int, provider_id: str) -> None:
        self._system = system
        self._lease: Json = {"run_id": run_id, "lease_epoch": lease_epoch}
        self._provider = provider_id
        self._entries: dict[str, str] = {}

    def set_aside(self, name: str, attempt: int, need: Need) -> str:
        wish: Json = {
            "command_id": f"distill-{name}",
            **self._lease,
            "attempt": attempt,
            "provider_id": self._provider,
            "tokens_high": need.tokens,
            "cost_usd_high": need.cost_usd,
        }
        try:
            entry = self._system.call("guards.reserve", wish)
        except KernelError as problem:
            if problem.code in _NOT_ENOUGH:
                return problem.message
            raise
        self._entries[name] = str(entry["entry_id"])
        return ""

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
        """What nobody counted stays charged with everything that was set aside."""
        used: Json = {
            "command_id": f"distill-end-{name}",
            **self._lease,
            "entry_id": self._entries[name],
            "outcome": "unknown" if tokens is None else "used",
        }
        if tokens is not None:
            used["tokens"] = tokens
            if cost_usd is not None:
                used["cost_usd"] = cost_usd
        self._system.call("guards.settle", used)


class LimitPurse:
    """So many tokens and no more, kept in a file, for work that no run of the kernel pays."""

    def __init__(self, place: Path, tokens: int) -> None:
        self._place = place
        self._tokens = tokens
        self._charged: dict[str, int] = (
            json.loads(place.read_text(encoding="utf-8")) if place.is_file() else {}
        )

    def _keep(self) -> None:
        beside = self._place.with_suffix(".new")
        beside.write_text(json.dumps(self._charged), encoding="utf-8")
        beside.replace(self._place)

    def set_aside(self, name: str, attempt: int, need: Need) -> str:
        if name in self._charged:
            return ""
        left = self._tokens - sum(self._charged.values())
        if need.tokens > left:
            return f"{need.tokens} tokens are wanted and {left} are left"
        self._charged[name] = need.tokens
        self._keep()
        return ""

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
        """What nobody counted stays charged with everything that was set aside."""
        if tokens is not None:
            self._charged[name] = tokens
            self._keep()
