"""The records of a run (plan §11.3, Appendix A, H2): the header of the journal, one `Attempt` for
each try, and one `ArenaRun` for each arm, in exactly the form of the contract."""

from __future__ import annotations

import os
import platform
import secrets
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, fields
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from harness_protocol.arena_run_generated import ArenaAttempt, ArenaRun
from harness_protocol.decode import decode, encode_named

from harness_eval.arena.adapters import Arm
from harness_eval.arena.adapters.base import NOT_MEASURED, PROMPT_SLOT
from harness_eval.arena.limits import limits_of
from harness_eval.arena.plan import RunLabels, RunSettings
from harness_eval.arena.task import Suite
from harness_eval.usage import PriceTable


def utc_now() -> str:
    """In the form of the kernel, so that the two can be compared: a run begins after its trial was
    registered, and both can fall into one second."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass(frozen=True)
class Metrics:
    """What §11.3 asks for beyond the contract record. None means that nobody measured it."""

    queue_ms: int | None = None
    wall_ms: int | None = None
    peak_memory_bytes: int | None = None
    first_token_ms: int | None = None
    human_corrections: int | None = None
    false_blocks: int | None = None


METRICS = tuple(field.name for field in fields(Metrics))


@dataclass(frozen=True)
class Attempt:
    """One try with everything the report needs. `ungraded` means that the grader could not run:
    the outcome says nothing about the arm until the attempt has been graded again."""

    arm: str
    record: ArenaAttempt
    metrics: Metrics = Metrics()
    interrupted: bool = False
    ungraded: bool = False
    over_budget: bool | None = None

    def as_json(self) -> dict[str, Any]:
        return {
            "arm": self.arm,
            "record": encode_named("ArenaAttempt", self.record),
            "metrics": asdict(self.metrics),
            "interrupted": self.interrupted,
            "ungraded": self.ungraded,
            "over_budget": self.over_budget,
        }

    @classmethod
    def from_json(cls, data: Mapping[str, Any]) -> Attempt:
        """Read a journal line back. A missing or wrong field raises, it is never guessed."""
        if not all(isinstance(data[name], bool) for name in ("interrupted", "ungraded")):
            raise TypeError("interrupted and ungraded are true or false")
        return cls(
            arm=data["arm"],
            record=decode(ArenaAttempt, data["record"]),
            metrics=Metrics(**data["metrics"]),
            interrupted=data["interrupted"],
            ungraded=data["ungraded"],
            over_budget=data["over_budget"],
        )


def hardware() -> dict[str, Any]:
    """What a time or a memory figure depends on. No name of the computer or of its user."""
    return {
        "system": platform.system(),
        "machine": platform.machine(),
        "processors": os.cpu_count(),
        "memory_bytes": os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES"),
    }


def arm_json(arm: Arm, program_sha256: str | None = None) -> dict[str, Any]:
    """`program_sha256` is what the arm itself says about its program before the first attempt."""
    route = arm.permitted_route
    measured = {
        "settings_sha256": arm.adapter.settings_sha256(),
        "program_sha256": program_sha256,
    }
    return {
        **{name: digest for name, digest in measured.items() if digest is not None},
        "version": arm.version,
        "version_source": NOT_MEASURED,
        "version_command": arm.adapter.version_command(),
        "adapter": arm.adapter.name,
        "command": arm.adapter.command(PROMPT_SLOT),
        "prompt_on_input": arm.adapter.stdin_text(PROMPT_SLOT) is not None,
        "usage_dialect": arm.adapter.usage_dialect,
        "model_id": arm.model_id,
        "local": arm.local,
        "foreign": arm.foreign,
        "permitted_route": None
        if route is None
        else {
            "terms_url": route.terms_url,
            "read_on": route.read_on.isoformat(),
            "allows": route.allows,
        },
    }


def _prices_json(prices: PriceTable | None) -> dict[str, Any] | None:
    if prices is None:
        return None
    rates = {
        model: {
            **asdict(price),
            "cache_write_per_mtok": dict(price.cache_write_per_mtok)
            if isinstance(price.cache_write_per_mtok, Mapping)
            else price.cache_write_per_mtok,
        }
        for model, price in sorted(prices.prices.items())
    }
    return {"source": prices.source, "as_of": prices.as_of.isoformat(), "prices": rates}


def identity(
    suite: Suite,
    arms: Sequence[Arm],
    settings: RunSettings,
    labels: RunLabels,
    prices: PriceTable | None,
    code_sha256: str,
    python_sha256: str,
    programs: Mapping[str, str],
) -> dict[str, Any]:
    """Everything that must be the same when a run goes on later. A difference is refused.
    `programs` has the digest of each arm that can say which program works in it."""
    return {
        "suite_sha256": suite.digest,
        "judge_sha256": code_sha256,
        "python_sha256": python_sha256,
        "arms": {arm.name: arm_json(arm, programs.get(arm.name)) for arm in arms},
        "settings": settings.as_json(),
        "limits": limits_of(suite),
        "labels": labels.as_json(),
        "prices": _prices_json(prices),
        "hardware": hardware(),
    }


def new_run(arms: Sequence[Arm], tmp_base: Path) -> dict[str, Any]:
    """What belongs to this one run: its random token, its start and one id for each arm."""
    return {
        "token": secrets.token_hex(16),
        "tmp_base": str(tmp_base),
        "started_utc": utc_now(),
        "arena_run_ids": {arm.name: f"arena-{secrets.token_hex(12)}" for arm in arms},
    }


def arena_runs(
    header: Mapping[str, Any],
    attempts: Sequence[Attempt],
    groups: Mapping[str, Any],
    finished_utc: str | None,
) -> list[dict[str, Any]]:
    """One validated `ArenaRun` for each arm, ready for the kernel method `arena.record_run`."""
    same, run = header["identity"], header["run"]
    labels = same["labels"]
    records: list[dict[str, Any]] = []
    for name, arm in same["arms"].items():
        data: dict[str, Any] = {
            "arena_run_id": run["arena_run_ids"][name],
            "purpose": labels["purpose"],
            "arm": f"{name} {arm['version']}",
            "model_id": arm["model_id"],
            "suite_id": labels["suite_id"],
            "suite_sha256": same["suite_sha256"],
            "settings": {
                **same["settings"],
                "concurrency": 1,
                "sampling": "not set by the runner",
                "budgets": same["limits"],
                "hardware": same["hardware"],
                "arm": arm,
                "prices": same["prices"],
                "judge_sha256": same["judge_sha256"],
                "python_sha256": same["python_sha256"],
            },
            "cache_state": labels["cache_state"],
            "started_utc": run["started_utc"],
            "attempts": [
                encode_named("ArenaAttempt", item.record) for item in attempts if item.arm == name
            ],
        }
        if labels["experiment_id"] is not None:
            data["experiment_id"] = labels["experiment_id"]
        if finished_utc is not None:
            data["finished_utc"] = finished_utc
        if name in groups:
            data["report"] = groups[name]
        encoded = encode_named("ArenaRun", decode(ArenaRun, data))
        assert isinstance(encoded, dict)
        records.append(encoded)
    return records
