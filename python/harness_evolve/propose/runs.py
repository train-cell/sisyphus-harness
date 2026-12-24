"""The runs in the kernel that belong to one trial, and the end of them (plan §10.6).

`evolve-<key>-<n>` asks for the trial. Below it `….trial` has the money of the comparison, and
`….text` the money of a model that writes. What was planned stands in their contracts, so whoever
comes later, or after a crash, reads it there.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Iterable
from typing import Final

from harness_memory.distill.purse import KernelPurse, Need
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock, utc_text
from harness_evolve.observe.record import Json

SESSION: Final = "evolve-engine"
# A candidate that did not stay.
GONE: Final = frozenset({"rejected", "rolled_back", "undecided"})
# When no record says who has served a task.
NOBODY: Final = "unknown"
DECIDED: Final = "its candidate did not stay"
TOO_LATE: Final = "its time is over"
LAST_STATES: Final = frozenset({"succeeded", "failed", "cancelled", "budget_exhausted"})


def candidate_of(asks: str) -> str:
    """One trial gives one candidate at most."""
    return f"cand-{hashlib.sha256(works_of(asks).encode()).hexdigest()[:32]}"


def works_of(asks: str) -> str:
    return f"{asks}.trial"


def writes_of(asks: str) -> str:
    return f"{asks}.text"


def tidy(system: KernelClient, clock: Clock, candidates: Callable[[], Iterable[Json]]) -> list[str]:
    """Ends the trials whose candidate did not stay and those that nobody can finish in time, and
    gives their money back. The owner can reject a candidate whenever they want, and then nobody of
    ours is there. `candidates` reads all of them, the newest first. Answers with the runs of the
    trials that still have no candidate."""
    ask: Json = {"session_id": SESSION, "open": True, "limit": 500}
    runs = system.call("run.list", ask)["runs"]
    waits = {candidate_of(run["run_id"]): run for run in runs if run["parent_run_id"] is None}
    if not waits:
        return []
    for one in candidates():
        candidate = one["candidate"]
        run = waits.pop(candidate["candidate_id"], None)
        if run is not None and candidate["status"] in GONE:
            close(system, run["run_id"], DECIDED)
        if not waits:
            return []
    still_open = []
    for run in waits.values():
        left = run_of(system, run["run_id"])
        if left is not None and left["contract"]["deadline_utc"] < utc_text(clock.now()):
            close(system, run["run_id"], TOO_LATE)
        else:
            still_open.append(str(run["run_id"]))
    return still_open


def close(system: KernelClient, asks: str, why: str) -> None:
    """Ends the runs of a trial, and gives back what its comparison did not use."""
    works = run_of(system, works_of(asks))
    if works is not None and works["state"] not in LAST_STATES:
        _give_back(system, works)
    for run_id in (writes_of(asks), works_of(asks), asks):
        wish: Json = {"command_id": f"{run_id}.end", "run_id": run_id, "reason": why}
        try:
            system.call("run.cancel", wish)
        except KernelError as problem:
            # It has ended already, or it was never made.
            if problem.code not in ("ERR_INVALID_TRANSITION", "ERR_NOT_FOUND"):
                raise


def _give_back(system: KernelClient, works: Json) -> None:
    """Nothing was compared, so nothing is charged. When somebody has compared, it is settled
    already, and that stays."""
    purse = purse_of(system, works)
    if set_aside(purse, works):
        return
    try:
        purse.settle(_comparison(works), 0, 0.0)
    except KernelError as problem:
        if problem.code != "ERR_COMMAND_CONFLICT":
            raise


def set_aside(purse: KernelPurse, works: Json) -> str:
    """The whole comparison, as the contract of its run has it. Says why there is not enough, or
    nothing when it was set aside."""
    caps = works["contract"]["caps"]
    return purse.set_aside(_comparison(works), Need(caps["max_tokens"], caps.get("max_cost_usd")))


def _comparison(works: Json) -> str:
    return f"{works['contract']['run_id']}.comparison"


def purse_of(system: KernelClient, works: Json) -> KernelPurse:
    contract = works["contract"]
    return purse_for(system, contract["run_id"], provider_in(contract), None)


def purse_for(
    system: KernelClient, run_id: str, provider_id: str, model_id: str | None
) -> KernelPurse:
    return KernelPurse(
        system, run_id=run_id, lease_epoch=0, provider_id=provider_id, model_id=model_id
    )


def provider_in(contract: Json) -> str:
    """Who is asked in the comparison. A model that writes stands behind it."""
    providers: list[str] = contract["privacy"]["allowed_providers"]
    return providers[0] if providers else NOBODY


def run_of(system: KernelClient, run_id: str) -> Json | None:
    try:
        found: Json = system.call("run.get", {"run_id": run_id})
        return found
    except KernelError as problem:
        if problem.code == "ERR_NOT_FOUND":
            return None
        raise
