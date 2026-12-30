"""What the words of a plugin have cost in the prompts of the window (plan §10.5, §10.7).

The account counts the tokens of a plugin once for each task that had it at hand. Here they are paid
to the model that did the task, at the price that the person has written down for what it reads
(`models prices`, `models add`). When several models did one task, each gets its own price for its
own part. Money stands beside the tokens and decides nothing. As soon as one price is not known the
sum is not known either: it is never 0, and never the part of it that somebody knows.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterator, Mapping
from datetime import datetime, timedelta
from functools import cached_property
from pathlib import Path
from typing import Any, Final

from harness_memory.curator.shelf import pages
from harness_protocol.client import KernelClient
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_evolve.clock import utc_text
from harness_evolve.observe.observer import REAL_WORK, recent

Json = dict[str, Any]
# The models of the person (`packages/cli/src/models/settings.ts`).
MODELS: Final = "config/models.json"
# A task can wait for a person for days, so its first run is older than its end.
BEFORE: Final = timedelta(days=14)
RUNS: Final = 500
# The setup of a run is among its first events, and what it used among its last.
FIRST, LAST = 20, 5
# What a part has added to the prompt of a run. None: nobody has measured it.
Parts = Mapping[str, int | None]


class Money:
    """The work of the window with its prices. Nothing is asked before somebody wants a sum, and
    without a price nothing at all."""

    def __init__(self, system: KernelClient, app_home: Path, since: datetime) -> None:
        self._system = system
        self._since = since
        self._prices = prices_in(app_home)

    def of(self, organ_id: str, tokens: int | None, tasks: int) -> float | None:
        """Dollars for this plugin. `tokens`: what it adds to a prompt where nobody has measured it.
        `tasks`: how many the kernel has counted. When they are not the ones that were read here,
        for example because there are too many for one answer, nobody knows the sum."""
        if not self._prices:
            return None
        seen, shares = self._work.get(organ_id, (0, []))
        if seen != tasks:
            return None
        paid = 0.0
        for model, measured in shares:
            price = self._prices.get(model)
            added = tokens if measured is None else measured
            if price is None or added is None:
                return None
            paid += added * price
        return paid / 1_000_000

    @cached_property
    def _work(self) -> dict[str, tuple[int, list[tuple[str, int | None]]]]:
        """For each part its tasks, and each payment for it: the model, and the measured tokens."""
        tasks: dict[str, int] = defaultdict(int)
        shares: dict[str, list[tuple[str, int | None]]] = defaultdict(list)
        for kind in ("task_done", "task_fail"):
            for event in recent(self._system, kind, utc_text(self._since))[0]:
                facts = event["metadata"]
                said = facts.get("organs") if isinstance(facts, dict) else None
                if event["origin_id"] not in REAL_WORK or not isinstance(said, dict):
                    continue
                parts = _parts_in(said.get("used"), said.get("offered"))
                for part_id in parts:
                    tasks[part_id] += 1
                for model, own in self._paid_in(event, parts):
                    for part_id, measured in own.items():
                        if part_id in parts:
                            shares[part_id].append((model, measured))
        return {part_id: (count, shares[part_id]) for part_id, count in tasks.items()}

    def _paid_in(self, event: Json, parts: Parts) -> Iterator[tuple[str, Parts]]:
        """Each model that worked on the task, with the parts that were in its prompt."""
        last = f"{event['provider_id']}/{event['model_id']}"
        task_id = event["metadata"].get("task_id")
        runs = [] if task_id is None else self._runs_of(str(task_id))
        if len(runs) <= 1:
            chosen = self._chosen.get(str(task_id), [])
            # The record of the task has the model that was asked last, and that is the only one.
            for model in chosen if len(chosen) > 1 else [last]:
                yield model, parts
            return
        for run_id in runs:
            named, own = self._said_by(run_id)
            for model in self._chosen.get(run_id) or [named]:
                yield model, own

    def _runs_of(self, first: str) -> list[str]:
        """The runs of a task: those that took it over, and all helpers, as the kernel joins them
        (`crates/harness-ledger/src/used.rs`)."""
        found = [first]
        for run_id in found:
            found += [one for one in self._below.get(run_id, []) if one not in found]
        return found

    def _said_by(self, run_id: str) -> tuple[str, Parts]:
        """The model of a run, and the parts of which it has said that they were in its prompt. One
        that has said nothing is not in the count of the tokens either."""
        ask: Json = {"run_id": run_id, "after_seq": 0, "limit": FIRST}
        page = self._system.call("run.events", ask)
        model = ""
        for event in page["events"]:
            if event["payload"].get("phase") == "setup":
                model = str(event["payload"].get("model"))
        ask["after_seq"] = max(0, page["head_seq"] - LAST)
        for event in reversed(self._system.call("run.events", ask)["events"]):
            if event["payload"].get("phase") == "used":
                said = event["payload"]["used"]
                return model, _parts_in(said["parts"], said["offered"])
        return model, {}

    @cached_property
    def _below(self) -> dict[str, list[str]]:
        below: dict[str, list[str]] = defaultdict(list)
        ask: Json = {"since": utc_text(self._since - BEFORE), "limit": RUNS}
        while True:
            page = self._system.call("run.list", ask)
            for run in page["runs"]:
                if run["parent_run_id"] is not None:
                    below[run["parent_run_id"]].append(run["run_id"])
            if page["next_cursor"] is None:
                return below
            ask["cursor"] = page["next_cursor"]

    @cached_property
    def _chosen(self) -> dict[str, list[str]]:
        """The models that were chosen for each run, each once. A run that goes on after a stop can
        do that with another one."""
        chosen: dict[str, list[str]] = defaultdict(list)
        until = utc_text(self._since - BEFORE)
        for one in pages(self._system, "route.list"):
            if one["decided_utc"] < until:
                break
            decision = one["decision"]
            for way in decision["eligible"]:
                model = f"{way['provider_id']}/{way['model_id']}"
                known = chosen[decision["run_id"]]
                if way["route_id"] == decision["selected"] and model not in known:
                    known.append(model)
        return chosen


def prices_in(app_home: Path) -> dict[str, float]:
    """Dollars for a million tokens that a model reads, by `provider/model`. The program says what
    is wrong with a file that does not read. Here there are only no prices then."""
    found: dict[str, float] = {}
    try:
        told: Any = parse_strict((app_home / MODELS).read_text(encoding="utf-8"))
        for provider in told["providers"]:
            for model in provider["models"]:
                price: Any = (model.get("price") or {}).get("input_per_mtok")
                if type(price) in (int, float) and 0 <= price < math.inf:
                    found[f"{provider['id']}/{model['id']}"] = price
    except (OSError, ValueError, ContractError, LookupError, TypeError, AttributeError):
        return {}
    return found


def _parts_in(used: Any, offered: Any) -> dict[str, int | None]:
    """The names as the kernel counts them (`organs::usage` in the ledger)."""
    found: dict[str, int | None] = {}
    for one in used if isinstance(used, list) else []:
        if isinstance(one, dict) and isinstance(one.get("part_id"), str):
            tokens = one.get("tokens")
            found[one["part_id"]] = tokens if type(tokens) is int and tokens >= 0 else None
    for name in offered if isinstance(offered, list) else []:
        if isinstance(name, str):
            found.setdefault(name, None)
    return found
