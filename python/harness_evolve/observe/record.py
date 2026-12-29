"""A run that has ended, as the kernel tells it to the observer (`ledger.observe`)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from harness_protocol.rules import SAFE_MAX

Json = dict[str, Any]


@dataclass(frozen=True, slots=True)
class Counted:
    code: str
    times: int


@dataclass(frozen=True, slots=True)
class Check:
    kind: str
    is_required: bool
    outcome: str
    times: int


@dataclass(frozen=True, slots=True)
class Step:
    """The calls of one tool that ended in the same way."""

    tool: str
    # None: they worked.
    code: str | None
    times: int
    # The last call of the tool ended like this, so nothing repaired it.
    is_last: bool
    total_ms: int
    longest_ms: int


@dataclass(frozen=True, slots=True)
class UsedPart:
    """A part of the harness that the task worked with."""

    part_id: str
    # What it added to the prompt. None: nobody counted it.
    tokens: int | None


@dataclass(frozen=True, slots=True)
class Used:
    parts: tuple[UsedPart, ...]
    # Parts that the task could have worked with, and did not.
    offered: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Run:
    seq: int
    run_id: str
    # The first run of the task. When a run took over from a failed one, the task is the same.
    task_id: str
    went_on_as: str | None
    is_helper: bool
    conversation_id: str
    project_id: str | None
    mode: str
    came_from: tuple[str, ...]
    state: str
    state_reason: str | None
    ended_utc: str
    wall_ms: int | None
    provider_id: str | None
    model_id: str | None
    task_class: str | None
    language: str | None
    project_type: str | None
    policy: str | None
    prompt_tokens: int | None
    cached_tokens: int | None
    completion_tokens: int | None
    cost_usd: float | None
    turns: int
    compactions: int
    repairs: int
    checks: tuple[Check, ...]
    retries: tuple[Counted, ...]
    refused_answers: tuple[Counted, ...]
    # How often a whole output was read after its short form, by the name of the form.
    asked_filters: tuple[Counted, ...]
    steps: tuple[Step, ...]
    # None: nobody has said it. That is not the same as nothing.
    used: Used | None
    same_request_as: str | None
    same_work_as: str | None

    @property
    def request_of(self) -> str:
        """The first run that was asked for the same thing."""
        return self.same_request_as or self.run_id

    @property
    def tokens(self) -> int | None:
        """None when a part is unknown, and when not every program reads the sum exactly."""
        if self.prompt_tokens is None or self.completion_tokens is None:
            return None
        both = self.prompt_tokens + self.completion_tokens
        return both if both <= SAFE_MAX else None


def run_of(told: Json) -> Run:
    """The kernel client has checked every member and its type."""
    members: Json = told | {
        "came_from": tuple(told["came_from"]),
        "checks": tuple(Check(**check) for check in told["checks"]),
        "retries": tuple(Counted(**retry) for retry in told["retries"]),
        "refused_answers": tuple(Counted(**answer) for answer in told["refused_answers"]),
        "asked_filters": tuple(Counted(**asked) for asked in told["asked_filters"]),
        "steps": tuple(Step(**step) for step in told["steps"]),
        "used": None if told["used"] is None else _used(told["used"]),
    }
    return Run(**members)


def _used(told: Json) -> Used:
    parts = tuple(UsedPart(**part) for part in told["parts"])
    return Used(parts, tuple(told["offered"]))
