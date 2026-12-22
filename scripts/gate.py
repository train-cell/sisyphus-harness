#!/usr/bin/env python3
"""Show and check one build gate of the plan (§18): `scripts/gate.py M0`.

Every clause of the gate, every scenario and every further check of the milestone is printed with
the tests that prove it and their outcome in the last full check. It exits 0 only when all chunks
of the milestone are done and every clause is proven.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev import plan_trace
from harness_dev.plan import load_plan
from harness_dev.repo import DEFAULT_ROOT, CheckError, code_tree


def gate_report(root: Path, milestone: str) -> tuple[list[str], list[str]]:
    plan = load_plan(root / "docs" / "PLAN.md")
    results = plan_trace.Results.load(root / ".cache" / "check" / "last-full.json")
    path = root / "docs" / "trace" / f"gate-{milestone}.md"
    if not path.is_file():
        return [], [f"docs/trace/gate-{milestone}.md is missing"]
    trace = plan_trace.read_trace(path, root)
    problems = list(trace.problems)
    lines: list[str] = []
    if results is None:
        return lines, ["there is no result of a full check; run scripts/check.sh --full"]
    if results.code_tree != code_tree(root):
        problems.append("the last full check ran on other code; run scripts/check.sh --full")
    for chunk in (name for name in plan.cards if name.startswith(milestone + ".")):
        card = root / "docs" / "trace" / f"{chunk}.md"
        state = plan_trace.read_trace(card, root).status if card.is_file() else "missing"
        lines.append(f"chunk {chunk}: {state}")
        if state != "done":
            problems.append(f"{chunk} is {state}, not done")
    for row in trace.rows:
        found = plan_trace.check_row(row, root, plan, results)
        problems += found
        state = (
            "FAIL" if found else "LIVE" if row.values["Result"].startswith("pending") else "PASS"
        )
        anchors = ", ".join(row.covers)
        lines.append(f"{state}  {anchors}: {row.values['Requirement']}")
        lines += [f"        {name}" for name in row.names("Test")]
    wanted = [f"S:{name}" for name, owner in plan.scenario_milestone.items() if owner == milestone]
    anchors_wanted = [*plan.anchors_with(f"G:{milestone}#"), *wanted]
    problems += plan_trace.uncovered(anchors_wanted, trace.rows, plan)
    return lines, sorted(set(problems))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("milestone")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    options = parser.parse_args(argv)
    if not re.fullmatch(r"M[0-8]", options.milestone):
        print("gate: the milestone must be M0 to M8", file=sys.stderr)
        return 2
    try:
        lines, problems = gate_report(options.root.resolve(), options.milestone)
    except (CheckError, OSError, ValueError, KeyError) as error:
        print(f"gate: could not run: {error}", file=sys.stderr)
        return 2
    print("\n".join(lines))
    for problem in problems:
        print(f"open: {problem}")
    print(f"build gate {options.milestone}: {'open' if problems else 'passed'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
