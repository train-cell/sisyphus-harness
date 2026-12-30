"""The account of an attempt, as its arm wrote it down (`evals/experiments/lib/account.ts`).

It is one line on the standard error, which the Arena keeps as evidence. The arm counts, and nobody
believes it alone: its tokens have to be the ones that the Arena has read from the arm by itself.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena.evidence import TRANSCRIPT, evidence_folder

from harness_experiments.errors import ExperimentError

FORMAT = "account/1"
START = '{"account":'
FAILURE = re.compile(r"^arm: (ERR_[A-Z_]+): (.*)$", re.MULTILINE)


@dataclass(frozen=True)
class Kept:
    """`account` is None when the arm ended before it could write one. `failure` is the code and the
    words of an arm that gave up."""

    account: Mapping[str, Any] | None
    failure: tuple[str, str] | None
    final_text: str


def kept_of(out: Path, number: int) -> Kept:
    folder = evidence_folder(out, str(number))
    said = _text(folder / "stderr")
    lines = [line for line in said.splitlines() if line.startswith(START)]
    failure = FAILURE.search(said)
    return Kept(
        account=_account(lines[-1], number) if lines else None,
        failure=None if failure is None else (failure.group(1), failure.group(2)[:300]),
        final_text=_text(folder / TRANSCRIPT),
    )


def _text(path: Path) -> str:
    # An arm that crashed may have left broken letters, and that must not hide what it said.
    return path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""


def _account(line: str, number: int) -> Mapping[str, Any]:
    try:
        found = json.loads(line)["account"]
    except (ValueError, KeyError) as error:
        raise _broken(number, "is no JSON") from error
    if not isinstance(found, dict) or found.get("format") != FORMAT:
        raise _broken(number, f"is not {FORMAT}")
    return found


def _broken(number: int, why: str) -> ExperimentError:
    return ExperimentError("ERR_EXPERIMENT_ACCOUNT", f"the account of attempt {number} {why}")


def tokens_of(account: Mapping[str, Any]) -> tuple[int | None, int | None, int | None]:
    """Fresh, cached and written tokens of all models together. None when a model of the person has
    not said it of one of its answers. A played one says it always."""

    def total(key: str) -> int | None:
        counts = [model[key] for model in account["models"].values()]
        return None if None in counts else sum(map(int, counts))

    return total("fresh_tokens"), total("cached_tokens"), total("output_tokens")


def calls_of(account: Mapping[str, Any]) -> int:
    """Calls that the model has made. What one of them has called in its turn is a part of it."""
    return sum(not call["is_inside"] for call in account["tools"])


def money_of(account: Mapping[str, Any], models: Mapping[str, Any]) -> float:
    """In made-up dollars, by the prices of `models.json`."""
    total = 0.0
    for name, used in account["models"].items():
        price = models[name]["price"]
        total += used["fresh_tokens"] * price["input_per_mtok"]
        total += used["cached_tokens"] * price["cached_input_per_mtok"]
        total += used["output_tokens"] * price["output_per_mtok"]
    return total / 1_000_000
