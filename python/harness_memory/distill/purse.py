"""Money and tokens for the runs are set aside before a round begins, and settled after it."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol

from harness_protocol.client import KernelError

from harness_memory.distill.place import keep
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
    def set_aside(self, name: str, need: Need) -> str:
        """Why there is not enough, or "" when it was set aside. The same thing has the same name,
        also after a crash, and is set aside only once."""
        ...

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
        """What it used. The process has asked `set_aside` with this name before. None is unknown,
        and then everything that was set aside stays charged."""
        ...


class KernelPurse:
    """The budget of a run in the kernel (`guards.reserve`, `guards.settle`)."""

    def __init__(
        self,
        system: Caller,
        *,
        run_id: str,
        lease_epoch: int,
        provider_id: str,
        model_id: str | None = None,
    ) -> None:
        """`model_id` when one model is asked. The kernel then knows who has worked in the run."""
        self._system = system
        self._lease: Json = {"run_id": run_id, "lease_epoch": lease_epoch}
        self._model: Json = {} if model_id is None else {"model_id": model_id}
        self._provider = provider_id
        self._entries: dict[str, str] = {}

    def _names(self, name: str) -> tuple[str, int]:
        """The command of a name, and its number in the run. The kernel takes each number of a run
        once, and the run counts its own calls from one, so ours are far from there. A run that
        goes on under another lease asks anew: the kernel answers a command only to its lease."""
        named = f"{name}-{self._lease['lease_epoch']}"
        number = int.from_bytes(hashlib.sha256(named.encode()).digest()[:6], "big")
        return named, (1 << 48) + number

    def set_aside(self, name: str, need: Need) -> str:
        command, number = self._names(name)
        wish: Json = {
            "command_id": f"distill-{command}",
            **self._lease,
            "attempt": number,
            "provider_id": self._provider,
            **self._model,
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
        used: Json = {
            "command_id": f"distill-end-{self._names(name)[0]}",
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

    def _charged(self) -> dict[str, int]:
        """What is in the file now, and not what was there when this process began."""
        if not self._place.is_file():
            return {}
        found: dict[str, int] = json.loads(self._place.read_text(encoding="utf-8"))
        return found

    def set_aside(self, name: str, need: Need) -> str:
        charged = self._charged()
        if name in charged:
            return ""
        left = self._tokens - sum(charged.values())
        if need.tokens > left:
            return f"{need.tokens} tokens are wanted and {left} are left"
        keep(self._place, charged | {name: need.tokens})
        return ""

    def settle(self, name: str, tokens: int | None, cost_usd: float | None) -> None:
        if tokens is not None:
            keep(self._place, self._charged() | {name: tokens})
