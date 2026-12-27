"""What only the kernel knows about a candidate, as it hands it to the gate: the two versions in the
store, who wrote the change and how able they are, what was registered, which runs and which looks
there were, and what the critic has said. Nothing here comes from the one who asks for a decision.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass, fields
from typing import Any, Final, get_type_hints

from harness_eval.gate.errors import GateError
from harness_eval.gate.policy import RINGS

WRONG: Final = "ERR_GATE_REQUEST"
PRIVATE_LOOK, SEALED_LOOK = "private_validation", "sealed_confirmation"


@dataclass(frozen=True, slots=True)
class Author:
    model_id: str
    level: int


@dataclass(frozen=True, slots=True)
class Conformance:
    """The receipt of the checks of a part (plan §12). It names the version that was checked."""

    candidate_sha256: str
    checks_total: int
    checks_passed: int
    negative_total: int
    negative_refused: int


@dataclass(frozen=True, slots=True)
class Registration:
    experiment_id: str
    primary_outcome: str
    margin: float
    max_attempts: int
    scorer_sha256: str
    # The time of the kernel.
    registered_utc: str
    # The change that it is the one trial of. None when it was registered for no change.
    candidate_id: str | None


@dataclass(frozen=True, slots=True)
class KnownRun:
    """One arm of a run of the arena, as it was written down when it began and when it ended.
    `told_utc` is the time of the kernel, and what the run says of itself is not here."""

    arena_run_id: str
    told_utc: str | None
    finished_utc: str | None
    journal_sha256: str | None
    # The attempts that it was told of, one after the other while the run was going on.
    results: int
    results_sha256: str


@dataclass(frozen=True, slots=True)
class Look:
    experiment_id: str
    split: str
    suite_sha256: str
    candidate_sha256: str
    # The time of the kernel.
    asked_utc: str


@dataclass(frozen=True, slots=True)
class Said:
    """What a critic has answered about this version, from the record of its run. `new_is` is the
    letter under which it saw the version. A run that somebody has ended, or that failed, has ended
    and is not whole, and what it had said by then stands in `answer`."""

    model_id: str
    level: int
    is_correlated: bool
    # The question was the one of this trial, and not of an earlier trial of the same version.
    is_of_this_trial: bool
    has_ended: bool
    is_whole: bool
    new_is: str
    answer: str


@dataclass(frozen=True, slots=True)
class Facts:
    candidate_id: str
    artifact_id: str
    trust_ring: str
    is_new: bool
    # Code of the program itself, which a person merges, and no part of the store.
    is_core: bool
    candidate_sha256: str
    baseline_sha256: str | None
    # Files of the change that only a person changes.
    ring0: tuple[str, ...]
    base_is_live: bool
    # Both versions are in the store as they were staged, and the old one can be put back.
    is_whole: bool
    way_back: bool
    # What the new version may do and the old one may not.
    asks_for: tuple[str, ...]
    # The examples that the contract of the change wants to put right.
    expected_fixes: tuple[str, ...]
    authors: tuple[Author, ...]
    is_sealed: bool
    is_switched_on: bool
    conformance: Conformance | None
    registration: Registration | None
    runs: tuple[KnownRun, ...]
    looks: tuple[Look, ...]
    # Every run in which a critic was asked about this version, the oldest first.
    critics: tuple[Said, ...]

    def to_json(self) -> dict[str, Any]:
        """The very form that `parse` reads."""
        found = asdict(self)
        return {name: list(one) if isinstance(one, tuple) else one for name, one in found.items()}


@dataclass(frozen=True, slots=True)
class States:
    """The last good state and the live one, each part with the digest of its version, and the runs
    that compare them."""

    state_id: str
    good: Mapping[str, str]
    live: Mapping[str, str]
    registration: Registration | None
    runs: tuple[KnownRun, ...]

    @property
    def looks(self) -> tuple[Look, ...]:
        """The unseen tasks of such a comparison were made for it alone, so nobody counts a look."""
        return ()


_ONE: Final[Mapping[str, type]] = {
    "conformance": Conformance,
    "registration": Registration,
}
_MANY: Final[Mapping[str, type]] = {
    **{"authors": Author, "runs": KnownRun},
    **{"looks": Look, "critics": Said},
}
_TEXTS: Final = frozenset({"ring0", "asks_for", "expected_fixes"})


def parse(data: object) -> Facts:
    """Exactly these names with exactly these types. A fact that is missing is no good news."""
    given = _names("the facts", data, Facts)
    found: dict[str, Any] = {}
    for name, value in given.items():
        if name in _ONE:
            found[name] = None if value is None else _record(name, _ONE[name], value)
        elif name in _MANY:
            found[name] = tuple(_record(name, _MANY[name], one) for one in _list(name, value))
        elif name in _TEXTS:
            if not all(isinstance(one, str) for one in _list(name, value)):
                raise GateError(WRONG, f"{name} is a list of texts")
            found[name] = tuple(value)
        else:
            found[name] = _value(name, get_type_hints(Facts)[name], value)
    if found["trust_ring"] not in RINGS:
        raise GateError(WRONG, "nobody knows this ring")
    return Facts(**found)


def parse_states(data: object) -> States:
    given = _names("the facts", data, States)
    found = given["registration"]
    return States(
        state_id=str(_value("state_id", str, given["state_id"])),
        good=_versions("good", given["good"]),
        live=_versions("live", given["live"]),
        registration=None if found is None else _record("registration", Registration, found),
        runs=tuple(_record("runs", KnownRun, one) for one in _list("runs", given["runs"])),
    )


def _versions(name: str, value: object) -> dict[str, str]:
    if not isinstance(value, dict) or not all(isinstance(one, str) for one in value.values()):
        raise GateError(WRONG, f"{name} is an object of digests")
    return value


def _names(what: str, data: object, kind: type) -> Mapping[str, Any]:
    wanted = {field.name for field in fields(kind)}
    if not isinstance(data, dict) or set(data) != wanted:
        there = set(data) if isinstance(data, dict) else set()
        raise GateError(WRONG, f"{what}: missing or unknown is {', '.join(sorted(there ^ wanted))}")
    return data


def _list(name: str, value: object) -> list[Any]:
    if not isinstance(value, list):
        raise GateError(WRONG, f"{name} is a list")
    return value


def _record(name: str, kind: type, data: object) -> Any:
    hints = get_type_hints(kind)
    given = _names(name, data, kind)
    return kind(**{key: _value(f"{name}.{key}", hints[key], one) for key, one in given.items()})


def _value(name: str, kind: Any, value: object) -> object:
    """true is no number, and a whole number is a fraction too."""
    if kind is float and type(value) is int:
        return float(value)
    if type(value) is kind or (kind == str | None and (value is None or type(value) is str)):
        return value
    raise GateError(WRONG, f"{name} has the wrong type")
