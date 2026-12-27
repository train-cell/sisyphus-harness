"""A result of G1 as a whole run stores it, made by hand. Every number in it is an example."""

from __future__ import annotations

from harness_evolve.grow.words import LOOKED
from harness_experiments.pilot.gaps import load_gaps
from harness_experiments.pilot.person import Json

CHECKS = ("ring0", "contracts", "negative", "runs", "regression", "benefit", "critic")


def _check(name: str, state: str = "passed", code: str = "PASS") -> Json:
    text = {"passed": "καλά", "failed": "a protected task is solved less often"}.get(state, "όχι")
    return {"check": name, "state": state, "code": code, "text": text}


def _made(harmed: bool) -> Json:
    """What a pack has that the kernel knows."""
    rejected = [_check("regression", "failed", "REJECT_PROTECTED_CASE"), _check("critic", "open")]
    solved = {"task": "ts-one", "with": [4, 4], "without": [4, 4]}
    lost = {"task": "none-limits", "with": [0 if harmed else 4, 4], "without": [4, 4]}
    return {
        "reason": "a protected task is solved less often" if harmed else None,
        "decision": "reject" if harmed else "accept",
        "kit": {"checks_passed": 14, "checks_total": 14, "negative_refused": 12,
                "negative_total": 12},
        "rights": [{"permission": "process_exec", "scopes": ["entry.mjs"]}],
        "price": 210,
        "weakness": "Σε 3 ανεξάρτητες δουλειές έλειπε ένα εργαλείο.",
        "change": "Ένα νέο εργαλείο.",
        "undo": ["Βάλε στην άκρη το εργαλείο"],
        "examples": 12,
        "checks": rejected if harmed else [_check(name) for name in CHECKS],
        "attempts": {"baseline": {"failed": 36, "solved": 144}, "candidate": {"solved": 180}},
        "protected": [lost, solved],
        "bill": {"tokens": 980_000, "cost_usd": 0, "is_cost_known": True, "minutes": 2},
        "card": "Ένα νέο εργαλείο περιμένει το ναι σου.",
        "new_run": {"is_offered": False, "is_answered": False, "said": "ERR_TOOL_UNKNOWN"},
    }  # fmt: skip


def _case(number: int) -> Json:
    return {
        "id": f"n-{number}" if number <= 10 else f"ours-{number}",
        "by": "the model" if number <= 10 else "us",
        "input": f'{{"tool": {number}}} | more',
        "refuse": "ERR_TOOL",
        "without": "tool",
        "then": {"answers": {"result": 1}} if number % 2 else {"refuses": "ERR_ARGS"},
    }


def a_growth() -> Json:
    packs = []
    for gap in load_gaps().all:
        end = {"status": gap.status, "code": gap.code}
        pack: Json = {
            **{name: getattr(gap, name) for name in ("id", "title", "about", "tool", "because")},
            "tasks": 3,
            "steps": [LOOKED[1]],
            "wanted": end,
            "got": dict(end),
        }
        if gap.status == "not_made":
            pack |= {"reason": f"wanted are {gap.because}", "attempts": {}}
        else:
            pack |= _made(harmed=gap.status == "rejected")
        packs.append(pack)
    return {
        "id": "g1",
        "writer": {"model": {"model_id": "careful-writer"}, "level": 2},
        "packs": packs,
        "tests": {
            "wrong_programs": {"tool": 3, "shape": 2},
            "cases": [_case(number) for number in range(1, 13)],
        },
        "changes": 2,
        "in_use": [],
        "ok": True,
        "quick": False,
        "seconds": 9_000,
        "day": "2026-12-27",
    }
