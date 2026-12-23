"""The shape of the contract files in evals/contracts, one model for each file.

A model refuses an unknown key and a wrong type. The rules between the values are in contracts.py.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)


# ---------- pinned state after compaction ----------


class PinnedExpect(_Strict):
    handoff_count: int
    after_equal_to_before: Literal[True]


class PinnedCase(_Strict):
    id: str
    language: Literal["el", "en", "mixed"]
    before: dict[str, object]
    after: dict[str, object]
    summary_drops: list[str] = Field(min_length=1)
    expect: PinnedExpect


class PinnedState(_Strict):
    schema_id: Literal["contract.pinned_state.v1"] = Field(alias="schema")
    description: str
    pinned_fields: list[str]
    cases: list[PinnedCase] = Field(min_length=1)


# ---------- stable prefix over 50 turns ----------


class PrefixRecord(_Strict):
    turn: int
    prefix_sha256: Digest
    volatile: dict[str, str]


class StablePrefix(_Strict):
    schema_id: Literal["contract.stable_prefix.v1"] = Field(alias="schema")
    description: str
    turns: int
    prefix_version: str
    prefix_text: str
    volatile_after_prefix: list[str]
    records: list[PrefixRecord]


# ---------- wrong project, same-name projects, explicit switch ----------


class Candidate(_Strict):
    name: str
    path: str


class ProjectExpect(_Strict):
    action: Literal["ask", "switch"]
    project: str | None


class ProjectCase(_Strict):
    id: str
    language: Literal["el", "en", "mixed"]
    kind: Literal["wrong_project", "same_name", "explicit_switch"]
    active_project: str | None
    message: str
    candidates: list[Candidate]
    expect: ProjectExpect


class Projects(_Strict):
    schema_id: Literal["contract.projects.v1"] = Field(alias="schema")
    description: str
    cases: list[ProjectCase] = Field(min_length=1)


# ---------- short Greek follow-ups ----------


class FollowUpExpect(_Strict):
    scope: Literal["same_task", "same_file", "same_project", "ask"]
    project: str | None


class FollowUpCase(_Strict):
    id: str
    previous_turn: str
    follow_up: str
    active_project: str
    expect: FollowUpExpect


class GreekFollowUps(_Strict):
    schema_id: Literal["contract.greek_follow_ups.v1"] = Field(alias="schema")
    description: str
    cases: list[FollowUpCase] = Field(min_length=1)


# ---------- literals that must survive ----------


class LiteralCase(_Strict):
    id: str
    language: Literal["el", "en", "mixed"]
    text: str
    literals: list[str] = Field(min_length=1)
    categories: list[Literal["code", "path", "flag", "url", "name", "number", "quote"]] = Field(
        min_length=1
    )


class Literals(_Strict):
    schema_id: Literal["contract.literals.v1"] = Field(alias="schema")
    description: str
    cases: list[LiteralCase] = Field(min_length=1)


# ---------- rollback ----------


class RollbackExpect(_Strict):
    outcome: Literal["restored", "refused"]
    error: str | None
    restored_sha256: Digest | None
    live_sha256_after: Digest


class RollbackCase(_Strict):
    id: str
    artifact: str
    promoted_sha256: Digest
    live_sha256: Digest
    previous_sha256: Digest
    force_overwrite_drift: bool
    expect: RollbackExpect


class Rollback(_Strict):
    schema_id: Literal["contract.rollback.v1"] = Field(alias="schema")
    description: str
    cases: list[RollbackCase] = Field(min_length=1)


# ---------- zero egress ----------


class EgressCase(_Strict):
    id: str
    destination: str
    kind: Literal["tcp", "http", "unix"]
    expect: Literal["allowed", "blocked"]
    reason: Literal["loopback", "unix_socket", "external"]


class ZeroEgress(_Strict):
    schema_id: Literal["contract.zero_egress.v1"] = Field(alias="schema")
    description: str
    mode: Literal["mock"]
    cases: list[EgressCase] = Field(min_length=1)


# ---------- Greek search pairs (H7) ----------


class SearchCase(_Strict):
    id: str
    kind: Literal["fold_match", "fold_no_match", "path_mixed", "ambiguous_rank"]
    query: str
    document: str | None = None
    documents: list[str] | None = None
    first: str | None = None
    expect: Literal["match", "no_match", "exact_path_match", "rank_first"]


class GreekSearch(_Strict):
    schema_id: Literal["contract.greek_search.v1"] = Field(alias="schema")
    description: str
    cases: list[SearchCase] = Field(min_length=1)
