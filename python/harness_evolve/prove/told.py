"""The runs of a declared trial, and what the kernel is told about them (plan §11.3, H11 points 1
and 2): the experiment before the first run, every run before its first attempt, and every attempt.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.adapters import Arm
from harness_eval.arena.finished import read_finished
from harness_eval.arena.record import arena_runs
from harness_eval.gate.run import Ground, run_stage, to_do
from harness_eval.gate.trial import STEADY, Trial, arms_of, folder_of
from harness_memory.distill.place import keep
from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.client import KernelClient
from harness_protocol.decode import encode_named

from harness_evolve.clock import Clock, utc_text
from harness_evolve.observe.record import Json

REGISTERED: Final = "registered.json"


@dataclass(frozen=True, slots=True)
class Told:
    """Every step has a name of its own, so after a stop it is told once."""

    system: KernelClient
    clock: Clock

    def register(self, folder: Path, trial: Trial, hypothesis: str, margin: float) -> None:
        """Before the first run in which the versions take turns."""
        attempts = sum(
            len(one.tasks) * one.repetitions * len(arms_of(stage))
            for stage, one in trial.stages.items()
        )
        declared: Json = {
            "experiment_id": trial.experiment_id,
            "hypothesis": hypothesis,
            "primary_outcome": trial.benefit,
            "margin": margin,
            "max_attempts": attempts,
            "stopping_rule": "every stage as declared, and none after one that did not pass",
            "scorer_sha256": trial.judge_sha256,
        }
        if trial.benefit != STEADY:
            declared["candidate_id"] = trial.candidate_id
        self.registered(folder / REGISTERED, declared)

    def registered(self, kept: Path, declared: Json) -> None:
        """`kept` holds what was said the first time. Said again, it is the same with its time."""
        if not kept.is_file():
            registered_utc = utc_text(self.clock.now())
            keep(kept, {**declared, "registered_utc": registered_utc, "verdict": None})
        wish = read_json(kept)
        command = f"{wish['experiment_id']}.register"
        self.system.call("arena.register_experiment", {"command_id": command, **wish})

    def run(self, ground: Ground, trial: Trial, arms: Sequence[Arm], stage: str) -> None:
        run_stage(ground, trial, arms, stage, began=self.began)
        for index, suite in enumerate(to_do(ground.folder, trial, stage).suites):
            out = ground.folder / folder_of(stage, index)
            self.ended(out, [task.task for task in suite.tasks])

    def began(self, header: Mapping[str, Any]) -> None:
        """The kernel knows of a run before its first attempt, so nobody can keep one back."""
        for run in arena_runs(header, [], {}, None):
            wish: Json = {"command_id": f"{run['arena_run_id']}.begin", **run}
            self.system.call("arena.record_run", wish)

    def ended(self, out: Path, tasks: list[str]) -> None:
        found = read_finished(out, tasks)
        groups = read_json(out / "report.json")["groups"]
        for name, run_id in found.run["arena_run_ids"].items():
            for item in found.attempts:
                if item.arm == name:
                    result = encode_named(ArenaAttempt.__name__, item.record)
                    told: Json = {"arena_run_id": run_id, "result": result}
                    command = f"{run_id}.{item.record.attempt}"
                    self.system.call("arena.record_result", {"command_id": command, **told})
            end: Json = {
                "command_id": f"{run_id}.end",
                "arena_run_id": run_id,
                "finished_utc": found.finished_utc,
                "journal_sha256": found.journal_sha256,
                "report": groups[name],
            }
            self.system.call("arena.finish_run", end)


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))
