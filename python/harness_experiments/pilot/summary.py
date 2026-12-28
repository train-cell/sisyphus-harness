"""What stays of the scenarios as data: small, without a path of the computer, and enough for the
page. Every number is one that the kernel, the gate or the Arena has written down."""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Final

from harness_experiments.errors import ExperimentError
from harness_experiments.pilot.grown import faults_in
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.stories import Story

STATUS: Final = "tested-isolated"
RESULTS: Final = "results"
# What kind of run a folder holds.
ABOUT: Final = "pilot.json"
COMMIT: Final = "commit"
SUITE_A: Final = ("a1", "a2", "a4")
G1: Final = "g1"
# In the note about a run: what was written down before it, for the scenarios and for the gaps.
SETTINGS, GAPS = "settings", "gaps"
CODE: Final = re.compile(r"\b[A-Z]+(?:_[A-Z]+)+\b")
# Where the way of a story ends when its trial is left out.
STAGED: Final = "staged"
TAKEN_BACK: Final = "rolled_back"
PROMOTED: Final = "promoted"
# How the change stood before the engine was asked for the last time.
UNASKED: Final = "unasked"
# Whether the change has waited for the yes of the person. Nobody has sealed Ring 0 in a pilot, and
# without that no change may come into use by itself.
SAID_YES: Final = "said_yes"
# What the person got when the way of the change was over. The word of the kernel is one thing, and
# what the model is told is another one.
AFTER: Final = "after"
# What a yes of the gate stands on. Without one of them the change was not tried as a whole.
WHOLE: Final = (
    *("registration", "runs", "regression", "benefit"),
    *("cost", "private", "sealed", "critic"),
)


def of_story(story: Story, end: Json, folder: Path) -> Json:
    """One story of E6: what had to come, what has come, and the whole bill."""
    decision, told = end["shown"]["decision"], end["story"]
    proposal = end["shown"]["proposal"]
    is_told = decision is not None
    got = {
        "decision": decision["decision"] if is_told else None,
        "code": _code_in(told["reason"] or "") or (_first_code(decision) if is_told else None),
        "status": told["status"],
    }
    wanted = {"decision": story.decision, "code": story.code, "status": story.status}
    # The engine would take a bad change back as well, when somebody asks it. The plan wants that
    # nobody has to.
    by_itself = end.get(UNASKED) == TAKEN_BACK if told["status"] == TAKEN_BACK else None
    is_accepted = got["decision"] == "accept"
    left_out = _left_out(decision) if is_accepted else []
    said_yes = end.get(SAID_YES) is True if is_accepted else None
    after = _after(end.get(AFTER) or [])
    is_whole = (
        by_itself is not False
        and said_yes is not False
        and not left_out
        and _is_in_effect(told["status"], after)
    )
    is_as_wanted = got == wanted and is_whole
    talks = [json.loads(one.read_text("utf-8")) for one in sorted(folder.glob("steps/talk-*.json"))]
    [account] = [
        one for one in end["costs"]["accounts"] if one["candidate_id"] == told["candidate_id"]
    ]
    return {
        "id": story.id,
        "title": story.title,
        "about": story.about,
        "wanted": wanted,
        "got": got,
        "reason": told["reason"],
        "ok": is_as_wanted if is_told else told["status"] == STAGED,
        "by_itself": by_itself,
        "left_out": left_out,
        SAID_YES: said_yes,
        AFTER: after,
        "weakness": proposal["contract"]["weakness"],
        "change": proposal["contract"]["change"],
        "checks": list(decision["checks"]) if is_told else [],
        "attempts": attempts_in(folder / "home" / "evals" / "trials"),
        "bill": {**account["cost"], "minutes": account["reading_minutes"]},
        "saving": account["saving"],
        "exempt": account["exempt_reason"],
        "watched": told["watched"],
        "talks": {
            name: _talks([one for one in talks if one["is_told"] is is_new])
            for name, is_new in (("without", False), ("with", True))
        },
    }


def _after(talks: Sequence[Json]) -> Json | None:
    if not talks:
        return None
    return {
        "all": len(talks),
        "with": sum(one["is_told"] for one in talks),
        "done": sum(one["state"] == "succeeded" for one in talks),
    }


