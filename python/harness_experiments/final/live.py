"""`live`: a dry run of the comparison with real models (plan §11.1, §8.6, §19.5, card M8.4).

It starts nothing. It reads the arms file, checks the terms of each arm with the gate of the Arena,
shows each step, estimates the most the run can cost and stops at the budget. Only after the owner's
last yes (`--yes`) does it print the command of the Arena, which the owner runs. No code path here
starts an arm, a model, a program or a network connection.

The upper limit assumes that no attempt uses more than its token limit. The Arena judges the limit
only after each attempt, so an attempt above it is still billed (docs/guides/ARENA.md, Tokens).
"""

from __future__ import annotations

import math
import os
import shlex
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.gate import check_gate
from harness_eval.arena.limits import limits_of, load_limits, with_limits
from harness_eval.arena.task import Suite, load_suite
from harness_eval.usage import UsageError, load_prices
from harness_eval.usage.prices import Price, PriceTable

from harness_experiments.final.errors import FinalError

PER_MILLION = 1_000_000
ARENA = "harness_eval.arena"


@dataclass(frozen=True)
class Options:
    arms: Path
    suite: Path
    prices: Path
    budget_usd: float
    repetitions: int
    out: Path
    allow_live: frozenset[str] = frozenset()
    limits: Path | None = None
    seed: int = 1
    yes: bool = False


@dataclass(frozen=True)
class Plan:
    """What the dry run found: each step in words, the upper limit, and the command only when the
    owner has said yes. Without the yes the steps are shown and nothing else."""

    steps: tuple[str, ...]
    upper_usd: float
    command: str | None


def check_options(options: Options) -> None:
    """The owner's values must be sound before anything is read."""
    if not math.isfinite(options.budget_usd) or options.budget_usd <= 0:
        raise FinalError("ERR_LIVE_BUDGET", "the budget is a positive number of dollars")
    if options.repetitions < 1:
        raise FinalError("ERR_LIVE_REPETITIONS", "the repetitions are at least 1")


def plan(options: Options) -> Plan:
    """The steps of the dry run. Every refusal is a FinalError, the Arena's own errors pass as they
    are, and nothing is started."""
    check_options(options)
    steps: list[str] = []
    arms = load_arms(options.arms)
    steps.append(f"1. read the arms file: {len(arms)} arms")
    _known(options.allow_live, arms)
    check_gate(arms, options.allow_live, os.environ.get("PATH", ""))
    steps.append("2. check the terms of each arm (permitted_route): " + _terms(arms, options))
    suite = load_suite(options.suite)
    if options.limits is not None:
        suite = with_limits(suite, load_limits(options.limits))
    limits = limits_of(suite)
    steps.append(f"3. read the suite: {len(suite.tasks)} tasks, each with its token limit")
    attempts = len(arms) * len(suite.tasks) * options.repetitions
    steps.append(
        f"4. attempts of the run: {len(arms)} arms x {len(suite.tasks)} tasks "
        f"x {options.repetitions} repetitions = {attempts}"
    )
    prices = _prices(options.prices)
    total, lines = _upper(arms, suite, limits, prices, options.repetitions)
    steps.append("5. upper limit of the money, per arm:")
    steps.extend(f"   {line}" for line in lines)
    steps.append(f"   together: ${total:.4f}, against a budget of ${options.budget_usd:.4f}")
    steps.append(
        "   the upper limit holds only while no attempt uses more than its token limit: the Arena "
        "judges the limit after each attempt, so an attempt over it is still billed"
    )
    if total > options.budget_usd:
        raise FinalError(
            "ERR_LIVE_OVER_BUDGET",
            f"the upper limit ${total:.4f} is above the budget ${options.budget_usd:.4f}",
        )
    steps.append("6. the budget holds")
    if not options.yes:
        steps.append("7. not confirmed: nothing is started; the command comes with --yes")
        return Plan(tuple(steps), total, None)
    steps.append(
        "7. the owner runs this command; `live` has not started it. The Arena labels the run "
        "with its default purpose (baseline): add --purpose and --experiment-id for an experiment"
    )
    return Plan(tuple(steps), total, _command(options))


