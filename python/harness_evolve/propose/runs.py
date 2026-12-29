"""The runs in the kernel that belong to one trial, and the end of them (plan §10.6).

`evolve-<key>-<n>` asks for the trial. Below it `….trial` has the money of the comparison, and
`….text` the money of a model that writes, or of a search. What was planned stands in their
contracts, so whoever comes later, or after a crash, reads it there.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Final

from harness_memory.distill.purse import KernelPurse, Need
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock, utc_text
from harness_evolve.economics.amounts import NOTHING, Amount
from harness_evolve.economics.used import SEARCH, Used, used_by, used_in
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json

SESSION: Final = "evolve-engine"
# What the engine works on is the program itself. The home of the owner is never a project.
PROJECT: Final = "harness"
ROOT: Final = str(Path(__file__).resolve().parents[3])
# A candidate that did not stay.
GONE: Final = frozenset({"rejected", "rolled_back", "undecided"})
# When no record says who has served a task.
NOBODY: Final = "unknown"
# The gate has not accepted a candidate, or nobody has moved it since.
ON_TRIAL: Final = frozenset({"staged", "evaluating"})
DECIDED: Final = "its candidate did not stay"
IN_USE: Final = "its change is in use"
TOO_LATE: Final = "its time is over"
# The person has corrected the lesson before they said yes or no to it.
REPLACED: Final = "the person has said something else since"
# A change that nobody could try is no worse for that, so it may be proposed again.
NOT_TRIED: Final = "nobody has tried it in its time"
# So begins the case of a lesson. It has one example, and that proves nothing.
OF_A_LESSON: Final = "lesson-"
# A person can read and judge lines in words, and nothing else (`harness_ledger`, `brake.rs`).
TAUGHT: Final = ("prompt_module", "ring_2a")
LAST_STATES: Final = frozenset({"succeeded", "failed", "cancelled", "budget_exhausted"})


def is_taught(candidate: Json) -> bool:
    """Lines that a person has taught wait only for the yes of that person. Everything else that the
    learning has made, such as a skill, goes through the gate like every other change."""
    of_a_lesson = str(candidate["cluster_id"]).startswith(OF_A_LESSON)
    # Of one that the kernel cannot read there are only the names.
    return of_a_lesson and (candidate.get("artifact_type"), candidate.get("trust_ring")) == TAUGHT


def candidate_of(asks: str) -> str:
    """One trial gives one candidate at most."""
    return f"cand-{hashlib.sha256(works_of(asks).encode()).hexdigest()[:32]}"


def works_of(asks: str) -> str:
    return f"{asks}.trial"


def writes_of(asks: str) -> str:
    return f"{asks}.text"


def asks_for(system: KernelClient, candidate_id: str) -> str | None:
    """The run that has asked for the trial of this candidate, as long as it is open."""
    wish: Json = {"session_id": SESSION, "open": True, "limit": 500}
    runs = system.call("run.list", wish)["runs"]
    names = [str(run["run_id"]) for run in runs if run["parent_run_id"] is None]
    return next((asks for asks in names if candidate_of(asks) == candidate_id), None)


def tidy(
    system: KernelClient, app_home: Path, clock: Clock, candidates: Callable[[], Iterable[Json]]
) -> list[str]:
    """Ends the trials whose change is in use or did not stay and those that nobody can finish in
    time, and gives back the money that they did not use. The owner can reject a candidate whenever
    they want, and then nobody of ours is there. `candidates` reads all of them, the newest first.
    Answers with the runs of the trials that still have no candidate.

    A change whose time is over does not stay open, because no other one could take its turn. Only a
    lesson does: it waits for a person, and a person has time."""
    ask: Json = {"session_id": SESSION, "open": True, "limit": 500}
    runs = system.call("run.list", ask)["runs"]
    waits = {candidate_of(run["run_id"]): run for run in runs if run["parent_run_id"] is None}
    if not waits:
        return []
    for one in candidates():
        candidate = one["candidate"]
        run = waits.pop(candidate["candidate_id"], None)
        if run is not None and candidate["status"] in (*GONE, "promoted"):
            why = DECIDED if candidate["status"] in GONE else IN_USE
            close(system, app_home, run["run_id"], why)
        elif run is not None and is_late(system, clock, run["run_id"]):
            _too_late(system, app_home, candidate, run["run_id"])
        if not waits:
            return []
    still_open = []
    for run in waits.values():
        if is_late(system, clock, run["run_id"]):
            close(system, app_home, run["run_id"], TOO_LATE)
        else:
            still_open.append(str(run["run_id"]))
    return still_open


def is_late(system: KernelClient, clock: Clock, asks: str) -> bool:
    run = run_of(system, asks)
    return run is not None and bool(run["contract"]["deadline_utc"] < utc_text(clock.now()))


def _too_late(system: KernelClient, app_home: Path, candidate: Json, asks: str) -> None:
    name = candidate["candidate_id"]
    try:
        decision = system.call("promotion.decision", {"candidate_id": name})
    except KernelError as problem:
        if problem.code != "ERR_LEDGER_CORRUPT":
            raise
        # Once its way has begun, a person ends it. Until then a damaged word closes no part.
        if candidate["status"] not in ON_TRIAL:
            return
        decision = {"decision": "damaged"}
    if decision is not None and decision["decision"] == "accept":
        return
    if not is_taught(candidate):
        make_room(system, name, NOT_TRIED if decision is None else TOO_LATE)
    close(system, app_home, asks, TOO_LATE)


def make_room(system: KernelClient, candidate_id: str, why: str) -> None:
    """The trial is over and nothing is known against the change, so the same one may come again."""
    wish: Json = {"candidate_id": candidate_id, "reason": why, "is_untried": True}
    system.call("promotion.reject", {"command_id": f"{candidate_id}.over", **wish})


def close(system: KernelClient, app_home: Path, asks: str, why: str) -> None:
    """Ends the runs of a trial, and gives back what its comparison did not use."""
    works = run_of(system, works_of(asks))
    if works is not None and works["state"] not in LAST_STATES:
        settle(system, app_home, asks, works)
    settle_search(system, app_home, asks)
    for run_id in (writes_of(asks), works_of(asks), asks):
        wish: Json = {"command_id": f"{run_id}.end", "run_id": run_id, "reason": why}
        try:
            system.call("run.cancel", wish)
        except KernelError as problem:
            # It has ended already, or it was never made.
            if problem.code not in ("ERR_INVALID_TRANSITION", "ERR_NOT_FOUND"):
                raise


def settle(system: KernelClient, app_home: Path, asks: str, works: Json) -> None:
    """Charges what the comparison has used up to now, and gives the rest back. It happens once."""
    used = used_by(app_home, candidate_of(asks))
    charge(purse_of(system, works), _comparison(works), need_of(works), used)


def charge(purse: KernelPurse, name: str, need: Need, used: Used) -> None:
    """Charges what was used under a name for which `need` was set aside, and gives the rest back.
    It happens once: the kernel refuses a second charge, also with other numbers.

    It refuses the first one too when the reservation is older than thirty days. At its start, and
    once a day when nobody asks anything, it forgets the commands of that age (`harness-ledger`,
    `retention.rs`), and no method tells the number of an entry that is there. So nothing is booked
    a second time, and nothing can be given back: the whole of it stays booked in the ledger for
    good, on the day on which it was set aside. No limit of a day counts that day any more, and the
    one of a month only until the end of that month, which is less than one more day. The account of
    what the changes cost does count it (`harness-ledger`, `accounts/costs.rs`), and so does the
    pause of new trials, until the owner says that they go on."""
    try:
        if not purse.set_aside(name, need):
            purse.settle(name, used.tokens, used.cost_usd)
    except KernelError as problem:
        if problem.code != "ERR_COMMAND_CONFLICT":
            raise


def search_folder(app_home: Path, asks: str) -> Path:
    """Where the runs of the search lie from which the change of this trial comes."""
    return app_home / "evals" / "trials" / f"{SEARCH}{asks}"


def settle_search(system: KernelClient, app_home: Path, asks: str) -> Amount:
    """Charges what a search has used up to now, also of one that nobody goes on with."""
    folder, name = search_folder(app_home, asks), writes_of(asks)
    run = run_of(system, name) if folder.is_dir() else None
    if run is None:
        return NOTHING
    used, contract = used_in(folder), run["contract"]
    if run["state"] not in LAST_STATES:
        purse = purse_for(system, name, provider_in(contract), None)
        charge(purse, name, need_of(run), used)
    return Amount.of(used.cost_usd, used.tokens, 0.0)


def set_aside(purse: KernelPurse, works: Json) -> str:
    """The whole comparison, as the contract of its run has it. Says why there is not enough, or
    nothing when it was set aside, also by an earlier call that the kernel has forgotten (`charge`):
    it is there already, and whoever asks here needs no more of it."""
    try:
        return purse.set_aside(_comparison(works), need_of(works))
    except KernelError as problem:
        if problem.code != "ERR_COMMAND_CONFLICT":
            raise
        return ""


def need_of(run: Json) -> Need:
    """All that a run may use, as its contract has it."""
    caps = run["contract"]["caps"]
    return Need(caps["max_tokens"], caps.get("max_cost_usd"))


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


def make_session(system: KernelClient, session_id: str) -> None:
    """A job without a person has a conversation of its own, in which nobody speaks."""
    wish: Json = {
        "command_id": f"{session_id}.create",
        "session_id": session_id,
        "surface": "cron",
        "mode": "ask",
        "model_profile": "none",
        "project_id": PROJECT,
    }
    try:
        system.call("ledger.session_get", {"session_id": session_id})
    except KernelError as problem:
        if problem.code != "ERR_NOT_FOUND":
            raise
        system.call("ledger.session_create", wish)


def submit(
    system: KernelClient,
    session_id: str,
    run_id: str,
    goal: str,
    most: Amount,
    providers: list[str],
    ends: str,
    *,
    above: str | None = None,
    origin: str | None = None,
) -> None:
    """A run that has money and works with no file. `above` is the run that it belongs to. What
    spends for a change of the harness says so with its origin: nobody learns from it, and the
    month counts it."""
    if most.tokens is None:
        raise EvolveFailure("ERR_AMOUNT", "nobody knows how many tokens this run may use")
    caps: Json = {"max_tokens": most.tokens.number}
    if most.dollars is not None:
        caps["max_cost_usd"] = most.dollars.number
    said = {"parent_run_id": above, "origin_id": origin}
    of_above = {name: value for name, value in said.items() if value is not None}
    contract: Json = {
        "run_id": run_id,
        "session_id": session_id,
        "project": {
            "project_id": PROJECT,
            "root": ROOT,
            "root_sha256": hashlib.sha256(ROOT.encode()).hexdigest(),
            "display_name": "harness",
        },
        "base_revision": None,
        "contract_revision": 1,
        "goal": goal,
        "acceptance_checks": [
            {
                "check_id": "gate",
                "kind": "person",
                "description": "the promotion gate decides",
                "target": "promotion.evaluate",
                "required": True,
            }
        ],
        "mode": "ask",
        "editable_scope": [],
        "tool_classes": [],
        "privacy": {"local_only": False, "allowed_providers": list(dict.fromkeys(providers))},
        "caps": caps,
        "deadline_utc": ends,
    }
    system.call("run.submit", {"command_id": f"{run_id}.submit", "contract": contract, **of_above})


def run_of(system: KernelClient, run_id: str) -> Json | None:
    try:
        found: Json = system.call("run.get", {"run_id": run_id})
        return found
    except KernelError as problem:
        if problem.code == "ERR_NOT_FOUND":
            return None
        raise
