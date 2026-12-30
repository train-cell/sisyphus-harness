"""The live runs that this page cannot show yet (plan §11.1, §11.6, M8 live gate). Each row is
`pending` with the exact command that the owner runs, the cost to expect and what the owner must do
first. No row is ever counted as passed here (§0.2). A cost that no price table gives stays unknown.
"""

from __future__ import annotations

from dataclasses import dataclass

from harness_eval.report import markdown as md

from harness_experiments.final.live import arena_words, live_words
from harness_experiments.final.pilots import Pilot

SUITE, REPETITIONS, SEED = "evals/dev", "3", "1"
ARMS_FILE, PRICES = "<your arms file>", "<dated price table>"
BUDGET, OUT = "<budget in dollars>", "<a new folder outside the checkout>"
DRY_RUN = " ".join(
    live_words(
        suite=SUITE, arms=ARMS_FILE, repetitions=REPETITIONS, prices=PRICES, budget=BUDGET, out=OUT
    )
)
ARENA = " ".join(
    arena_words(
        suite=SUITE, arms=ARMS_FILE, repetitions=REPETITIONS, seed=SEED, prices=PRICES, out=OUT
    )
)
EXPERIMENT = (
    f".venv/bin/python -m harness_experiments run e1 --model <provider/model> --max-cost {BUDGET} "
    f"--out {OUT}"
)
PRICE_UNKNOWN = (
    "unknown until a dated price table names the model. Then `live` says the most it can be: the "
    "token limit of each attempt at the highest price"
)
NO_COMMAND = "none in the repository yet"
THE_ARM = (
    "write the entries `ours` and `ours-all-off` and the folder with their settings "
    '(docs/guides/ARENA.md, "This harness as an arm")'
)


@dataclass(frozen=True)
class LiveRow:
    comparison: str
    command: str
    cost: str
    owner: str


LIVE_ROWS: tuple[LiveRow, ...] = (
    LiveRow(
        "This harness with a model of a provider (§11.1)",
        f"`{DRY_RUN}`, and then the command that it prints: `{ARENA}`",
        PRICE_UNKNOWN,
        "choose the model and a route that its provider permits, store its key, "
        f"{THE_ARM}, write a dated price table and set a budget",
    ),
    LiveRow(
        "This harness with a local model (§11.1)",
        "the same two commands. The entry of the arm says `local`",
        "no money. The time of the computer is not counted, and it is not free",
        f"start a model server on this computer, and {THE_ARM}",
    ),
    LiveRow(
        "Reference arms: Codex, Claude Code, Pi, Hermes and Antigravity (§11.1)",
        "the same two commands, with `--allow-live <arm>` for each of these arms",
        PRICE_UNKNOWN,
        "for each arm: install its program, read its terms, and write their address, the day and "
        "what they allow into `permitted_route`",
    ),
    LiveRow(
        "E1 to E5 with a real model (M2.8 live gate)",
        f"`{EXPERIMENT}`, and the same for `e2` to `e5`",
        "it says before it begins how many calls, tokens and dollars it can be at most, and stops "
        "at the budget. A model of this computer costs no money, and its budget is in tokens and "
        "minutes",
        "set up the model with its price, choose the budget, and say yes at a terminal. `e3` takes "
        "a small model beside it (evals/experiments/README.md)",
    ),
    LiveRow(
        "E6 with a real model (M4.8 live gate)",
        f"{NO_COMMAND} for a whole story. One change is tried with `.venv/bin/python -m "
        "harness_evolve prove` (docs/guides/PROMOTION.md)",
        "{trial}",
        "switch on `evolve.propose`, and name the arm that asks the model",
    ),
    LiveRow(
        "The scenarios of §11.5 with a real model",
        f"{NO_COMMAND}: they play their models",
        "unknown",
        "nothing yet",
    ),
    LiveRow(
        "Sealed confirmation of one chosen candidate (H11)",
        "outside the checkout: the owner runs it once, on fresh cases",
        "unknown until the arms and the prices are named",
        "choose the one candidate, and keep the sealed cases outside the checkout",
    ),
    LiveRow(
        "Clean second computer (§1.3, M8 live gate)",
        "the demo of the README on a clean profile, with the network blocked",
        "no model, so nothing is paid",
        "find a second computer with a clean profile",
    ),
)


def live_table(e6: Pilot | None) -> str:
    columns = ("Live run", "State", "Exact command", "Cost to expect", "What the owner does first")
    rows = [
        (row.comparison, "pending", row.command, row.cost.format(trial=_trial(e6)), row.owner)
        for row in LIVE_ROWS
    ]
    return md.table(columns, rows)


def _trial(e6: Pilot | None) -> str:
    """What the trials of E6 used, so that the owner sees the size before the price."""
    if e6 is None:
        return "unknown"
    used = [int(part["bill"]["tokens"]) for part in e6.trials().values()]
    return (
        f"the trials of the played models used {md.amount(min(used))} to {md.amount(max(used))} "
        "tokens each. In money unknown"
    )
