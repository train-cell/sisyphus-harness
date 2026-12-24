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


def speed_section(speed: Mapping[str, Any] | None) -> str:
    if speed is None:
        return (
            "**Not run yet.** The local speed is measured by `scripts/bench_local.sh --json` on "
            "a quiet computer, after `cargo build --release --offline -p harness-kernel -p "
            "harness-codeidx`. Its output is stored as `evals/experiments/final/speed.json`."
        )
    check_speed(speed)
    machine = speed["machine"]
    head = (
        f"Machine: {machine['processor']}, {machine['cores']} cores, {machine['memory_gb']} GB, "
        f"{machine['system']}, Node {machine['node']}; load before the run "
        f"{machine['load_before']}."
    )
    if machine["load_before"] >= machine["cores"]:
        head += (
            f" That load is at least the {machine['cores']} cores: the computer was busy, and the "
            "misses below may come from that. A run on a quiet computer is still to be made."
        )
    method = (
        f"Method: `scripts/bench_local.sh --json`, a release kernel in a temporary folder, no "
        f"model, no account and no network. {number_text(speed['starts'])} starts, "
        f"{number_text(speed['turns'])} turns and {number_text(speed['checks'])} checks. A miss is "
        "shown here and does not fail the script (§7.8)."
    )
    columns = ("Part", "Target", "p50", "p95", "Within the budget")
    rows = [
        (
            str(line["name"]),
            str(line["target"]),
            _value(line["p50"], line["unit"]),
            _value(line["p95"], line["unit"]),
            "yes" if line["held"] is True else "no, a miss",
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
            "**Not run yet.** Run `node packages/tools/src/prompt-budget-cli.ts > "
            "evals/experiments/final/prompt-size.txt`; the page reads the numbers from that file."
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
        within = (
            md.UNKNOWN if limit is None else ("yes" if int(found["tokens"]) <= int(limit) else "no")
        )
        rows.append(
            (found["name"].strip(), found["tokens"], md.UNKNOWN if limit is None else limit, within)
        )
    head = f"Method: {method}."
    columns = ("Part", "Tokens", "Limit", "Within the limit")
    return f"{head}\n\n{md.table(columns, rows)}"
