"""Write the records of a finished chunk: trace header, evidence ledger and handoff table."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness_dev.plan import load_plan
from harness_dev.plan_trace import read_trace, table
from harness_dev.repo import DEFAULT_ROOT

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
            raise ValueError("the trace file has no Status line")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", help="chunk or gate, for example M1.4 or gate-M1")
    parser.add_argument("--merge", required=True)
    parser.add_argument("--claim")
    parser.add_argument("--result", default="check.sh --full passed")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    options = parser.parse_args(argv)
    root = options.root.resolve()
    path = root / "docs" / "trace" / f"{options.name}.md"
    text = set_header(path.read_text(encoding="utf-8"), {"Status": "done", "Merge": options.merge})
    path.write_text(text, encoding="utf-8")
    plan = load_plan(root / "docs" / "PLAN.md")
    ledger = root / "docs" / "EVIDENCE-LEDGER.md"
    claim = options.claim or plan.titles.get(options.name, options.name)
    command = "`scripts/check.sh --full`"
    cells = (options.name, claim, "tested-isolated", command, options.result, options.merge)
    row = f"| {' | '.join(cells)} |"
    kept = [
        line
        for line in ledger.read_text(encoding="utf-8").rstrip().splitlines()
        if not line.startswith(f"| {options.name} |")
    ]
    ledger.write_text("\n".join([*kept, row]) + "\n", encoding="utf-8")
    handoff = root / "docs" / "HANDOFF.md"
    current = handoff.read_text(encoding="utf-8")
    before, _, rest = current.partition(START)
    _, _, after = rest.partition(END)
    handoff.write_text(f"{before}{START}\n{table(root, plan)}\n{END}{after}", encoding="utf-8")
    done = sum(
        1
        for chunk in plan.cards
        if (root / "docs" / "trace" / f"{chunk}.md").is_file()
        and read_trace(root / "docs" / "trace" / f"{chunk}.md", root).status == "done"
    )
    print(f"done {done}/{len(plan.cards)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
