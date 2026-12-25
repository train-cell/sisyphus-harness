"""What the gate says: accept, reject or defer, with every check that led there (plan §10.3, H11
point 6). Whoever wants to know whether something passed compares the word. A decision has no truth
value, so `if decision` is an error and never lets a `defer` pass."""

from __future__ import annotations

import unicodedata
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from typing import Any, Final, Literal, NoReturn

FORMAT: Final = "gate_decision/1"
MOST_LETTERS: Final = 400

type State = Literal["passed", "failed", "open", "not_needed"]
type Word = Literal["accept", "reject", "defer"]
PASS: Final = "PASS"
NOT_NEEDED: Final = "NOT_NEEDED"


@dataclass(frozen=True, slots=True)
class Check:
    """`value` is the one number that decided, and `needed` what it was compared with."""

    check: str
    state: State
    code: str
    text: str
    value: float | None = None
    needed: float | None = None

    def __bool__(self) -> NoReturn:
        raise TypeError("a check has no truth value; look at its state")


@dataclass(frozen=True, slots=True)
class GateDecision:
    candidate_id: str
    artifact_id: str
    trust_ring: str
    candidate_sha256: str
    baseline_sha256: str | None
    experiment_id: str
    decision: Word
    # Who says the last word when it is an accept: `automatic`, `owner` or `owner_merge`.
    decides: str
    checks: tuple[Check, ...]
    policy_sha256: str
    # Of the facts and of every journal that was read.
    evidence_sha256: str

    def __bool__(self) -> NoReturn:
        raise TypeError("a decision has no truth value; compare its word")

    @property
    def codes(self) -> tuple[str, ...]:
        """Why it is no accept: the codes that rejected it, or else those that are open."""
        wanted = "failed" if self.decision == "reject" else "open"
        return tuple(check.code for check in self.checks if check.state == wanted)

    def to_json(self) -> dict[str, Any]:
        return {"format": FORMAT, **asdict(self), "checks": [asdict(one) for one in self.checks]}


def word_for(checks: Sequence[Check]) -> Word:
    """One failed check rejects, and one open check keeps it waiting."""
    states = {check.state for check in checks}
    if "failed" in states:
        return "reject"
    return "accept" if checks and "open" not in states else "defer"


def passed(check: str, text: str, value: float | None = None, needed: float | None = None) -> Check:
    return Check(check, "passed", PASS, shown(text), rounded(value), rounded(needed))


def failed(
    check: str, code: str, text: str, value: float | None = None, needed: float | None = None
) -> Check:
    return Check(check, "failed", code, shown(text), rounded(value), rounded(needed))


def left_open(
    check: str, code: str, text: str, value: float | None = None, needed: float | None = None
) -> Check:
    return Check(check, "open", code, shown(text), rounded(value), rounded(needed))


def not_needed(check: str, text: str) -> Check:
    return Check(check, "not_needed", NOT_NEEDED, shown(text))


def shown(text: str) -> str:
    """One line for a person. A sign that hides or turns letters becomes visible, because a part of
    the text can come from a model or be the name of a file."""
    line = " ".join(text.split())
    seen = "".join(
        letter if letter.isprintable() else f"<U+{ord(letter):04X}>"
        for letter in unicodedata.normalize("NFC", line)
    )
    return seen if len(seen) <= MOST_LETTERS else f"{seen[: MOST_LETTERS - 1]}…"


def rounded(value: float | None) -> float | None:
    """Digits that are the same on every computer."""
    return None if value is None else float(f"{value:.6g}")
