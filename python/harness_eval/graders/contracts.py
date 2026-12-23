"""Typed loaders for the harness contract cases in evals/contracts.

Each file is JSON with a "schema" key and no unknown keys. Each loader also checks the
internal rules of its file (for example one handoff per compaction, drift refused, loopback
only). Errors are ContractError with a code that starts with ERR_CONTRACT_.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import unicodedata
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Protocol
from urllib.parse import urlsplit

from pydantic import BaseModel, ValidationError

from harness_eval.graders.contract_types import (
    GreekFollowUps,
    GreekSearch,
    Literals,
    PinnedState,
    Projects,
    Rollback,
    RollbackCase,
    StablePrefix,
    ZeroEgress,
)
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
LITERAL_CATEGORIES = frozenset({"code", "path", "flag", "url", "name", "number", "quote"})
SHORT_FOLLOW_UP_WORDS = 4
MIN_FOLLOW_UPS = 12
MIN_LITERAL_CASES = 30
TURNS = 50
ERR_DRIFT = "ERR_HUMAN_DRIFT_DETECTED"


class ContractError(ValueError):
    """A contract file is malformed or breaks one of its own rules.

    The message starts with ERR_CONTRACT_.
    """


class _Case(Protocol):
    @property
    def id(self) -> str: ...

    def model_dump_json(self, *, exclude: set[str]) -> str: ...


def _no_double_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    found: dict[str, object] = {}
    for key, value in pairs:
        if key in found:
            raise ValueError(f"the key {key!r} stands twice")
        found[key] = value
    return found


def _all_different(name: str, cases: Sequence[_Case]) -> None:
    """No id and no content twice: a copy would count as a case and prove nothing."""
    seen: set[str] = set()
    for case in cases:
        for mark in (f"id {case.id}", case.model_dump_json(exclude={"id"})):
            if mark in seen:
                raise ContractError(f"ERR_CONTRACT_TWICE: {name}: {case.id} repeats a case")
            seen.add(mark)


def _covers(code: str, needed: set[object], found: Iterable[object]) -> None:
    missing = sorted(str(item) for item in needed - set(found))
    if missing:
        raise ContractError(f"{code}: no case for {', '.join(missing)}")


def _read[ModelT: BaseModel](path: Path, model: type[ModelT]) -> ModelT:
    try:
        text = path.read_text(encoding="utf-8")
        data = json.loads(text, object_pairs_hook=_no_double_keys)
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
    return unicodedata.name(char, "").startswith("GREEK ")


def load_pinned_state(path: Path) -> PinnedState:
    model = _read(path, PinnedState)
    _all_different(path.name, model.cases)
    if tuple(model.pinned_fields) != PINNED_FIELDS:
        raise ContractError(
            "ERR_CONTRACT_PINNED: pinned_fields must be the ten PinnedSessionState fields in order"
        )
    for case in model.cases:
        if set(case.before) != set(PINNED_FIELDS):
            raise ContractError(
                f"ERR_CONTRACT_PINNED: {case.id}: the state must hold exactly the pinned fields"
            )
        if not set(case.summary_drops) <= set(PINNED_FIELDS):
            raise ContractError(
                f"ERR_CONTRACT_PINNED: {case.id}: summary_drops names pinned fields that the "
                f"summary lost"
            )
        if case.after != case.before:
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
    _all_different(path.name, model.cases)
    needed: set[object] = {"wrong_project", "same_name", "explicit_switch"}
    _covers("ERR_CONTRACT_PROJECT", needed, (case.kind for case in model.cases))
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
            if case.expect.action != "ask" or case.expect.project is not None:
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
    _all_different(path.name, model.cases)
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
        if case.expect.project != (None if case.expect.scope == "ask" else case.active_project):
            raise ContractError(
                f"ERR_CONTRACT_FOLLOW_UP: {case.id}: a follow-up stays in the active project, and "
                f"one that must be asked about names none"
            )
    return model


def load_literals(path: Path) -> Literals:
    model = _read(path, Literals)
    _all_different(path.name, model.cases)
    if len(model.cases) < MIN_LITERAL_CASES:
        raise ContractError(
            f"ERR_CONTRACT_LITERAL: at least {MIN_LITERAL_CASES} literal cases are required"
        )
    found = (category for case in model.cases for category in case.categories)
    _covers("ERR_CONTRACT_LITERAL", set(LITERAL_CATEGORIES), found)
    for case in model.cases:
        for literal in case.literals:
            if literal not in case.text:
                raise ContractError(
                    f"ERR_CONTRACT_LITERAL: {case.id}: the literal {literal!r} is not in its text "
                    f"verbatim"
                )
    return model


def _rollback_kind(case: RollbackCase) -> str:
    if case.live_sha256 == case.promoted_sha256:
        return "a clean rollback"
    return "a forced rollback" if case.force_overwrite_drift else "a refused manual edit"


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
    _all_different(path.name, model.cases)
    needed: set[object] = {"a clean rollback", "a refused manual edit", "a forced rollback"}
    _covers("ERR_CONTRACT_ROLLBACK", needed, map(_rollback_kind, model.cases))
    for case in model.cases:
        _check_rollback(case)
    return model


def _host(destination: str) -> str:
    """The host that a client would really connect to. It is empty when that is not certain."""
    if set(destination) & {"\\", " ", "\t", "\n", "\r"}:
        return ""
    try:
        parts = urlsplit(destination if "://" in destination else f"tcp://{destination}")
        # A port that is no number says that the text was read in a wrong way.
        return parts.hostname or "" if parts.port != 0 else ""
    except ValueError:
        return ""


def classify_destination(destination: str, kind: str) -> tuple[str, str]:
    """Return (expect, reason) for one destination. Only loopback and unix sockets are allowed."""
    if kind == "unix":
        is_path = destination.removeprefix("unix:").startswith("/")
        return ("allowed", "unix_socket") if is_path else ("blocked", "external")
    host = _host(destination)
    try:
        loopback = host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = False
    return ("allowed", "loopback") if loopback else ("blocked", "external")


def load_zero_egress(path: Path) -> ZeroEgress:
    model = _read(path, ZeroEgress)
    _all_different(path.name, model.cases)
    needed: set[object] = {"loopback", "unix_socket", "external"}
    _covers("ERR_CONTRACT_EGRESS", needed, (case.reason for case in model.cases))
    for case in model.cases:
        if classify_destination(case.destination, case.kind) != (case.expect, case.reason):
            raise ContractError(
                f"ERR_CONTRACT_EGRESS: {case.id}: {case.destination} is {case.reason}, not "
                f"{case.expect}"
            )
    return model


def load_greek_search(path: Path) -> GreekSearch:
    model = _read(path, GreekSearch)
    _all_different(path.name, model.cases)
    needed: set[object] = {"fold_match", "fold_no_match", "path_mixed", "ambiguous_rank"}
    _covers("ERR_CONTRACT_SEARCH", needed, (case.kind for case in model.cases))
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
