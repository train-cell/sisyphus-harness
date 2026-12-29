"""Asks the kernel for the next step of every change that the gate has accepted (plan §10.1, §10.4).

Nothing is decided here. The kernel looks at the switches, the seal, the yes of the owner, the brake
and the sessions before each step, and says why one has to wait. So this can run as often as anybody
likes, and after a stop it goes on where it was.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe import Case, open_cases
from harness_evolve.observe.record import Json
from harness_evolve.propose.runs import is_taught, tidy

NEXT: Final = {
    "evaluating": "promotion.start_shadow",
    "approved": "promotion.start_shadow",
    "shadow": "promotion.start_canary",
    "canary": "promotion.promote",
}
WAITS: Final = "awaiting_approval"
# A change of the program itself.
MERGED_BY_HAND: Final = "ring_1"
# From the word of the gate into use there are no more steps than these.
MOST_STEPS: Final = 5
PAGE: Final = 100
REAL_WORK: Final = "user"
# Before the yes of the owner nobody tries anything, so the project is chosen after it.
NOT_YET: Final = "not-chosen-yet"


@dataclass(frozen=True, slots=True)
class Step:
    """Where a change stands now. `held` is the code of the kernel when it may not go on yet."""

    candidate_id: str
    artifact_id: str
    before: str
    status: str
    waits_for: str | None = None
    held: str | None = None
    why: str | None = None


class Way:
    def __init__(self, system: KernelClient, app_home: Path, clock: Clock) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock

    def go(self) -> list[Step]:
        """Every change goes as far as it may now, the oldest first."""
        steps = [self._forward(one) for one in reversed([*self._accepted()])]
        # What has come to its end gives back the money that its trial did not use.
        tidy(self._system, self._home, self._clock, self._candidates)
        return steps

    def _candidates(self) -> Iterator[Json]:
        """The newest first."""
        cursor = None
        while True:
            page = self._system.call("promotion.candidates", {"limit": PAGE, "cursor": cursor})
            yield from page["items"]
            cursor = page["next_cursor"]
            if cursor is None:
                return

    def _accepted(self) -> Iterator[Json]:
        for one in self._candidates():
            candidate = one["candidate"]
            if candidate["status"] not in (*NEXT, WAITS):
                continue
            if candidate["status"] == "evaluating" and not self._is_accepted(candidate):
                continue
            yield candidate

    def _is_accepted(self, candidate: Json) -> bool:
        try:
            return self._decision(candidate).get("decision") == "accept"
        except KernelError as problem:
            if problem.outcome != "answered":
                raise
            # A damaged word stops only its own change: the step of this one says what is wrong.
            return True

    def _decision(self, candidate: Json) -> Json:
        asked = {"candidate_id": candidate["candidate_id"]}
        return self._system.call("promotion.decision", asked) or {}

    def _forward(self, candidate: Json) -> Step:
        name = candidate["candidate_id"]
        story = self._system.call("promotion.rollout", {"candidate_id": name})
        before = story["status"]
        # The kernel looks whether the code of the program is still what this change starts from.
        # Otherwise one that waits would hold up every other change of the same package for ever.
        is_code = candidate["trust_ring"] == MERGED_BY_HAND
        for _ in range(MOST_STEPS):
            status = story["status"]
            if status not in NEXT and not (is_code and status == WAITS):
                break
            try:
                story = self._next(candidate, status)
            except (EvolveFailure, KernelError) as problem:
                if isinstance(problem, KernelError) and problem.outcome != "answered":
                    raise
                # One that may not go on does not hold up the others.
                return self._step(candidate, before, story, problem)
            if story["status"] == status:
                break
        return self._step(candidate, before, story, None)

    def _next(self, candidate: Json, status: str) -> Json:
        wish: Json = {"candidate_id": candidate["candidate_id"]}
        method = NEXT.get(status, "promotion.start_shadow")
        if is_taught(candidate):
            # What a person has taught and said yes to is not tried on them.
            method = "promotion.promote"
        elif method == "promotion.start_shadow":
            # Nobody tries a change of the program itself on a project: a person merges it.
            is_merged = candidate["trust_ring"] == MERGED_BY_HAND
            is_asked = is_merged or (
                status == "evaluating" and self._decision(candidate)["decides"] == "owner"
            )
            wish["pilot_project_id"] = NOT_YET if is_asked else self._pilot(candidate["cluster_id"])
        found: Json = self._system.call(method, wish)
        return found

    def _step(
        self,
        candidate: Json,
        before: str,
        story: Json,
        problem: EvolveFailure | KernelError | None,
    ) -> Step:
        return Step(
            candidate["candidate_id"],
            candidate["artifact_id"],
            before,
            story["status"],
            story["waits_for"],
            None if problem is None else problem.code,
            story["reason"] if problem is None else problem.message,
        )

    # ---------- the one project ----------

    @cached_property
    def _cases(self) -> dict[str, Case]:
        return {case.case_id: case for case in open_cases(self._system, self._clock).cases}

    def _pilot(self, case_id: str) -> str:
        """The project in which the weakness was seen most. When nobody has seen it for a month, the
        one in which the person has worked most."""
        case = self._cases.get(case_id)
        seen = [one.project_id for one in case.occasions if one.project_id] if case else []
        if not seen:
            wish: Json = {"origin_id": REAL_WORK, "limit": 500}
            seen = [run["project_id"] for run in self._system.call("run.list", wish)["runs"]]
        if not seen:
            raise EvolveFailure("ERR_NO_PILOT", "nobody works in any project yet")
        # The same numbers give the same project.
        counted = Counter(sorted(seen))
        return counted.most_common(1)[0][0]
