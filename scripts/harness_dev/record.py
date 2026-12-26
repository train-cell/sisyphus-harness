"""Write the records of a finished chunk: trace header, evidence ledger and handoff table.

The numbers come from the report of the last full check. Without a complete, clean and passed check
of exactly this code nothing is written.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from gate import gate_report, second_looks

from harness_dev.plan_trace import FOLDER, LEDGER, Evidence, read_traces, table
from harness_dev.repo import DEFAULT_ROOT, CheckError
from harness_dev.results import NO_NETWORK_FILE, RESULT_FILE
from harness_dev.rust_places import left_out_in

HANDOFF = "docs/HANDOFF.md"
START, END = "<!-- table:start -->", "<!-- table:end -->"


def set_header(text: str, values: dict[str, str]) -> str:
    """Set `Key: value` lines below the title; new keys go right after the status line."""
    lines = text.splitlines()
    for key, value in values.items():
        line = f"{key}: {value}"
        places = [n for n, old in enumerate(lines) if old.startswith(f"{key}: ")]
        status = [n for n, old in enumerate(lines) if old.startswith("Status: ")]
        if places:
            lines[places[0]] = line
        elif status:
            lines.insert(status[0] + 1, line)
        else:
            raise CheckError("the trace file has no Status line")
    return "\n".join(lines) + "\n"


def proven_result(root: Path, evidence: Evidence) -> str:
    """What the last full check really found, in words. Raises when it proves nothing."""
    problems = evidence.problems_with_results(final=True)
    if problems:
        raise CheckError("; ".join(problems))
    report = json.loads((root / RESULT_FILE).read_text(encoding="utf-8"))
    if report["ok"] is not True:
        raise CheckError("the last full check failed")
    return in_words(report)


def in_words(report: dict[str, Any]) -> str:
    steps = [item["status"] for item in report["steps"].values()]
    tests = list(report["tests"].values())
    passed, open_steps = steps.count("passed"), steps.count("not-applicable")
    text = f"{count(passed, 'step')} passed, {open_steps} not applicable"
    text += f", {count(tests.count('passed'), 'test')} passed"
    skipped = tests.count("skipped")
    text += f", {skipped} skipped" if skipped else ""
    left_out = left_out_in(item.get("note", "") for item in report["steps"].values())
    return f"{text}; left out: {'; '.join(left_out)}" if left_out else text


def count(number: int, word: str) -> str:
    return f"{number} {word}" if number == 1 else f"{number} {word}s"


def with_row(ledger: str, name: str, cells: list[str]) -> str:
    row = " | ".join(cell.replace("|", "\\|").replace("\n", " ") for cell in cells)
    lines = ledger.rstrip().splitlines()
    kept = [line for line in lines if not line.startswith(f"| {name} |")]
    return "\n".join([*kept, f"| {row} |"]) + "\n"


def record(root: Path, name: str, merge: str, claim: str | None) -> str:
    evidence = Evidence.load(root)
    result = proven_result(root, evidence)
    reports = [RESULT_FILE]
    if name.startswith("gate-"):
        still_open = gate_report(root, name.removeprefix("gate-"))[1]
        if still_open:
            raise CheckError("the gate is open: " + "; ".join(still_open))
        # A gate stands on the run without a network too.
        reports.append(NO_NETWORK_FILE)
    result = "; ".join([result, *second_looks(root, reports)])
    trace, ledger, handoff = (root / item for item in (f"{FOLDER}/{name}.md", LEDGER, HANDOFF))
    before, start, rest = handoff.read_text(encoding="utf-8").partition(START)
    _, end, after = rest.partition(END)
    if not (start and end):
        raise CheckError(f"{HANDOFF} has lost the marks around its table")
    text = set_header(trace.read_text(encoding="utf-8"), {"Status": "done", "Merge": merge})
    claim = claim or evidence.plan.titles.get(name, name)
    cells = [name, claim, "tested-isolated", "`scripts/check.sh --full`", result, merge]
    rows = with_row(ledger.read_text(encoding="utf-8"), name, cells)
    # Everything was read and checked; only now the files change.
    trace.write_text(text, encoding="utf-8")
    ledger.write_text(rows, encoding="utf-8")
    new_table = table(root, evidence.plan)
    handoff.write_text(f"{before}{START}\n{new_table}\n{END}{after}", encoding="utf-8")
    traces = read_traces(root)
    done = sum(item in traces and traces[item].status == "done" for item in evidence.plan.cards)
    return f"done {done}/{len(evidence.plan.cards)}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", help="chunk or gate, for example M1.4 or gate-M1")
    parser.add_argument("--merge", required=True, help="the merge commit")
    parser.add_argument("--claim", help="one short sentence; the title of the chunk by default")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    options = parser.parse_args(argv)
    try:
        print(record(options.root.resolve(), options.name, options.merge, options.claim))
    except (CheckError, OSError, ValueError, KeyError) as error:
        print(f"record: nothing was written: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