def _known(allowed: frozenset[str], arms: Sequence[Arm]) -> None:
    names = {arm.name for arm in arms}
    unknown = sorted(allowed - names)
    if unknown:
        raise FinalError("ERR_LIVE_ALLOW_UNKNOWN", f"--allow-live names no arm: {unknown[0]}")


def _terms(arms: Sequence[Arm], options: Options) -> str:
    parts = []
    for arm in arms:
        if arm.foreign:
            route = arm.permitted_route
            where = (
                "no route" if route is None else f"terms {route.terms_url}, read {route.read_on}"
            )
            parts.append(f"{arm.name}: another agent's program, allowed by --allow-live, {where}")
        else:
            parts.append(f"{arm.name}: own program" + (", local" if arm.local else ""))
    return "; ".join(parts)


def _prices(path: Path) -> PriceTable:
    try:
        return load_prices(path)
    except UsageError as error:
        raise FinalError(error.code, error.message) from error


def _upper(
    arms: Sequence[Arm],
    suite: Suite,
    limits: dict[str, dict[str, int]],
    prices: PriceTable,
    repetitions: int,
) -> tuple[float, list[str]]:
    """The most each arm can cost. A price that the table does not give makes the cost unknown,
    and then the run does not start (plan §11.3: unknown cost stays unknown)."""
    total = 0.0
    lines: list[str] = []
    tasks = [task.spec.id for task in suite.tasks]
    for arm in arms:
        if arm.local:
            lines.append(f"{arm.name}: not billed (local); its compute is not counted in money")
            continue
        price = prices.prices.get(arm.model_id)
        if price is None:
            raise FinalError(
                "ERR_LIVE_COST_UNKNOWN",
                f"arm {arm.name}: the price table names no price for {arm.model_id}",
            )
        rate = _highest_rate(price)
        money = sum(limits[task]["token_limit"] for task in tasks) * rate * repetitions
        total += money
        lines.append(f"{arm.name} ({arm.model_id}): ${money:.4f}")
    return total, lines


def _highest_rate(price: Price) -> float:
    """Dollars per token at the highest rate of the model, so that the limit is an upper one."""
    rates = [price.input_per_mtok, price.cached_per_mtok, price.output_per_mtok]
    write = price.cache_write_per_mtok
    if isinstance(write, Mapping):
        rates += list(write.values())
    elif write is not None:
        rates.append(write)
    return max(rates) / PER_MILLION


def _command(options: Options) -> str:
    words = arena_words(
        suite=str(options.suite),
        arms=str(options.arms),
        repetitions=str(options.repetitions),
        seed=str(options.seed),
        prices=str(options.prices),
        out=str(options.out),
    )
    if options.limits is not None:
        words += ["--limits", str(options.limits)]
    for name in sorted(options.allow_live):
        words += ["--allow-live", name]
    return shlex.join(words)


def arena_words(
    *, suite: str, arms: str, repetitions: str, seed: str, prices: str, out: str
) -> list[str]:
    """The command of the Arena. The page shows it with places to fill in, and `live` with the
    values of the owner, so the two cannot drift apart."""
    return [
        *(".venv/bin/python", "-m", ARENA, "run"),
        *("--suite", suite),
        *("--arms-file", arms),
        *("--repeat", repetitions),
        *("--seed", seed),
        *("--prices", prices),
        *("--out", out),
    ]


def live_words(
    *, suite: str, arms: str, repetitions: str, prices: str, budget: str, out: str
) -> list[str]:
    """The dry run itself, with every option that it asks for."""
    return [
        *(".venv/bin/python", "-m", "harness_experiments.final", "live"),
        *("--arms", arms),
        *("--suite", suite),
        *("--prices", prices),
        *("--budget-usd", budget),
        *("--repetitions", repetitions),
        *("--out", out),
        "--yes",
    ]
