"""A small trial that the real arena makes: scripts of ours that read a prompt, answer it and say
how many tokens that took. The grader, the journal and the evidence are the real ones."""

from __future__ import annotations

import hashlib
import json
import multiprocessing
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager, suppress
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Any

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.finished import run_so_far
from harness_eval.arena.record import utc_now
from harness_eval.gate.evidence import Evidence, gather, results_of
from harness_eval.gate.facts import (
    PRIVATE_LOOK,
    SEALED_LOOK,
    Facts,
    KnownRun,
    Look,
    Registration,
)
from harness_eval.gate.run import Ground, Subject, declare, run_stage
from harness_eval.gate.size import Size
from harness_eval.gate.tasks import BATCHES, batch_in, sealed_name
from harness_eval.gate.trial import (
    ARMS,
    BASELINE,
    CANDIDATE,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    SEALED,
    Trial,
    version_of,
)
from harness_eval.graders.authoring import write_task
from tests.harness_eval.arena.arena_kit import last_line, question_draft
from tests.harness_eval.gate.gate_kit import NEW, OLD, POLICY, facts_for

SUBJECT = Subject("cand-1", "skill.short-answers", NEW, OLD, "tokens", True)
AGAIN = POLICY.protected.repetitions
SIZE = Size({REGRESSION: 2, PROTECTED: AGAIN, PRIVATE: 1, SEALED: 1}, usual=1, seed=7)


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


def unsteady(calls: Path, wrong: Sequence[int]) -> str:
    """Solves everything, but not always the protected open task: these of its attempts go wrong,
    counted from 1. stands in: a model that fails by chance. It writes down how often it was asked,
    because an attempt remembers nothing of the one before."""
    right, bad = script(2000, 5), script(2000, 6)
    return (
        "import io, sys\nfrom pathlib import Path\nasked = sys.stdin.read()\n"
        f"calls, count = Path({str(calls)!r}), 0\n"
        "if 'question 0 of regression' in asked:\n"
        "    with calls.open('a') as file:\n        file.write('.')\n"
        "    count = calls.stat().st_size\n"
        "sys.stdin = io.StringIO(asked)\n"
        f"exec({bad!r} if count in {tuple(wrong)!r} else {right!r})\n"
    )


def hangs_once(flag: Path, then: str) -> str:
    """Hangs as soon as the flag lies there, once, and otherwise does the work."""
    gone = f"{flag}.gone"
    return (
        "import os, time\n"
        f"if os.path.exists({str(flag)!r}):\n    os.rename({str(flag)!r}, {gone!r})\n"
        f"    time.sleep(600)\n{then}"
    )


def _tell(place: str, header: Mapping[str, Any]) -> None:
    with Path(place).open("a", encoding="utf-8") as file:
        file.write(json.dumps([header, utc_now()]) + "\n")


def killed_in_an_attempt(bench: Bench, stage: str, flag: Path) -> None:
    """A stage in a process of its own, and SIGKILL for it while a version hangs at its work."""
    heard = bench.root / "heard"
    runner = multiprocessing.get_context("spawn").Process(
        target=run_stage,
        args=(bench.ground, bench.trial, bench.arms, stage, partial(_tell, str(heard))),
    )
    flag.touch()
    runner.start()
    end = time.monotonic() + 600
    while flag.exists():
        assert time.monotonic() < end and runner.is_alive()
        time.sleep(0.05)
    runner.kill()
    runner.join()
    for line in heard.read_text("utf-8").splitlines():
        header, told = json.loads(line)
        bench.began.append((header, told))


def arms_for(folder: Path, scripts: Mapping[str, str]) -> list[Arm]:
    """What a version does stands in its folder, and everything else is the same. The second run of
    the old version is the old version."""
    entries: list[dict[str, Any]] = []
    for name in ARMS:
        sha256 = NEW if name == CANDIDATE else OLD
        part = folder / "parts" / sha256[:32]
        part.mkdir(parents=True, exist_ok=True)
        does = scripts.get(CANDIDATE if name == CANDIDATE else BASELINE, script(4000, 5))
        (part / "does.py").write_text(does, encoding="utf-8")
        entries.append(
            {
                "name": name,
                "version": version_of("tiny", sha256),
                "adapter": "generic",
                "command": [sys.executable, str(part / "does.py")],
                "stdin": "prompt",
                "usage_dialect": "openai_responses",
                "model_id": "local/tiny",
                "local": True,
            }
        )
    place = folder / "arms.json"
    place.write_text(json.dumps(entries), encoding="utf-8")
    return load_arms(place)


