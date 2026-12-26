"""The local speed of the harness (plan §7.8) and the size of its prompt (plan §4 rule 3, §7.2).

Both are read from what their commands wrote. A number that the file does not hold is not made up:
the page says unknown. The speed file is the output of `scripts/bench_local.sh --json`; the prompt
file is the output of `node packages/tools/src/prompt-budget-cli.ts`.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from harness_eval.report import markdown as md

from harness_experiments.final.accounting import number_text
from harness_experiments.final.errors import FinalError

SPEED_COMMANDS = (
    "cargo build --release --offline -p harness-kernel -p harness-codeidx",
    "scripts/bench_local.sh --json > evals/experiments/final/speed.json",
)
PROMPT_COMMAND = (
    "node packages/tools/src/prompt-budget-cli.ts > evals/experiments/final/prompt-size.txt"
)
PROMPT_LINE = re.compile(r"^(?P<name>.*?)\s+(?P<tokens>\d+)(?: of (?P<limit>\d+))?$")
SPEED_KEYS = ("machine", "lines", "starts", "turns", "checks")
MACHINE_KEYS = ("processor", "cores", "memory_gb", "system", "node", "load_before")


def check_speed(value: Mapping[str, Any]) -> None:
    """The file of `bench_local.sh --json` must hold what the page shows; nothing else is read."""
    if any(key not in value for key in SPEED_KEYS):
        raise FinalError("ERR_FINAL_SPEED", "the speed file misses one of " + ", ".join(SPEED_KEYS))
    machine = value["machine"]
    if not isinstance(machine, dict) or any(key not in machine for key in MACHINE_KEYS):
        raise FinalError("ERR_FINAL_SPEED", "the speed file has no machine with its fields")
    if not isinstance(value["lines"], list) or not value["lines"]:
        raise FinalError("ERR_FINAL_SPEED", "the speed file has no measured line")


def _is_busy(machine: Mapping[str, Any]) -> bool:
    """From half of its cores on, other work can slow down what is measured."""
    return bool(2 * machine["load_before"] >= machine["cores"])


def speed_state(speed: Mapping[str, Any]) -> str:
    """In one line: how many parts miss their budget, and whether the computer was free."""
    check_speed(speed)
    missed = sum(line["held"] is not True for line in speed["lines"])
    where = "a busy computer" if _is_busy(speed["machine"]) else "a quiet computer"
    return f"measured on {where}; {missed} of {len(speed['lines'])} parts miss their budget"


def speed_section(speed: Mapping[str, Any] | None) -> str:
    if speed is None:
        return (
            "**Not run yet.** On a quiet computer, one after the other: "
            f"{', '.join(f'`{command}`' for command in SPEED_COMMANDS)}."
        )
    check_speed(speed)
    machine = speed["machine"]
    head = (
        f"Machine: {machine['processor']}, {machine['cores']} cores, {machine['memory_gb']} GB, "
        f"{machine['system']}, Node {machine['node']}; load before the run "
        f"{machine['load_before']}."
    )
    if _is_busy(machine):
        head += (
            " **The computer was busy**, and the misses below may come from that. A run on a "
            "quiet computer is still to be made."
        )
    method = (
        f"Method: `scripts/bench_local.sh --json`, a release kernel in a temporary folder, no "
        f"model, no account and no network. {number_text(speed['starts'])} starts, "
        f"{number_text(speed['turns'])} turns and {number_text(speed['checks'])} permission "
        "checks. p50 is the middle one, and p95 is slower than 95 of 100. A miss is shown here "
        "and does not fail the script."
    )
    columns = ("Part", "Target", "p50", "p95", "Within the budget")
    rows = [
        (
            str(line["name"]),
            str(line["target"]),
            _value(line["p50"], line["unit"]),
            _value(line["p95"], line["unit"]),
            "yes" if line["held"] is True else "**no, a miss**",
        )
        for line in speed["lines"]
    ]
    return f"{head}\n\n{method}\n\n{md.table(columns, rows)}"


def _value(value: Any, unit: Any) -> str:
    if not isinstance(value, (int, float)):
        return md.UNKNOWN
    return f"{value:.1f} {unit}" if unit == "ms" else f"{value} {unit}"


def prompt_section(text: str | None) -> str:
    if text is None:
        return (
            f"**Not run yet.** Run `{PROMPT_COMMAND}`; the page reads the numbers from that file."
        )
    lines = [line.rstrip() for line in text.splitlines() if line.strip()]
    if not lines or not lines[0].startswith("tokens, "):
        raise FinalError("ERR_FINAL_PROMPT", "the prompt file does not start with its method")
    method = lines[0][len("tokens, ") :]
    rows: list[tuple[str, str, str, str]] = []
    for line in lines[1:]:
        found = PROMPT_LINE.match(line)
        if found is None:
            raise FinalError("ERR_FINAL_PROMPT", f"a line has no token count: {line!r}")
        limit = found.group("limit")
        # A single part has no limit of its own. It counts in the line of the sum.
        within = "" if limit is None else "yes" if int(found["tokens"]) <= int(limit) else "**no**"
        rows.append((found["name"].strip(), found["tokens"], limit or "in the sum", within))
    head = f"The tokens are {method}. The lines without a limit are the parts of the first sum."
    columns = ("Part", "Tokens", "Limit", "Within the limit")
    return f"{head}\n\n{md.table(columns, rows)}"
