"""Every figure that a page of this report may print, from the stored data and from what the code
computes from it (plan §0.2, §0.3).

A figure is sourced when it is a value of a stored file, a value of an evaluation that the
statistics computed from the attempts (`to_json` of the evaluation), or a sum, count or cost per
success that the accounting computed from them. Anything else is a number without a source, and
the check of `sources.py` says so. Constants of the plan are not figures: they are listed
with a reason in `number-reasons.json`.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from harness_eval.report.recorded import load as load_record

from harness_experiments.final.accounting import per_success, total
from harness_experiments.final.greek import shares, twins
from harness_experiments.final.sources import values_of
from harness_experiments.result import MAIN, Result, load
from harness_experiments.summary import arm_numbers, overhead

STORED = ("e1", "e2", "e3", "e4", "e5")
ARENA = Path("evals/dev/arms/recorded")
SPEED = Path("evals/experiments/final/speed.json")
PROMPT = Path("evals/experiments/final/prompt-size.txt")


def known_figures(root: Path) -> set[str]:
    """Every figure that the page can print from the stored data of the checkout at `root`."""
    found: set[str] = set()
    raw: list[Any] = []
    evaluations: list[Any] = []
    derived: list[Any] = []
    for stem in STORED:
        result = load(root / f"evals/experiments/recorded/{stem}.json")
        raw.append(
            json.loads(
                (root / f"evals/experiments/recorded/{stem}.json").read_text(encoding="utf-8")
            )
        )
        found |= _counts(result)
        derived.append(_result_figures(result))
        if result.evaluation is not None:
            evaluations.append(result.evaluation.to_json())
    record = load_record(root / ARENA)
    raw.append(json.loads((root / ARENA / "record.json").read_text(encoding="utf-8")))
    evaluations.append(record.result.to_json())
    derived.append(_arena_figures(record))
    found |= _record_counts(record)
    for path in sorted((root / ARENA).glob("*.jsonl")):
        raw.extend(
            json.loads(line)
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        )
    if (root / SPEED).is_file():
        raw.append(json.loads((root / SPEED).read_text(encoding="utf-8")))
    for value in (raw, evaluations, derived):
        found |= values_of(value)
    if (root / PROMPT).is_file():
        found |= set(re.findall(r"\d+", (root / PROMPT).read_text(encoding="utf-8")))
    return found


def _counts(result: Result) -> set[str]:
    main = sum(item.part == MAIN for item in result.attempts)
    return {
        str(len(result.attempts)),
        str(main),
        str(len(result.attempts) - main),
        str(len(result.protocol["tasks"])),
        str(result.protocol["repetitions"]),
    }


def _record_counts(record: Any) -> set[str]:
    found = {str(len(run.attempts)) for run in record.runs}
    for part in ("main", "earlier"):
        found.add(str(sum(len(run.attempts) for run in record.runs if run.part == part)))
    found.add(str(sum(len(run.attempts) for run in record.runs)))
    for name in record.suites:
        found.add(str(len(record.suites[name].tasks)))
    found.add(str(record.repetitions))
    found.add(str(sum(item.isolation is not None for run in record.runs for item in run.attempts)))
    return found


def _result_figures(result: Result) -> dict[str, Any]:
    """The sums, the costs per verified success and the overheads that the report prints."""
    arms = {arm: arm_numbers(result, arm) for arm in result.arms}
    earlier = overhead(result)["earlier_usd"]
    pairs = twins(result.protocol["tasks"])
    return {
        "arms": arms,
        "per_success": {
            arm: per_success(found["usd"], found["solved"]) for arm, found in arms.items()
        },
        "all_in": {arm: total([found["usd"], earlier]) for arm, found in arms.items()},
        "overhead": overhead(result),
        "greek": {
            arm: _greek(pairs, [(item.task, item.outcome == "solved") for item in result.of(arm)])
            for arm in result.arms
        },
    }


def _greek(pairs: list[tuple[str, str]], marks: list[tuple[str, bool]]) -> list[float] | None:
    """The shares of the Greek and English attempts, and their gap, as the report prints them."""
    found = shares(pairs, marks)
    if found is None:
        return None
    return [found[0], found[1], found[0] - found[1]]


def _arena_figures(record: Any) -> dict[str, Any]:
    arms: dict[str, Any] = {}
    for arm in sorted({item.arm for run in record.runs for item in run.attempts}):
        items = [
            item
            for run in record.runs
            if run.part == "main"
            for item in run.attempts
            if item.arm == arm
        ]
        solved = sum(item.outcome == "solved" for item in items)
        money = total(item.cost_usd for item in items)
        arms[arm] = {
            "money": money,
            "tokens": [
                total(item.input_uncached_tokens for item in items),
                total(item.input_cached_tokens for item in items),
                total(item.output_tokens for item in items),
            ],
            "per_success": per_success(money, solved),
        }
    pairs = twins(
        sorted({item.task for run in record.runs if run.part == "main" for item in run.attempts})
    )
    greek = {
        arm: _greek(
            pairs,
            [
                (item.task, item.outcome == "solved")
                for run in record.runs
                if run.part == "main"
                for item in run.attempts
                if item.arm == arm
            ],
        )
        for arm in arms
    }
    return {"arms": arms, "greek": greek}