def suite_in(folder: Path, stage: str, count: int) -> Path:
    """Of the unseen tasks none is protected, as with those that the generator makes."""
    for number in range(count):
        name = f"{stage}-{number}"
        is_protected = stage == REGRESSION and number == 0
        draft = question_draft(name) | {"family": name, "protected": is_protected}
        draft["prompt"] = f"{draft['prompt']}\nThis is question {number} of {stage}.\n"
        write_task(folder / "tasks" / name, draft)
    return folder


class Bench:
    """One trial with its folder, as a kernel would keep its register. It lies in a home, beside the
    batches of that home. `open_suites` are those of the installation that judges it."""

    def __init__(
        self,
        root: Path,
        scripts: Mapping[str, str] | None = None,
        open_suites: tuple[Path, ...] = (),
    ) -> None:
        self.root = root
        home = root / "home"
        self.folder = home / "evals" / "trials" / "trial"
        self.folder.mkdir(mode=0o700, parents=True)
        self.open_suites = open_suites or (suite_in(root / "open", REGRESSION, 2),)
        names = {PRIVATE: "private-1", SEALED: sealed_name(SUBJECT.candidate_id)}
        (self.folder / BATCHES).write_text(json.dumps(names), encoding="utf-8")
        unseen = {
            stage: (suite_in(batch_in(home, stage, names[stage]), stage, count),)
            for stage, count in ((PRIVATE, 2), (SEALED, 1))
        }
        self.ground = Ground(
            folder=self.folder,
            roots={REGRESSION: self.open_suites, **unseen},
            tmp_base=root / "tmp",
            host_env=dict(os.environ),
            grace_s=0.5,
        )
        self.arms = arms_for(root, scripts or {CANDIDATE: script(2000, 5)})
        # The header of each run and when it was told, and when each batch was looked at.
        self.began: list[tuple[Mapping[str, Any], str]] = []
        self.asked: dict[str, str] = {}
        self.trial: Trial = declare(self.ground, self.arms, SIZE, SUBJECT, POLICY)
        self.registered = utc_now()

    def run(self, *stages: str) -> None:
        for stage in stages:
            self.asked[stage] = utc_now()
            run_stage(self.ground, self.trial, self.arms, stage, self._told)

    def _told(self, header: Mapping[str, Any]) -> None:
        """A run that goes on is told again, and the kernel keeps what it has heard first."""
        if all(known["run"] != header["run"] for known, _ in self.began):
            self.began.append((header, utc_now()))

    def gather(self, facts: Facts | None = None, folder: Path | None = None) -> Evidence:
        """What the gate finds in the folder, or in a copy of it beside it."""
        return gather(facts or self.facts(), folder or self.folder, self.open_suites)

    def looks(self, *stages: str) -> tuple[Look, ...]:
        trial, splits = self.trial, {PRIVATE: PRIVATE_LOOK, SEALED: SEALED_LOOK}
        return tuple(
            Look(
                trial.experiment_id,
                splits[name],
                trial.stages[name].suites[0].sha256,
                NEW,
                self.asked[name],
            )
            for name in stages
        )

    def facts(self, **changes: Any) -> Facts:
        """What a kernel would know after the runs so far."""
        trial = self.trial
        ended = {
            run_id: (one["finished_utc"], one["journal_sha256"])
            for one in self.ends()
            for run_id in one["runs"]
        }
        results = self._results()
        known = tuple(
            KnownRun(run_id, told, *ended.get(run_id, (None, None)), *results[run_id])
            for header, told in self.began
            for run_id in header["run"]["arena_run_ids"].values()
        )
        registration = Registration(
            trial.experiment_id,
            trial.benefit,
            POLICY.regression.margin,
            1,
            trial.judge_sha256,
            self.registered,
            trial.candidate_id,
        )
        given: dict[str, Any] = {"registration": registration, "runs": known} | changes
        return replace(facts_for(trial), **given)

    def _results(self) -> dict[str, tuple[int, str]]:
        """What the harness has told of the attempts of each arm."""
        found = {}
        for place in self.folder.glob("*/attempts.jsonl"):
            header, attempts, _ = run_so_far(place.parent)
            for arm, run_id in header["run"]["arena_run_ids"].items():
                found[run_id] = results_of(attempts, arm)
        return found

    def ends(self) -> list[dict[str, Any]]:
        """The end of every whole run, read from its journal as the harness reports it."""
        found = []
        for header, _ in self.began:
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
        # What it judges reaches a grader through standard input. On its command line stands only
        # the folder in which it works itself, and no other program has one of this test there.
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
