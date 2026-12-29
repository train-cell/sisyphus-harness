"""A person's work in a real kernel: conversations, and runs that end as a test wants them to end.
The events have the form in which the runtime writes them (`packages/runtime/src/loop`)."""

from __future__ import annotations

import hashlib
import itertools
import json
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from harness_evolve.clock import SimClock, utc_text
from harness_evolve.observe import Look, Observer, Overview, open_cases
from harness_evolve.switches import CORRECTIONS, OBSERVE, PROPOSE
from harness_protocol.client import KernelClient, Token
from tests.harness_memory.memory_support import Lab, a_lab
from tests.harness_protocol.client_support import CASE_FILE

Json = dict[str, Any]
TEMPLATE: Json = json.loads(CASE_FILE.read_text())["contract_template"]
PROJECT = TEMPLATE["project"]["project_id"]
LONG_AGO = "2000-01-01T00:00:00.000Z"
# When the played runs ended: two days ago, whatever day it is. A case counts for 30 days, so with a
# date in the code the tests would turn red one morning.
ENDED = datetime.now(UTC) - timedelta(days=2)
ENDED_UTC = utc_text(ENDED)
_numbers = itertools.count(1)


@dataclass(frozen=True)
class Call:
    """A call of a tool. `code` says why it failed."""

    tool: str
    code: str | None = None
    tool_class: str = "read"
    what: str = "same"


@dataclass(frozen=True)
class Task:
    """What happens in one run, and how it ends."""

    calls: Sequence[Call] = ()
    state: str = "succeeded"
    reason: str | None = None
    # Events of the kind `status`.
    status: Sequence[Json] = ()
    model: str = "small"
    language: str = "el"
    project_type: str = "python"
    tokens: int | None = 1_000
    provider: str = "local"
    # The outcome of the one check, when the state does not say it.
    check: str | None = None
    # Tokens of the answers.
    answered: int = 0
    # What the worker says that it used. None: it says nothing.
    used: Json | None = None
    # The files that it changed for certain.
    changed: Sequence[str] = ()
    # When it ended. A case counts for 30 days from here, so a test that moves its clock says it.
    ended_utc: str = ENDED_UTC


MISSED = Task([Call("read", "ERR_FILE_MISSING")], "failed", "repeated_failure")


