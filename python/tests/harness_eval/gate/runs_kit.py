"""A small trial that the real arena makes: scripts of ours that read a prompt, answer it and say
how many tokens that took. The grader, the journal and the evidence are the real ones."""

from __future__ import annotations

import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import threading
from collections.abc import Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import replace
from pathlib import Path
from typing import Any

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.record import utc_now
from harness_eval.gate.facts import Facts, KnownRun, Look, Registration
from harness_eval.gate.run import Ground, Subject, declare, run_stage
from harness_eval.gate.size import Size
from harness_eval.gate.trial import ARMS, CANDIDATE, PRIVATE, REGRESSION, SEALED, Trial
from harness_eval.graders.authoring import write_task
from tests.harness_eval.arena.arena_kit import last_line, question_draft
from tests.harness_eval.gate.gate_kit import NEW, OLD, POLICY, facts_for

SUBJECT = Subject("cand-1", "skill.short-answers", NEW, OLD, "tokens", True)
SIZE = Size({REGRESSION: 2, PRIVATE: 1, SEALED: 1}, usual=1, seed=7)


def script(tokens: int, answer: int) -> str:
    """The number of input tokens grows with the prompt, as with a model."""
    usage = (
        f'{{"input_tokens": {tokens} + len(prompt), "input_tokens_details": '
        f'{{"cached_tokens": 0}}, "output_tokens": 10, "output_tokens_details": '
        f'{{"reasoning_tokens": 0}}, "total_tokens": {tokens} + len(prompt) + 10}}'
    )
    said = json.dumps({"final_text": f"The limit is {answer}.\n{last_line(answer)}\n"})
    return (
        "import json, sys\nprompt = sys.stdin.read()\n"
        f"print(json.dumps({{'usage': {usage}}}))\nprint({said!r})\n"
    )


def arms_for(folder: Path, scripts: Mapping[str, str]) -> list[Arm]:
    entries: list[dict[str, Any]] = [
        {
            "name": name,
            "version": f"skill.short-answers@{(NEW if name == CANDIDATE else OLD)[:12]}",
            "adapter": "generic",
            "command": [sys.executable, "-c", scripts.get(name, script(4000, 5))],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": "local/tiny",
            "local": True,
        }
        for name in ARMS
    ]
    place = folder / "arms.json"
    place.write_text(json.dumps(entries), encoding="utf-8")
    return load_arms(place)


def suite_in(folder: Path, stage: str, count: int) -> Path:
    for number in range(count):
        name = f"{stage}-{number}"
        draft = question_draft(name) | {"family": name, "protected": number == 0}
        write_task(folder / stage / "tasks" / name, draft)
    return folder / stage


class Bench:
    """One trial with its folder, as a kernel would keep its register."""

    def __init__(self, root: Path, scripts: Mapping[str, str] | None = None) -> None:
        self.root = root
        self.folder = root / "trial"
        self.folder.mkdir(mode=0o700, parents=True)
        counts = {REGRESSION: 2, PRIVATE: 2, SEALED: 1}
        self.ground = Ground(
            folder=self.folder,
            roots={name: (suite_in(root, name, count),) for name, count in counts.items()},
            tmp_base=root / "tmp",
            host_env=dict(os.environ),
            grace_s=0.5,
        )
        self.arms = arms_for(root, scripts or {CANDIDATE: script(2000, 5)})
        self.began: list[Mapping[str, Any]] = []
        self.trial: Trial = declare(self.ground, self.arms, SIZE, SUBJECT, POLICY)
        self.registered = utc_now()

    def run(self, *stages: str) -> None:
        for stage in stages:
            run_stage(self.ground, self.trial, self.arms, stage, self.began.append)

    def facts(self, **changes: Any) -> Facts:
        """What a kernel would know after the runs so far."""
        trial = self.trial
        ended = {
            run_id: (one["finished_utc"], one["journal_sha256"])
            for one in self.ends()
            for run_id in one["runs"]
        }
        known = tuple(
            KnownRun(run_id, header["run"]["started_utc"], *ended.get(run_id, (None, None)))
            for header in self.began
            for run_id in header["run"]["arena_run_ids"].values()
        )
        registration = Registration(
            trial.experiment_id,
            trial.benefit,
            POLICY.regression.margin,
            1,
            trial.judge_sha256,
            self.registered,
        )
        given: dict[str, Any] = {"registration": registration, "runs": known} | changes
        return replace(facts_for(trial), **given)

    def ends(self) -> list[dict[str, Any]]:
        """The end of every whole run, read from its journal as the harness reports it."""
        found = []
        for header in self.began:
            for place in sorted(self.folder.glob("*/attempts.jsonl")):
                lines = [json.loads(line) for line in place.read_text("utf-8").splitlines()]
                if lines[0]["run"] == header["run"]:
                    report = json.loads((place.parent / "report.json").read_text("utf-8"))
                    if report["valid"]:
                        found.append(
                            {
                                "runs": list(header["run"]["arena_run_ids"].values()),
                                "journal_sha256": report["journal"]["sha256"],
                                "finished_utc": lines[-1]["utc"],
                            }
                        )
        return found


@contextmanager
def killed_graders(bench: Bench, stage: str, most: int) -> Iterator[list[int]]:
    """Kills the first graders that judge the attempts of this stage, as a system without memory
    does. Yields their numbers."""
    killed: list[int] = []
    is_over = threading.Event()

    def kill() -> None:
        # What it judges reaches a grader through standard input. On its command line stands only the
        # folder in which it works itself, and no other program has one of this test there.
        own = f"pycache_prefix={re.escape(str(bench.ground.tmp_base))}/.*/compiled"
        words = ["/usr/bin/pgrep", "-lf", f"{own} -m harness_eval.arena.judge"]
        # The grader of the look before a run has to live, or no run begins (`check_judge`).
        look = hashlib.sha256(str(bench.folder / f"{stage}-0").encode()).hexdigest()[:32]
        while not is_over.is_set() and len(killed) < most:
            for line in subprocess.run(words, capture_output=True, text=True).stdout.splitlines():
                pid = line.split()[0]
                if look not in line and int(pid) not in killed and len(killed) < most:
                    with suppress(ProcessLookupError):
                        os.kill(int(pid), signal.SIGKILL)
                        killed.append(int(pid))

    killer = threading.Thread(target=kill)
    killer.start()
    try:
        yield killed
    finally:
        is_over.set()
        killer.join()


def look_at(trial: Trial, *stages: str) -> tuple[Look, ...]:
    splits = {PRIVATE: "private_validation", SEALED: "sealed_confirmation"}
    return tuple(
        Look(trial.experiment_id, splits[name], trial.stages[name].suites[0].sha256, NEW)
        for name in stages
    )