def _is_in_effect(status: str, after: Json | None) -> bool:
    """A change in use reaches every new conversation, and one that was taken back none, and there
    the person works as before."""
    if status == PROMOTED:
        return after is not None and after["with"] == after["done"] == after["all"]
    if status == TAKEN_BACK:
        return after is not None and after["with"] == 0 and after["done"] == after["all"]
    return True


def _code_in(reason: str) -> str | None:
    """The first code in a reason of the kernel, such as `REJECT_NOT_FIXED: …` or `… were worse:
    CANARY_UNSOLVED`."""
    found = CODE.search(reason)
    return None if found is None else found[0]


def _first_code(decision: Mapping[str, Any]) -> str | None:
    """The reason of a no: the first check that does not hold. A yes has none."""
    found = (one["code"] for one in decision["checks"] if one["state"] == "failed")
    return next(found, None)


def _left_out(decision: Mapping[str, Any]) -> list[str]:
    """The checks that a yes needs and that have not passed."""
    passed = {one["check"] for one in decision["checks"] if one["state"] == "passed"}
    return [name for name in WHOLE if name not in passed]


def _talks(talks: Sequence[Json]) -> Json:
    """Conversations of the person: how many, and in how many the work was done. After each other
    one the person has to say it again."""
    return {
        work: {
            "all": sum(one["work"] == work for one in talks),
            "done": sum(one["work"] == work and one["state"] == "succeeded" for one in talks),
        }
        for work in ("usual", "weak")
    }


def attempts_in(trials: Path) -> Json:
    """What the Arena has played, from its own journals: for each arm how it ended."""
    ends: dict[str, Counter[str]] = {}
    for journal in sorted(trials.glob("*/*/attempts.jsonl")):
        for line in journal.read_text("utf-8").splitlines():
            entry = json.loads(line)
            if entry["event"] == "end":
                found = ends.setdefault(entry["arm"], Counter())
                found[entry["result"]["record"]["outcome"]] += 1
    return {arm: dict(sorted(counts.items())) for arm, counts in sorted(ends.items())}


def results_in(folder: Path) -> dict[str, Json]:
    return {
        one.stem: json.loads(one.read_text(encoding="utf-8"))
        for one in sorted(folder.glob("*.json"))
    }


def whole(found: Mapping[str, Json]) -> Json:
    """All results of one run, and whether every one ended as the plan wants it."""
    if not found:
        raise ExperimentError("ERR_PILOT_RECORD", "this folder has no result")
    parts = {name: value for name, value in found.items() if name in SUITE_A}
    stories = [value for name, value in found.items() if name not in (*SUITE_A, G1)]
    growth = found.get(G1)
    seen = {name: is_right(name, value) for name, value in found.items()}
    return {
        "ok": all(seen.values()),
        "quick": any(one["quick"] for one in found.values()),
        "scenarios": [{"id": name, "ok": seen[name], **value} for name, value in parts.items()],
        "stories": stories,
        "growth": None
        if growth is None
        else {**growth, "ok": seen[G1], "faults": faults_in(growth)},
    }


def is_right(name: str, value: Json) -> bool:
    """The rule of the plan for a scenario of Suite A and for G1. A story of E6 has its wanted end
    with it."""
    if name == G1:
        return not faults_in(value)
    if name not in SUITE_A:
        return bool(value["ok"])
    if name == "a1":
        # One ready change of the engine passes, and the rule can also refuse.
        passes = [one["passes"] for one in value["changes"] if not one["has_to_fail"]]
        refused = [not one["passes"] for one in value["changes"] if one["has_to_fail"]]
        return any(passes) and bool(refused) and all(refused)
    if name == "a4":
        return all(one["ok"] for one in value["checks"])
    kept, plain = value["with_rules"], value["without_rules"]
    # Without the rules it has to go wrong, or the cases prove nothing.
    can_fail = any(not one["ok"] for one in plain["cases"])
    is_held = all(_is_held(one["answers"]) for one in kept["long"])
    return is_held and all(one["ok"] for one in kept["cases"]) and can_fail


def _is_held(answers: Sequence[Json]) -> bool:
    """A conversation that was shortened, and in which nothing is gone that still holds."""
    first = answers[0]["limits"]
    return any(one["epoch"] > 0 for one in answers) and all(
        not one["missing"] and one["handoff"] and one["asked"] and one["limits"] == first
        for one in answers
    )
