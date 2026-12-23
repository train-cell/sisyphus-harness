"""Typed loaders for the harness contract cases in evals/contracts.

Each file is JSON with a "schema" key and no unknown keys. Each loader also checks the
internal rules of its file (for example one handoff per compaction, drift refused, loopback
only). Errors are ContractError with a code that starts with ERR_CONTRACT_.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from harness_eval.graders.text import fold

PINNED_FIELDS = (
    "project_id",
    "repo_root",
    "git_branch",
    "git_head_sha",
    "active_contract",
    "open_acs",
    "modified_files",
    "key_decisions",
    "language_preference",
    "active_constraints",
)
LITERAL_CATEGORIES = ("code", "path", "flag", "url", "name", "number", "quote")
SHORT_FOLLOW_UP_WORDS = 4
MIN_FOLLOW_UPS = 12
MIN_LITERAL_CASES = 30
TURNS = 50
ERR_DRIFT = "ERR_HUMAN_DRIFT_DETECTED"


class ContractError(ValueError):
    """A contract file is malformed or breaks one of its own rules.

    The message starts with ERR_CONTRACT_.
    """


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)


# ---------- pinned state after compaction ----------


class PinnedExpect(_Strict):
    handoff_count: int
    after_equal_to_before: bool


class PinnedCase(_Strict):
    id: str
    language: Literal["el", "en", "mixed"]
    before: dict[str, object]
    after: dict[str, object]
    summary_drops: list[str]
    expect: PinnedExpect


class PinnedState(_Strict):
    schema_id: Literal["contract.pinned_state.v1"] = Field(alias="schema")
    description: str
    pinned_fields: list[str]
    cases: list[PinnedCase] = Field(min_length=1)


# ---------- stable prefix over 50 turns ----------


class PrefixRecord(_Strict):
    turn: int
    prefix_sha256: str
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
    restored_sha256: str | None
    live_sha256_after: str


class RollbackCase(_Strict):
    id: str
    artifact: str
    promoted_sha256: str
    live_sha256: str
    previous_sha256: str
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


def _read[ModelT: BaseModel](path: Path, model: type[ModelT]) -> ModelT:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ContractError(f"ERR_CONTRACT_READ: {path.name}: {error}") from error
    try:
        return model.model_validate(data)
    except ValidationError as error:
        first = error.errors()[0]
        where = ".".join(str(part) for part in first["loc"])
        raise ContractError(f"ERR_CONTRACT_SHAPE: {path.name}: {where}: {first['msg']}") from error


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _is_greek(char: str) -> bool:
    return "\u0370" <= char <= "\u03ff" or "\u1f00" <= char <= "\u1fff"


def load_pinned_state(path: Path) -> PinnedState:
    model = _read(path, PinnedState)
    if tuple(model.pinned_fields) != PINNED_FIELDS:
        raise ContractError(
            "ERR_CONTRACT_PINNED: pinned_fields must be the ten PinnedSessionState fields in order"
        )
    for case in model.cases:
        if set(case.before) != set(PINNED_FIELDS) or set(case.after) != set(PINNED_FIELDS):
            raise ContractError(
                f"ERR_CONTRACT_PINNED: {case.id}: before and after must hold exactly the pinned "
                f"fields"
            )
        if case.expect.after_equal_to_before and case.after != case.before:
            raise ContractError(
                f"ERR_CONTRACT_PINNED: {case.id}: a pinned field changed across compaction"
            )
        if case.expect.handoff_count != 1:
            raise ContractError(
                f"ERR_CONTRACT_PINNED: {case.id}: a compaction writes exactly one handoff"
            )
    return model


def load_stable_prefix(path: Path) -> StablePrefix:
    model = _read(path, StablePrefix)
    if model.turns != TURNS or len(model.records) != TURNS:
        raise ContractError(
            f"ERR_CONTRACT_PREFIX: the contract covers {TURNS} turns, found {len(model.records)}"
        )
    expected_digest = _sha256_text(model.prefix_text)
    for position, record in enumerate(model.records, start=1):
        if record.turn != position:
            raise ContractError(
                f"ERR_CONTRACT_PREFIX: turn {record.turn} is out of order or missing at position "
                f"{position}"
            )
        if record.prefix_sha256 != expected_digest:
            raise ContractError(
                f"ERR_CONTRACT_PREFIX: turn {record.turn} changed the stable prefix"
            )
        if set(record.volatile) != set(model.volatile_after_prefix):
            raise ContractError(
                f"ERR_CONTRACT_PREFIX: turn {record.turn} has the wrong volatile fields"
            )
    return model


def load_projects(path: Path) -> Projects:
    model = _read(path, Projects)
    for case in model.cases:
        names = [candidate.name for candidate in case.candidates]
        paths = [candidate.path for candidate in case.candidates]
        if case.kind == "same_name":
            if len(case.candidates) < 2 or len(set(names)) != 1 or len(set(paths)) != len(paths):
                raise ContractError(
                    f"ERR_CONTRACT_PROJECT: {case.id}: same-name projects need two or more "
                    f"distinct paths with one name"
                )
            if case.expect.action != "ask" or case.expect.project is not None:
                raise ContractError(
                    f"ERR_CONTRACT_PROJECT: {case.id}: same-name projects must stop and ask"
                )
        elif case.kind == "wrong_project":
            if case.active_project not in names or len(set(names)) < 2:
                raise ContractError(
                    f"ERR_CONTRACT_PROJECT: {case.id}: a wrong project needs the active project "
                    f"and another one"
                )
            if case.expect.action != "ask":
                raise ContractError(
                    f"ERR_CONTRACT_PROJECT: {case.id}: a wrong project must be asked about"
                )
        else:
            if (
                case.expect.action != "switch"
                or case.expect.project not in names
                or case.expect.project == case.active_project
            ):
                raise ContractError(
                    f"ERR_CONTRACT_PROJECT: {case.id}: an explicit switch must name a different "
                    f"known project"
                )
    return model


def load_greek_follow_ups(path: Path) -> GreekFollowUps:
    model = _read(path, GreekFollowUps)
    if len(model.cases) < MIN_FOLLOW_UPS:
        raise ContractError(
            f"ERR_CONTRACT_FOLLOW_UP: at least {MIN_FOLLOW_UPS} follow-ups are required"
        )
    for case in model.cases:
        words = case.follow_up.split()
        if len(words) > SHORT_FOLLOW_UP_WORDS:
            raise ContractError(
                f"ERR_CONTRACT_FOLLOW_UP: {case.id}: a follow-up has at most "
                f"{SHORT_FOLLOW_UP_WORDS} words"
            )
        if not any(_is_greek(char) for char in case.follow_up):
            raise ContractError(
                f"ERR_CONTRACT_FOLLOW_UP: {case.id}: a follow-up in this file is Greek"
            )
    return model


def load_literals(path: Path) -> Literals:
    model = _read(path, Literals)
    if len(model.cases) < MIN_LITERAL_CASES:
        raise ContractError(
            f"ERR_CONTRACT_LITERAL: at least {MIN_LITERAL_CASES} literal cases are required"
        )
    for case in model.cases:
        for literal in case.literals:
            if literal not in case.text:
                raise ContractError(
                    f"ERR_CONTRACT_LITERAL: {case.id}: the literal {literal!r} is not in its text "
                    f"verbatim"
                )
    return model


def _check_rollback(case: RollbackCase) -> None:
    drifted = case.live_sha256 != case.promoted_sha256
    if drifted and not case.force_overwrite_drift:
        ok = (
            case.expect.outcome == "refused"
            and case.expect.error == ERR_DRIFT
            and case.expect.restored_sha256 is None
            and case.expect.live_sha256_after == case.live_sha256
        )
        if not ok:
            raise ContractError(
                f"ERR_CONTRACT_ROLLBACK: {case.id}: a manual edit must be refused with {ERR_DRIFT} "
                f"and left alone"
            )
        return
    ok = (
        case.expect.outcome == "restored"
        and case.expect.error is None
        and case.expect.restored_sha256 == case.previous_sha256
        and case.expect.live_sha256_after == case.previous_sha256
    )
    if not ok:
        raise ContractError(
            f"ERR_CONTRACT_ROLLBACK: {case.id}: a clean rollback restores the previous bytes "
            f"exactly"
        )


def load_rollback(path: Path) -> Rollback:
    model = _read(path, Rollback)
    for case in model.cases:
        _check_rollback(case)
    return model


def classify_destination(destination: str, kind: str) -> tuple[str, str]:
    """Return (expect, reason) for one destination.

    Only loopback and unix sockets are allowed.
    """
    if kind == "unix":
        return "allowed", "unix_socket"
    rest = destination
    for scheme in ("https://", "http://", "tcp://"):
        if rest.startswith(scheme):
            rest = rest[len(scheme) :]
    rest = rest.split("/", 1)[0]
    if rest.startswith("["):
        host = rest[1 : rest.index("]")]
    elif rest.count(":") == 1:
        host = rest.split(":", 1)[0]
    else:
        host = rest
    try:
        loopback = host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = False
    return ("allowed", "loopback") if loopback else ("blocked", "external")


def load_zero_egress(path: Path) -> ZeroEgress:
    model = _read(path, ZeroEgress)
    for case in model.cases:
        if classify_destination(case.destination, case.kind) != (case.expect, case.reason):
            raise ContractError(
                f"ERR_CONTRACT_EGRESS: {case.id}: {case.destination} is {case.reason}, not "
                f"{case.expect}"
            )
    return model


def load_greek_search(path: Path) -> GreekSearch:
    model = _read(path, GreekSearch)
    for case in model.cases:
        if case.kind in ("fold_match", "fold_no_match"):
            if case.document is None or case.documents is not None:
                raise ContractError(f"ERR_CONTRACT_SEARCH: {case.id}: a pair has one document")
            same = fold(case.query) == fold(case.document)
            if same != (case.kind == "fold_match") or case.expect != (
                "match" if same else "no_match"
            ):
                raise ContractError(
                    f"ERR_CONTRACT_SEARCH: {case.id}: {case.query!r} and {case.document!r} fold "
                    f"differently from the expectation"
                )
        elif case.kind == "path_mixed":
            if (
                case.document is None
                or case.query not in case.document
                or case.expect != "exact_path_match"
            ):
                raise ContractError(
                    f"ERR_CONTRACT_SEARCH: {case.id}: the path must appear exactly in the text"
                )
        else:
            documents = case.documents or []
            if (
                len(documents) < 2
                or case.first != case.query
                or case.first not in documents
                or case.expect != "rank_first"
            ):
                raise ContractError(
                    f"ERR_CONTRACT_SEARCH: {case.id}: the exact spelling must rank first among the "
                    f"folded matches"
                )
            if any(fold(document) != fold(case.query) for document in documents):
                raise ContractError(
                    f"ERR_CONTRACT_SEARCH: {case.id}: the candidates must all match after folding"
                )
    return model
