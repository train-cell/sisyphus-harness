#!/usr/bin/env python3.12
"""Show and check one build gate of the plan (§18): `scripts/gate.py M0`.

Every clause of the gate, every scenario and every further check of the milestone (Appendix H14) is
printed with the tests that prove it. It exits 0 only when all chunks of the milestone are done and
proven, every clause is proven, and the last full check passed on exactly this committed code.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev import plan_trace
from harness_dev.plan_trace import Evidence, Row
from harness_dev.repo import DEFAULT_ROOT, CheckError


def gate_report(root: Path, milestone: str) -> tuple[list[str], list[str]]:
    """Lines to show, and what is still open. The gate has passed when nothing is open."""
    evidence = Evidence.load(root)
    plan = evidence.plan
    name = f"gate-{milestone}"
    traces = plan_trace.read_traces(root)
    # All finished chunks are checked again: a gate stands on the whole code, not on one file.
    problems = evidence.problems_with_results(final=True) + plan_trace.verify(root, False, None)[0]
    lines: list[str] = []
    for chunk in (item for item in plan.cards if item.startswith(milestone + ".")):
        state = traces[chunk].status if chunk in traces else "missing"
        lines.append(f"chunk {chunk}: {state}")
        if state != "done":
            problems.append(f"{chunk} is {state}, not done")
    if name not in traces:
        return lines, sorted({*problems, f"{plan_trace.FOLDER}/{name}.md is missing"})
    own = traces[name]
    problems += plan_trace.check_trace(own, evidence)
    done = {item for item, trace in traces.items() if trace.status == "done"}
    passed = {item.removeprefix("gate-") for item in done if item.startswith("gate-")}
    wanted = plan.anchors_of_gate(milestone, passed)
    # A further check of H14 may be proven by a chunk; it does not have to be repeated here.
    helpful = [
        row
        for item in sorted(done - {name})
        for row in traces[item].rows
        if set(row.covers) & set(wanted)
    ]
    for row in [*own.rows, *helpful]:
        lines += describe(row, evidence)
    problems += plan_trace.uncovered(wanted, [*own.rows, *helpful], plan)
    return lines, sorted(set(problems))


def describe(row: Row, evidence: Evidence) -> list[str]:
    state = "FAIL" if evidence.check_row(row) else "LIVE" if row.is_live else "PASS"
    head = f"{state}  {', '.join(row.covers)}: {row.values['Requirement']}"
    return [head, *(f"        {name}" for name in row.names("Test"))]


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
        print(f"gate: could not run: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    print("\n".join(lines))
    for problem in problems:
        print(f"open: {problem}")
    print(f"build gate {options.milestone}: {'open' if problems else 'passed'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
