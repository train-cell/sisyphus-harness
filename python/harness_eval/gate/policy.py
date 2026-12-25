"""The rules of the gate (plan §10.3): every number and every yes or no stands in
`policy/promotion.json`, for each ring. A file that is missing, damaged, or has a key that nobody
knows closes the gate: nothing passes, and nothing falls back to a value in the code."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, fields
from pathlib import Path
from typing import Any, Final, get_type_hints

from harness_eval.gate.errors import GateError
from harness_eval.stats import Claim

FORMAT: Final = "promotion_policy/1"
CLOSED: Final = "ERR_GATE_CLOSED"
RINGS: Final = ("ring_1", "ring_2a", "ring_2b")
DECIDES: Final = frozenset({"automatic", "owner", "owner_merge"})
CANARIES: Final = frozenset({"before_default", "after_approval", "preview_channel"})
# Of the checkout, or of the folder that a package was unpacked in.
PLACE: Final = Path(__file__).resolve().parents[3] / "policy" / "promotion.json"


@dataclass(frozen=True, slots=True)
class RingRules:
    # Who says the last word: nobody, the owner with one click, or the owner who merges.
    decides: str
    needs_seal: bool
    needs_switch: bool
    canary: str
    needs_conformance: bool
    negative_tests: int
    # A repair that was shown on an example is a benefit of its own, without a number for it.
    shown_fix_is_enough: bool
    author_level: int
    critic_level: int


@dataclass(frozen=True, slots=True)
class Regression:
    """The open suites: not worse than before."""

    margin: float
    pairs: int
    families: int
    repetitions: int
    # One attempt may need so many times the usual cost of its task.
    limit_factor: float
    # So much more may a solved task cost after a change that is no saving.
    most_growth: float


@dataclass(frozen=True, slots=True)
class Protected:
    """No protected task lost (D45). One attempt more or less is chance, so a task that is solved
    less often is tried once more with both versions."""

    # So often each version does such a task again, and with so many solved ones fewer it is lost.
    repetitions: int
    fewer: int
    # What the first look alone has to show before a second one is not needed.
    level: float


@dataclass(frozen=True, slots=True)
class Benefit:
    # A saving is a ratio per solved task below this one.
    target: float
    # A repair needs so many made-up examples, each done so often with both versions.
    examples: int
    repetitions: int
    level: float


@dataclass(frozen=True, slots=True)
class Private:
    pairs: int
    families: int
    repetitions: int
    looks_per_candidate: int
    # After so many looks a batch of tasks is no longer unseen.
    looks_per_batch: int


@dataclass(frozen=True, slots=True)
class Sealed:
    families: int
    repetitions: int
    looks_per_candidate: int
    looks_per_batch: int


@dataclass(frozen=True, slots=True)
class CriticRules:
    # What is longer than this is read by a person.
    most_letters: int


@dataclass(frozen=True, slots=True)
class Shadow:
    """The new version only shows what it would choose, in so many sessions."""

    sessions: int
    # After so many days without them nobody waits any longer.
    days: int


@dataclass(frozen=True, slots=True)
class Canary:
    # Of the new sessions of one project.
    share: float
    sessions: int
    # The numbers are looked at again and again, so each look has its part of the level.
    looks: int
    days: int


@dataclass(frozen=True, slots=True)
class Rollback:
    margin: float
    most_growth: float
    level: float


@dataclass(frozen=True, slots=True)
class Drift:
    promotions: int
    days: int
    margin: float
    pairs: int
    # The check comes earlier when the measured losses add up to more than this.
    most_lost: float


@dataclass(frozen=True, slots=True)
class Policy:
    rings: Mapping[str, RingRules]
    regression: Regression
    protected: Protected
    benefit: Benefit
    private: Private
    sealed: Sealed
    critic: CriticRules
    shadow: Shadow
    canary: Canary
    rollback: Rollback
    drift: Drift
    # Of the bytes of the file, so a decision can name the rules that it was made with.
    sha256: str


_PARTS: Final[Mapping[str, type]] = {
    name: kind for name, kind in get_type_hints(Policy).items() if name not in ("rings", "sha256")
}


def load(place: Path = PLACE) -> Policy:
    try:
        raw = place.read_bytes()
    except OSError as error:
        raise GateError(CLOSED, "the rules for a promotion cannot be read") from error
    return parse(raw)


def parse(raw: bytes) -> Policy:
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_once)
    except (ValueError, RecursionError) as error:
        raise GateError(
            CLOSED, "the rules for a promotion are no JSON with each name once"
        ) from error
    _names("the rules", data, {"format", "rings", *_PARTS})
    if data["format"] != FORMAT:
        raise GateError(CLOSED, f"the rules have the format {data['format']!r}, not {FORMAT}")
    _names("rings", data["rings"], set(RINGS))
    policy = Policy(
        rings={ring: _part(ring, RingRules, data["rings"][ring]) for ring in RINGS},
        **{name: _part(name, kind, data[name]) for name, kind in _PARTS.items()},
        sha256=hashlib.sha256(raw).hexdigest(),
    )
    _check(policy)
    return policy


def _once(pairs: list[tuple[str, object]]) -> dict[str, object]:
    found = dict(pairs)
    if len(found) != len(pairs):
        raise ValueError("a name is there twice")
    return found


def _names(what: str, data: object, wanted: set[str]) -> None:
    if not isinstance(data, dict) or set(data) != wanted:
        there = set(data) if isinstance(data, dict) else set()
        off = ", ".join(sorted(there ^ wanted)) or "everything"
        raise GateError(CLOSED, f"{what}: missing or unknown is {off}")


def _part(name: str, kind: type, data: object) -> Any:
    hints = get_type_hints(kind)
    _names(name, data, {field.name for field in fields(kind)})
    assert isinstance(data, dict)
    for key, value in data.items():
        # A whole number may stand where a fraction is meant, and true is no number.
        fits = type(value) is hints[key] or (hints[key] is float and type(value) is int)
        if not fits:
            raise GateError(CLOSED, f"{name}.{key} has the wrong type")
        if type(value) in (int, float) and not 0 <= value <= 100_000:
            raise GateError(CLOSED, f"{name}.{key} is out of range")
    return kind(**{key: hints[key](value) for key, value in data.items()})


def _check(policy: Policy) -> None:
    """What no edit of the file may take away."""
    for is_right, what in (*_who_decides(policy), *_samples(policy), *_numbers(policy)):
        if not is_right:
            raise GateError(CLOSED, f"the rules for a promotion do not hold: {what}")


type _Demands = tuple[tuple[bool, str], ...]


def _who_decides(policy: Policy) -> _Demands:
    rings = policy.rings.values()
    alone = {ring for ring, rules in policy.rings.items() if rules.decides == "automatic"}
    levels = {level for rules in rings for level in (rules.author_level, rules.critic_level)}
    return (
        (all(rules.decides in DECIDES for rules in rings), "who decides"),
        (all(rules.canary in CANARIES for rules in rings), "the canary"),
        (alone <= {"ring_2a"}, "only Ring 2A can be automatic"),
        (
            all(
                policy.rings[ring].needs_seal and policy.rings[ring].needs_switch for ring in alone
            ),
            "nothing is automatic without the seal and the switch of the owner",
        ),
        (levels <= {1, 2}, "the levels are 1 or 2"),
    )


def _samples(policy: Policy) -> _Demands:
    """The margin and the number of pairs belong together (plan §11.4), so they are those of the
    claims that the statistics make."""
    claim, release = Claim.PROMOTION, Claim.RELEASE
    regression, private, drift = policy.regression, policy.private, policy.drift
    repeated = (regression.repetitions, private.repetitions, policy.sealed.repetitions)
    least = claim.families_at_least()
    looks = {
        private.looks_per_candidate,
        policy.sealed.looks_per_candidate,
        policy.sealed.looks_per_batch,
    }
    return (
        (regression.margin == claim.margin, f"a promotion has the margin {claim.margin}"),
        (min(regression.pairs, private.pairs) >= claim.pairs, f"{claim.pairs} pairs are the least"),
        (drift.margin == release.margin, f"the check of the drift has the margin {release.margin}"),
        (drift.pairs >= release.pairs, f"it needs at least {release.pairs} pairs"),
        (
            min(regression.families, private.families) >= least,
            f"fewer than {least} families exclude no loss of this margin",
        ),
        (min(repeated) >= 3, "a task is done at least three times"),
        (
            policy.protected.repetitions >= policy.regression.repetitions
            and 1 <= policy.protected.fewer <= policy.protected.repetitions / 4,
            "a protected task is lost when a quarter of its second look is lost",
        ),
        (looks == {1}, "a candidate has one look at unseen tasks, and a sealed batch is used once"),
    )


def _numbers(policy: Policy) -> _Demands:
    benefit, shadow, canary, rollback, drift = (
        *(policy.benefit, policy.shadow, policy.canary),
        *(policy.rollback, policy.drift),
    )
    shares = (
        *(canary.share, rollback.margin, rollback.level, drift.most_lost),
        *(benefit.level, policy.protected.level),
    )
    counts = (
        *(benefit.examples, benefit.repetitions, policy.private.looks_per_batch),
        *(policy.sealed.families, shadow.sessions, shadow.days, canary.sessions, canary.days),
        *(drift.promotions, drift.days, policy.critic.most_letters),
    )
    growth = (policy.regression.most_growth, rollback.most_growth)
    return (
        (1 < policy.regression.limit_factor <= 4, "one attempt costs at most 4 usual ones"),
        (0 < benefit.target <= 1, "a saving is a ratio of at most 1"),
        (min(growth) >= 1, "growth is a factor from 1"),
        (all(0 < share <= 0.5 for share in shares), "shares are above 0 and at most a half"),
        (min(counts) >= 1, "counts begin at 1"),
        (
            canary.looks >= canary.sessions,
            "each session of a canary is a look, and each look has its part of the level",
        ),
    )
