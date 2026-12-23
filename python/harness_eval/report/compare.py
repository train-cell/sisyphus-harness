"""Two arms side by side on the same tasks, for a person who looks around (plan H12, H11).

This is exploration and never a verdict. A verdict needs a claim, a margin and the usual cost of
each task that were declared before the run, and a second run of the baseline that shows the noise
(`harness_eval.stats`). What is chosen after the run fits every result. So this says what happened,
task by task, with the bounds of the difference, and names what it does not know.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from statistics import fmean
from typing import Any

from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.task import Suite, load_suite, suite_digest
from harness_eval.graders.sandbox import NONE
from harness_eval.report.errors import ReportError
from harness_eval.report.recorded import RecordedAttempt, RecordedRun
from harness_eval.report.runs import ARM_FACTS, read_run
from harness_eval.stats.bounds import METHOD, MIN_FAMILIES, Family, Side, difference
from harness_eval.stats.plan import ALPHA, MIN_REPETITIONS

VERSION = 1
SOLVED = "solved"
ALL_LOST: Family = (-1.0,)
WHY_NO_VERDICT = (
    "nothing was declared before the run, so this shows what happened and proves no arm better"
)


@dataclass(frozen=True)
class ArmOfRun:
    run: RecordedRun
    name: str
    facts: Mapping[str, Any]

    @property
    def attempts(self) -> tuple[RecordedAttempt, ...]:
        return tuple(item for item in self.run.attempts if item.arm == self.name)

    @property
    def results(self) -> tuple[RecordedAttempt, ...]:
        """Without the attempts that failed through our own fault. They say nothing about the arm,
        and `incidents` counts them."""
        return tuple(item for item in self.attempts if not item.incident)


def compare_arms(first: str, second: str, root: Path, suite: Path | None = None) -> dict[str, Any]:
    """Each side is `FOLDER:ARM`, or `FOLDER` when its run has one arm. The suite is found below
    `evals/` by its digest, or it is named."""
    folders = [suite] if suite is not None else _suite_folders(root)
    (one, loaded), (two, _) = (_read(*_place(text), folders) for text in (first, second))
    if one.run.suite_sha256 != two.run.suite_sha256:
        raise ReportError("ERR_COMPARE_SUITE", "the two arms worked on different suites")
    if one.run.judge_sha256 != two.run.judge_sha256:
        raise ReportError("ERR_COMPARE_JUDGE", "the two arms were judged by different code")
    if (one.run.journal_sha256, one.name) == (two.run.journal_sha256, two.name):
        raise ReportError("ERR_COMPARE_SAME", "this is one arm of one run, named twice")
    return side_by_side(one, two, {task.spec.id: task.spec.family for task in loaded.tasks})


def side_by_side(one: ArmOfRun, two: ArmOfRun, families: Mapping[str, str]) -> dict[str, Any]:
    """The result as plain values. Every difference is the second arm less the first, as a share."""
    tasks = [_task(name, family, one, two) for name, family in sorted(families.items())]
    found = [task["difference"] for task in tasks]
    known = [value for value in found if value is not None]
    by_family: dict[str, list[float]] = {}
    for task in tasks:
        by_family.setdefault(task["family"], []).append(task["difference"])
    effect = _effect(list(by_family.values())) if len(known) == len(found) else None
    return {
        "version": VERSION,
        "verdict": None,
        "why_no_verdict": WHY_NO_VERDICT,
        "suite": {
            "sha256": one.run.suite_sha256,
            "tasks": len(tasks),
            "families": len(by_family),
        },
        "arms": [_arm(one), _arm(two)],
        "tasks": tasks,
        "second_better": sum(value > 0 for value in known),
        "second_worse": sum(value < 0 for value in known),
        "same": sum(value == 0 for value in known),
        "solved_difference": effect,
        "bounds": {"method": METHOD, "level": ALPHA},
        "notes": _notes(one, two, len(by_family)),
    }


def _place(text: str) -> tuple[Path, str | None]:
    """A folder can have a colon in its name, so the whole text is tried first."""
    folder, colon, arm = text.rpartition(":")
    for place, name in ((text, None), (folder, arm)):
        if (name is None or (colon and name)) and (Path(place) / JOURNAL).is_file():
            return Path(place), name
    raise ReportError("ERR_COMPARE_RUN", f"there is no run of the arena in {text}")


def _suite_folders(root: Path) -> list[Path]:
    return sorted(tasks.parent for tasks in (root / "evals").glob("*/tasks"))


def _read(folder: Path, arm: str | None, suites: Sequence[Path]) -> tuple[ArmOfRun, Suite]:
    wanted = _suite_of(folder)
    root = next((place for place in suites if suite_digest(place) == wanted), None)
    if root is None:
        raise ReportError(
            "ERR_COMPARE_SUITE",
            f"the suite of {folder} is not here, or it was changed since. Name it with --suite",
        )
    suite = load_suite(root)
    # Here the journal and the evidence are checked as a whole.
    run, header = read_run(folder, suite, "compared", root.name, ())
    names = tuple(header["arms"])
    chosen = names[0] if arm is None and len(names) == 1 else arm
    if chosen is None or chosen not in names:
        why = "has more than one arm" if arm is None else f"has no arm {arm!r}"
        raise ReportError("ERR_COMPARE_ARM", f"{folder} {why}. There are: {', '.join(names)}")
    told = header["arms"][chosen]
    return ArmOfRun(run, chosen, {fact: told[fact] for fact in ARM_FACTS}), suite


def _suite_of(folder: Path) -> object:
    with (folder / JOURNAL).open(encoding="utf-8") as lines:
        first = lines.readline()
    try:
        return json.loads(first)["identity"]["suite_sha256"]
    except (ValueError, KeyError, TypeError) as error:
        raise ReportError("ERR_COMPARE_RUN", f"{folder} has no journal of a run") from error


def _task(name: str, family: str, one: ArmOfRun, two: ArmOfRun) -> dict[str, Any]:
    first, second = ([item for item in arm.results if item.task == name] for arm in (one, two))
    shares = [_share(items) for items in (first, second)]
    return {
        "task": name,
        "family": family,
        "first": {"solved": _solved(first), "attempts": len(first)},
        "second": {"solved": _solved(second), "attempts": len(second)},
        "difference": None
        if shares[0] is None or shares[1] is None
        else round(shares[1] - shares[0], 12),
    }


def _solved(items: Sequence[RecordedAttempt]) -> int:
    return sum(item.outcome == SOLVED for item in items)


def _share(items: Sequence[RecordedAttempt]) -> float | None:
    return _solved(items) / len(items) if items else None


def _arm(arm: ArmOfRun) -> dict[str, Any]:
    results = arm.results
    solved = _solved(results)
    return {
        "name": arm.name,
        "run_sha256": arm.run.journal_sha256,
        "started_utc": arm.run.started_utc,
        **arm.facts,
        "attempts": len(results),
        "solved": solved,
        "incidents": len(arm.attempts) - len(results),
        "tokens": _sum([item.tokens for item in results], solved),
        "cost_usd": _sum([item.cost_usd for item in results], solved),
        "wall_ms": _sum([item.wall_ms for item in results], solved),
    }


def _sum(values: Sequence[float | None], solved: int) -> dict[str, float | None]:
    """One unknown value makes the sum unknown, and so does an arm without any result: what it used
    was not zero. Every attempt counts for a solved task, also those that failed."""
    known = [value for value in values if value is not None]
    total = math.fsum(known) if values and len(known) == len(values) else None
    return {
        "total": total,
        "per_solved": None if total is None or solved == 0 else total / solved,
        "unknown": len(values) - len(known),
    }


def _effect(by_family: Sequence[Sequence[float]]) -> dict[str, float | None]:
    """The mean over the families with its two one-sided bounds. Tasks of one family are not
    independent, so each family counts once."""
    gained: list[Family] = [(fmean(values),) for values in by_family]
    lost: list[Family] = [(-value,) for (value,) in gained]
    lower = Side(gained, difference, ALL_LOST).bound(ALPHA)
    upper = -Side(lost, difference, ALL_LOST).bound(ALPHA)
    return {
        "estimate": fmean(value for (value,) in gained),
        "at_least": lower if math.isfinite(lower) else None,
        "at_most": upper if math.isfinite(upper) else None,
    }


def _notes(one: ArmOfRun, two: ArmOfRun, families: int) -> list[dict[str, str]]:
    """What a reader has to know before the numbers mean something."""
    found = []
    runs = (one.run, two.run)
    if runs[0].journal_sha256 != runs[1].journal_sha256:
        text = "the arms come from two runs, so a change of the computer or the day counts as well"
        found.append(("two-runs", text))
    if runs[0].limits != runs[1].limits:
        found.append(("limits-differ", "the attempts of the two runs had different limits"))
    if (fewest := min(run.repetitions for run in runs)) < MIN_REPETITIONS:
        text = f"each task was tried {_times(fewest)}, and chance alone can make such a difference"
        found.append(("few-repetitions", text))
    if families < MIN_FAMILIES:
        text = f"{families} kinds of tasks are too few for bounds; it takes {MIN_FAMILIES}"
        found.append(("few-families", text))
    walls = {
        item.isolation for arm in (one, two) for item in arm.results if item.isolation is not None
    }
    if NONE in walls:
        text = "judged code ran without a wall and could read the right answers"
        found.append(("no-wall", text))
    if len(walls) > 1:
        found.append(("walls-differ", "the attempts were judged behind different walls"))
    if incidents := sum(item.incident for arm in (one, two) for item in arm.attempts):
        text = f"{incidents} attempts broke off through a fault of ours and are not counted"
        found.append(("incidents", text))
    return [{"code": code, "text": text} for code, text in found]


def _times(count: int) -> str:
    return "once" if count == 1 else f"{count} times"
