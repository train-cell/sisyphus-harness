"""The live runs that this page cannot show yet (plan §11.1, §11.6, M8 live gate). Each row is
`pending` with the exact command that the owner runs, the cost to expect and what the owner must do
first. No row is ever counted as passed here (§0.2). A cost that no price table gives stays unknown.
"""

from __future__ import annotations

from dataclasses import dataclass

from harness_eval.report import markdown as md

ARENA = (
    ".venv/bin/python -m harness_eval.arena run --suite evals/dev "
    "--arms-file <owner arms file> --repeat 3 --seed 1 --prices <dated price table> "
    "--out <folder outside the checkout>"
)
DRY_RUN = (
    ".venv/bin/python -m harness_experiments.final live --arms <owner arms file> "
    "--suite evals/dev --prices <dated price table> --budget-usd <budget in dollars> "
    "--repetitions 3 --yes"
)
PRICE_UNKNOWN = (
    "unknown until a dated price table names the model; then `live` gives an upper limit: "
    "token limit times the highest price, per attempt, if no attempt goes over its token limit"
)
NO_COMMAND = "none in the repository yet"


@dataclass(frozen=True)
class LiveRow:
    comparison: str
    command: str
    cost: str
    owner: str


LIVE_ROWS: tuple[LiveRow, ...] = (
    LiveRow(
        "This harness with a model of a provider (§11.1)",
        f"`{DRY_RUN}`, then the command it prints: `{ARENA}`",
        PRICE_UNKNOWN,
        "choose the model and a route its provider permits, give a dated price table, set a "
        "budget, and say yes to `live`",
    ),
    LiveRow(
        "This harness with a local model (§11.1)",
        f"`{DRY_RUN}`, then `{ARENA}`",
        "not billed, and its compute time is not counted in money (H8); not free",
        "start a model server on this computer yourself; a live check may use a server that "
        "already answers without a credential, one request at a time (§19.5)",
    ),
    LiveRow(
        "Reference arms: Codex, Claude Code, Pi, Hermes and Antigravity (§11.1)",
        "`.venv/bin/python -m harness_experiments.final live --arms <owner arms file> "
        "--allow-live <arm> ... --suite evals/dev --prices <dated price table> "
        "--budget-usd <budget in dollars> --repetitions 3 --yes`",
        PRICE_UNKNOWN,
        "for each arm: its program, its terms and the day they were read in `permitted_route`, "
        "and `--allow-live` for it",
    ),
    LiveRow(
        "E1 to E5 with a real model (M2.8 live gate)",
        NO_COMMAND + ": the experiments play their models from recordings",
        "unknown: no real-model variant exists",
        "a real-model variant of the experiments, which a later chunk writes",
    ),
    LiveRow(
        "E6 with a real model (M4.8 live gate)",
        NO_COMMAND + ": E6 is not run yet",
        "unknown",
        "wait for M4.8",
    ),
    LiveRow(
        "Suites A, B and G with a real model (M4.8, M5.5, M5.6)",
        NO_COMMAND + ": the suites are not run yet",
        "unknown",
        "wait for their chunks",
    ),
    LiveRow(
        "Sealed confirmation for one chosen candidate (H11 item 5)",
        "outside the checkout; the owner runs it once, on fresh cases",
        "unknown until the owner names the arms and the prices",
        "choose the one candidate, keep the sealed cases outside the checkout, and run once",
    ),
    LiveRow(
        "Clean second machine (§1.3 portable test, M8 live gate)",
        "the demo of the README on a clean profile, with the network blocked",
        "no model: nothing is paid",
        "give a second computer and a clean profile",
    ),
)


def live_table() -> str:
    columns = ("Live run", "State", "Exact command", "Cost to expect", "What the owner does first")
    rows = [(row.comparison, "pending", row.command, row.cost, row.owner) for row in LIVE_ROWS]
    return md.table(columns, rows)
