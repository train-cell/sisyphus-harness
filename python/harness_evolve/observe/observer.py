"""Reads the runs that have ended since the last look, and leaves codes and numbers about them in
the telemetry (plan §10.1 step 1, H10).

Only the work of a person counts, and the jobs that a person has planned. What came from a trial, a
test, a replay or the curator is left out with everything below it: the kernel gives every run the
origins of all runs that it came from. A run whose origin nobody wrote down is left out too, and
counted by itself.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any, Final

from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock, utc_text
from harness_evolve.observe.diagnose import CAPABILITY_GAP, cause_of, diagnose, gaps_of, has_failed
from harness_evolve.observe.record import Json, Run, run_of
from harness_evolve.observe.rises import Rise, Spent, cost_rise, step_rises
from harness_evolve.switches import OBSERVE, is_on

# The form of what stands in `metadata`. Events of another form are not read as ours.
FORM: Final = 1
REAL_WORK: Final = frozenset({"user", "cron_run"})
PAGE: Final = 50
# A look ends at some time, also when runs end faster than it reads.
MOST_PAGES: Final = 200
# A page leaves at most 1000 events, so a run leaves at most 20.
MOST_ERRORS: Final = 8
MOST_GAPS: Final = 4
MOST_SLOW_STEPS: Final = 4
# So many tools keep the time of their longest call.
MOST_TIMES: Final = 16
WINDOW: Final = timedelta(days=30)
MOST_EVENTS: Final = 2_000
NOT_SAID: Final = "unknown"


@dataclass(slots=True)
class Look:
    """What one look has found."""

    is_on: bool = True
    # The ledger had no room for diagnostics. The same runs are read again at the next look.
    is_shed: bool = False
    runs: int = 0
    done: int = 0
    failed: int = 0
    # A person has stopped them.
    stopped: int = 0
    causes: dict[str, int] = field(default_factory=dict)
    # Bugs of the harness itself.
    own_faults: int = 0
    # Runs that say nothing about the work of a person, by their origin.
    left_out: dict[str, int] = field(default_factory=dict)
    unknown_origin: int = 0
    # Parts of a task and no tasks: helpers, and runs from which another one took over.
    parts: int = 0


class Observer:
    def __init__(self, system: KernelClient, clock: Clock) -> None:
        self._system = system
        self._clock = clock

    def look(self) -> Look:
        """Reads until nothing is new. A stop in between loses nothing and counts nothing twice."""
        look = Look()
        if not is_on(self._system, OBSERVE):
            look.is_on = False
            return look
        before = Before(self._system, self._clock)
        for _ in range(MOST_PAGES):
            page = self._system.call("ledger.observe", {"limit": PAGE})
            runs = [run_of(told) for told in page["runs"]]
            if not runs:
                break
            events = [
                event for run in runs if is_real_work(run) for event in events_of(run, before)
            ]
            findings = {"after": page["after"], "through": page["through"], "events": events}
            try:
                kept = self._system.call("ledger.keep_findings", findings)
            except KernelError as problem:
                if problem.code != "ERR_STALE_BASE":
                    raise
                # Another observer was faster, and it has these runs.
                continue
            if not kept["is_kept"]:
                look.is_shed = True
                break
            for run in runs:
                _count(look, run)
        return look


def is_real_work(run: Run) -> bool:
    return bool(run.came_from) and REAL_WORK.issuperset(run.came_from)


def _count(look: Look, run: Run) -> None:
    look.runs += 1
    others = set(run.came_from) - REAL_WORK
    if not run.came_from or others == {NOT_SAID}:
        look.unknown_origin += 1
    elif others:
        _add_one(look.left_out, min(others - {NOT_SAID}))
    elif run.is_helper or run.went_on_as is not None:
        look.parts += 1
    elif run.state == "succeeded":
        look.done += 1
    elif has_failed(run):
        found = diagnose(run)
        look.failed += 1
        _add_one(look.causes, found.cause)
        look.own_faults += found.is_own_fault
    else:
        look.stopped += 1


def _add_one(counts: dict[str, int], name: str) -> None:
    counts[name] = counts.get(name, 0) + 1


def recent(system: KernelClient, kind: str, since_utc: str) -> tuple[list[Json], bool]:
    """The newest events of one kind, and whether older ones are missing."""
    limit = MOST_EVENTS
    while True:
        query: Json = {"kind": kind, "since_utc": since_utc, "limit": limit}
        try:
            found: list[Json] = system.call("ledger.query_telemetry", query)
        except KernelError as problem:
            # Others write here too, and their events can be too large for one answer together.
            if problem.code != "ERR_REPLY_TOO_LARGE" or limit == 1:
                raise
            limit //= 2
            continue
        return found, len(found) == limit


Kind = tuple[Any, ...]


class Before:
    """What earlier tasks of the same kind have cost, by the telemetry of the last 30 days."""

    def __init__(self, system: KernelClient, clock: Clock) -> None:
        since = utc_text(clock.now() - WINDOW)
        self._costs: dict[Kind, list[Spent]] = {}
        # A test of one project takes much longer than that of another one.
        self._steps: dict[Kind, list[Spent]] = {}
        # The command line has compared these runs itself.
        self._told: set[str] = set()
        for kind in ("task_done", "task_fail", "cost_spike"):
            for event in recent(system, kind, since)[0]:
                facts = event["metadata"]
                if not isinstance(facts, dict):
                    continue
                if kind == "cost_spike":
                    self._told.add(str(facts.get("run_id")))
                elif facts.get("form") == FORM:
                    like = (event["provider_id"], event["model_id"], str(facts.get("task_class")))
                    spent = Spent(
                        _number(facts.get("tokens")),
                        _number(facts.get("cost_usd")),
                        _times_in(facts.get("slowest")),
                    )
                    self._add(like, str(facts.get("project_type")), spent)

    def _add(self, like: Kind, project_type: str, spent: Spent) -> None:
        self._costs.setdefault(like, []).append(spent)
        self._steps.setdefault((*like, project_type), []).append(spent)

    def rises(self, run: Run) -> list[Rise]:
        """What this run used far more of. The run counts for the next ones."""
        like = (run.provider_id or NOT_SAID, run.model_id or NOT_SAID, str(run.task_class))
        project_type = str(run.project_type)
        now = Spent(run.tokens, run.cost_usd, slowest_in(run))
        rises = step_rises(self._steps.get((*like, project_type), []), now)[:MOST_SLOW_STEPS]
        if run.run_id not in self._told and (rise := cost_rise(self._costs.get(like, []), now)):
            rises.insert(0, rise)
        self._add(like, project_type, now)
        return rises


def _number(value: object) -> float | None:
    """None when somebody has written something else there."""
    is_number = isinstance(value, int | float) and not isinstance(value, bool)
    return value if is_number else None  # type: ignore[return-value]


def _times_in(told: object) -> dict[str, float]:
    steps = told if isinstance(told, list) else []
    return {
        str(step.get("tool")): ms
        for step in steps
        if isinstance(step, dict) and (ms := _number(step.get("ms"))) is not None
    }


def slowest_in(run: Run) -> dict[str, float]:
    """The longest call of each tool, for the tools that took longest."""
    longest: dict[str, float] = {}
    for step in run.steps:
        longest[step.tool] = max(longest.get(step.tool, 0), step.longest_ms)
    return dict(sorted(longest.items(), key=lambda one: (-one[1], one[0]))[:MOST_TIMES])


def events_of(run: Run, before: Before) -> list[Json]:
    """What stays of a run: how its task ended, once, and what was in the way."""
    if run.is_helper or (run.state == "cancelled" and not has_failed(run)):
        # The task tells what became of its helpers. And who stops a task may have any reason.
        return []
    events = []
    if run.went_on_as is None:
        events.append(_outcome(run))
    errors = sorted(
        (step for step in run.steps if step.code is not None),
        key=lambda step: (not step.is_last, -step.times, step.tool, step.code),
    )
    for step in errors[:MOST_ERRORS]:
        seen = {"tool": step.tool, "code": step.code, "times": step.times, "is_last": step.is_last}
        events.append(_event(run, "tool_error", cause_of(step, run), seen))
    for gap in list(gaps_of(run))[:MOST_GAPS]:
        events.append(_event(run, "capability_gap", CAPABILITY_GAP, {}, gap))
    if run.retries:
        # The name of a member is always ours: the ledger refuses one that sounds like a credential.
        reasons = [{"code": retry.code, "times": retry.times} for retry in run.retries]
        events.append(_event(run, "retry", None, {"reasons": reasons}))
    if run.compactions:
        events.append(_event(run, "compaction", None, {"times": run.compactions}))
    if run.went_on_as is None:
        for rise in before.rises(run):
            facts: Json = {"tool": rise.tool, "now": rise.now, "usual": rise.usual}
            events.append(_event(run, "cost_spike", rise.name, facts))
    return events


def _outcome(run: Run) -> Json:
    facts: Json = {
        "work_of": run.same_work_as,
        "policy": run.policy,
        "state_reason": run.state_reason,
        "tokens": run.tokens,
        "cost_usd": run.cost_usd,
        "turns": run.turns,
        "compactions": run.compactions,
        "slowest": [{"tool": tool, "ms": ms} for tool, ms in slowest_in(run).items()],
        # What was in the way, by cause. A task that succeeded was slowed by it.
        "troubles": sorted({cause for step in run.steps if (cause := cause_of(step, run))}),
        # Short forms of an output after which the model has read the whole one again and again.
        "asked_filters": [{"filter": one.code, "times": one.times} for one in run.asked_filters],
    }
    if run.used is not None:
        parts = [{"part_id": part.part_id, "tokens": part.tokens} for part in run.used.parts]
        offered = list(run.used.offered)
        # What a person has called wrong or missing stands in the event of the correction.
        facts["organs"] = {"used": parts, "offered": offered, "wrong": [], "missed": []}
    if not has_failed(run):
        return _event(run, "task_done", None, facts)
    found = diagnose(run)
    facts |= {"at": found.at, "code": found.code, "is_own_fault": found.is_own_fault}
    return _event(run, "task_fail", found.cause, facts)


def _event(
    run: Run, kind: str, failure_class: str | None, facts: Json, gap: str | None = None
) -> Json:
    about = {
        "form": FORM,
        "seq": run.seq,
        "run_id": run.run_id,
        "task_id": run.task_id,
        "request_of": run.request_of,
        "ended_utc": run.ended_utc,
        "task_class": run.task_class,
        "language": run.language,
        "project_type": run.project_type,
    }
    return {
        "origin_id": "cron_run" if "cron_run" in run.came_from else "user",
        "session_hash": hashlib.sha256(run.conversation_id.encode()).hexdigest(),
        "project_id": run.project_id,
        "model_id": run.model_id or NOT_SAID,
        "provider_id": run.provider_id or NOT_SAID,
        "kind": kind,
        "failure_class": failure_class,
        "gap_signature": gap,
        # Which version of a part a conversation has stands in the rollouts of the kernel (M4.4).
        "artifact_versions": {},
        "prompt_tokens": run.prompt_tokens,
        "cached_tokens": run.cached_tokens,
        "completion_tokens": run.completion_tokens,
        "wall_ms": run.wall_ms,
        "metadata": about | facts,
    }