# stands in: a model and the worker that would carry out what it says. The real kernel hears it all.
class Work:
    def __init__(self, lab: Lab) -> None:
        self.lab = lab
        self.clock = SimClock(datetime.now(UTC))
        self._tokens: dict[str, str] = {}
        self._bases: dict[str, str | None] = {}

    def talk(self, project: str = PROJECT) -> str:
        return self.lab.session(project=project, says="")

    def begin(
        self,
        goal: str,
        *,
        talk: str | None = None,
        origin: str | None = None,
        above: str | None = None,
        project: str = PROJECT,
        contract: Json | None = None,
    ) -> str:
        """`contract`: what is different from the usual contract of these runs."""
        run_id = f"run-{next(_numbers)}"
        whole = TEMPLATE | {
            "run_id": run_id,
            "session_id": talk or self.talk(project),
            "goal": goal,
            "mode": "ask",
            "project": TEMPLATE["project"] | {"project_id": project},
        }
        whole |= contract or {}
        self._bases[run_id] = whole["base_revision"]
        more = {"origin_id": origin, "parent_run_id": above}
        params: Json = {"contract": whole} | {k: v for k, v in more.items() if v is not None}
        self._tokens[run_id] = self.lab.system.call("run.submit", params)["run_token"]
        return run_id

    def worker(self, run_id: str) -> KernelClient:
        """The connection of the program that carries this run out."""
        socket = self.lab.home / "run" / "kernel.sock"
        return KernelClient.connect_with(socket, Token(self._tokens[run_id]))

    def does(self, run_id: str, task: Task) -> str:
        """The run works through its task and ends."""
        decision: Json = {
            "run_id": run_id,
            "step": 0,
            "task_class": "bug_fix",
            "language": task.language,
            "project_type": task.project_type,
            "policy": "3b" * 32,
            "preference": "balanced",
            "eligible": [_option(task)],
            "refused": [],
            "selected": task.model,
            "reason": "το φθηνότερο που αρκεί",
        }
        self.lab.system.call("route.record", decision)
        with self.worker(run_id) as worker:

            def event(kind: str, payload: Json, next_state: str | None = None) -> None:
                params: Json = {"run_id": run_id, "event_type": kind, "payload": payload}
                if next_state is not None:
                    params["next_state"] = next_state
                worker.call("run.append_event", params)

            event("status", {"phase": "begin"}, "queued")
            event("status", {"phase": "begin"}, "running")
            for turn, call in enumerate(task.calls, 1):
                place: Json = {"turn": turn, "call": 0, "call_id": "c", "tool": call.tool}
                event("status", {"phase": "request", "turn": turn})
                # The runtime begins no call of a tool that is not there.
                if call.code != "ERR_TOOL_UNKNOWN":
                    begins = {"tool_class": call.tool_class, "summary": call.what}
                    event("tool_start", place | begins)
                end: Json = {"ok": call.code is None, "call_key": call.what.encode().hex()}
                if call.code is not None:
                    # Only a call that has run has the second one.
                    end |= {"code": call.code, "failure_key": hashed(call.code)}
                event("tool_result", place | end)
            for payload in task.status:
                event("status", payload)
            for target in task.changed:
                self._changes(worker, run_id, target)
            if task.state == "cancelled":
                self.lab.owner.call("run.cancel", {"run_id": run_id, "reason": "user_cancelled"})
            else:
                event("status", {"phase": "checks"}, "verifying")
                receipt = receipt_of(run_id, task) | {"base_revision": self._bases[run_id]}
                last: Json = {"run_id": run_id, "receipt": receipt}
                worker.call("run.finish", last | ({} if task.used is None else {"used": task.used}))
        return run_id

    def _changes(self, worker: KernelClient, run_id: str, target: str) -> None:
        """One change of a file, from the plan to its certain end."""
        plan: Json = {"run_id": run_id, "event_type": "status", "payload": {"tool": "write"}}
        plan["effects"] = [{"kind": "file_write", "target": target}]
        [effect_id] = worker.call("run.append_event", plan)["effect_ids"]
        about: Json = {"run_id": run_id, "effect_id": effect_id}
        worker.call("run.dispatch_effect", about)
        worker.call("run.settle_effect", {**about, "outcome": "confirmed"})

    def run(self, goal: str, task: Task, **more: Any) -> str:
        return self.does(self.begin(goal, **more), task)

    def switch(self, flag_id: str, is_on: bool = True) -> None:
        value = {"kind": "switch", "value": is_on}
        off = {"kind": "switch", "value": False}
        known = self.lab.owner.call("flags.list", {})["items"]
        before = next((row["updated_at"] for row in known if row["flag_id"] == flag_id), None)
        params: Json = {"flag_id": flag_id, "model_id": "*", "value": value}
        params |= {"default_value": off, "proven_benefit": False}
        params |= {} if before is None else {"expected": before}
        self.lab.owner.call("flags.set", params)

    def look(self) -> Look:
        return Observer(self.lab.system, self.clock).look()

    def cases(self) -> Overview:
        return open_cases(self.lab.system, self.clock)

    def told(self, kind: str | None = None) -> list[Json]:
        """What the telemetry has, the oldest first."""
        query: Json = {"kind": kind, "since_utc": LONG_AGO, "limit": 2_000}
        found: list[Json] = self.lab.system.call("ledger.query_telemetry", query)
        return sorted(found, key=lambda event: (event["metadata"]["seq"], event["kind"]))


def hashed(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def used(parts: dict[str, int | None], *offered: str) -> Json:
    """What a run says at its end that it used, and what it had at hand (D48)."""
    return {
        "model_id": "small",
        "flags": [{"flag_id": "skills.fitting", "times": 1}] if parts else [],
        "parts": [{"part_id": part, "tokens": tokens} for part, tokens in parts.items()],
        "offered": list(offered),
    }


def _option(task: Task) -> Json:
    return {
        "route_id": task.model,
        "provider_id": task.provider,
        "model_id": task.model,
        "model_revision": "1",
        "local": True,
    }


def receipt_of(run_id: str, task: Task) -> Json:
    outcome = task.check or ("passed" if task.state == "succeeded" else "skipped")
    receipt: Json = {
        "run_id": run_id,
        "terminal_state": task.state,
        "checks": [{"check_id": "chk-1", "outcome": outcome, "detail": "seen"}],
        "evidence": [],
        "base_revision": TEMPLATE["base_revision"],
        "approvals": [],
        "outstanding_effects": [],
        "started_utc": utc_text(datetime.fromisoformat(task.ended_utc) - timedelta(seconds=1)),
        "finished_utc": task.ended_utc,
        "usage": {
            "input_uncached_tokens": task.tokens,
            "input_cached_tokens": None if task.tokens is None else 0,
            "output_tokens": None if task.tokens is None else task.answered,
            "cost_usd": None,
        },
        "corrections": [],
        "rollback_available": False,
    }
    if task.reason is not None:
        receipt["state_reason"] = task.reason
    return receipt


def a_work() -> Iterator[Work]:
    for lab in a_lab():
        yield Work(lab)


@pytest.fixture
def work() -> Iterator[Work]:
    """A home in which the owner has switched on that the harness looks at itself."""
    for made in a_work():
        made.switch(OBSERVE)
        yield made


__all__ = [
    "CORRECTIONS",
    "LONG_AGO",
    "MISSED",
    "OBSERVE",
    "PROJECT",
    "PROPOSE",
    "TEMPLATE",
    "Call",
    "Json",
    "Task",
    "Work",
    "a_work",
    "hashed",
    "receipt_of",
    "used",
    "work",
]
