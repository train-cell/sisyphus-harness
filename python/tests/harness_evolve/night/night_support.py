"""A home in which a weakness has come twice, in a small installation of its own that has the engine
too: its open suites are three questions, so a proof takes minutes and not a night. The kernel, the
engine, the arena, the grader and the gate are the real ones, and the engine is started as the
program of the night starts it."""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Final

import pytest
from harness_evolve.night import Night, hands_in
from harness_evolve.night.book import FOLDER
from harness_evolve.propose.part import listed
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.observe.evolve_support import Json, Task, a_work
from tests.harness_evolve.propose.propose_support import Desk
from tests.harness_evolve.prove.prove_support import PLAYED, attempts_in, tasks_at
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import REPO_ROOT

# The nights of the last 30 days count for the money, so a fixed day would be too old one day.
DAY: Final = datetime.now(UTC).date().isoformat()
LONG_S = 10 * PATIENCE_S
# What the engine needs beside the judges: itself, the memory program and the makers of tasks.
ENGINE = ("python/harness_evolve", "python/harness_memory", "evals/generator")
LOST = Task(state="failed", reason="context_failed", tokens=2_000)


class Installation(Tree):
    """With the engine in it, so that it reads its open suites there."""

    def __init__(self, root: Path, *, is_whole: bool = False) -> None:
        """`is_whole`: with the open suites of this project, and no small ones."""
        super().__init__(root)
        for name in ENGINE:
            without = shutil.ignore_patterns("__pycache__")
            shutil.copytree(REPO_ROOT / name, self.root / name, ignore=without)
        dev, frozen = self.open_suites
        if is_whole:
            for suite in self.open_suites:
                shutil.copytree(REPO_ROOT / "evals" / suite.name, suite)
            return
        tasks_at(dev, "open", 2)
        tasks_at(frozen, "frozen", 1)
        self.freeze()


def day_after(after: int) -> str:
    """So many days after `DAY`, or before it."""
    return (date.fromisoformat(DAY) + timedelta(days=after)).isoformat()


@dataclass
class Nights:
    desk: Desk
    tree: Tree
    folder: Path
    model: str = "local/small"
    more: Json = field(default_factory=dict)
    programs: list[subprocess.Popen[str]] = field(default_factory=list)

    # ---------- what the person did ----------

    def went_wrong(self, times: int = 2, task: Task = LOST) -> None:
        """Conversations of a person that ended badly, and the look of the engine at them."""
        for number in range(times):
            self.desk.work.run(f"δουλειά {number}", task)
        self.desk.work.look()

    # ---------- with what the night works ----------

    @property
    def told(self) -> Path:
        return self.folder / "what.json"

    @property
    def asked(self) -> Path:
        """One line for each time that the arm was started."""
        return self.folder / "asked.txt"

    def does(self, **what: object) -> None:
        """What the arm does from now on (`played_arm.py`)."""
        said = {
            "roots": [*map(str, self.tree.open_suites), str(self.desk.home / "evals")],
            **{"below": "**/tasks/*", "cured_from": 0.9, "only_old": [], "knows_abilities": False},
            **{"work": 1.0, "work_of_old": 1.0},
        }
        self.told.write_text(json.dumps(said | what), encoding="utf-8")

    @property
    def parts(self) -> Path:
        """The names of the parts that the arm has got, one line for each and each time."""
        return self.folder / "parts.txt"

    @property
    def silent(self) -> str:
        """As long as this file is there, the model gives no answer."""
        return f'while [ -e "{self.folder / "silent"}" ]; do sleep 0.2; done'

    def hand(self, **members: object) -> Json:
        """stands in: a model with its harness, which is outside of us. Like the real arm it works
        only with a folder of parts that is there."""
        parts = f'ls "$2" >> "{self.parts}" || exit 9'
        # What the real arm says when its model gives no answer (`evals/arena/ours.ts`).
        fails = f'if [ -e "{self.folder / "broken"}" ]; then exit 6; fi'
        counts = f'echo asked >> "{self.asked}"; {self.silent}; {fails}; {parts}; exec "$0" "$@"'
        arm = {
            **{"name": "now", "version": "played-1", "adapter": "generic", "local": True},
            "command": [
                "/bin/sh",
                "-c",
                counts,
                sys.executable,
                str(PLAYED),
                "{part}",
                str(self.told),
            ],
            **{"stdin": "prompt", "usage_dialect": "openai_responses", "model_id": self.model},
        }
        critic = {
            "command": ["/usr/bin/touch", str(self.folder / "critic")],
            "model": "local/other",
            "most_usd": None,
        }
        return {
            "model": self.model,
            "arm": arm,
            "server": None,
            "prices": None,
            "critic": critic,
        } | members

    def hands(self, *hands: Json, without: tuple[Json, ...] = ()) -> Path:
        place = self.folder / "hands.json"
        place.write_text(json.dumps({"hands": hands, "without": without}), encoding="utf-8")
        return place

    # ---------- the engine ----------

    def command(self, *words: str, day: str = DAY) -> list[str]:
        home = str(self.desk.home)
        return [
            *(str(self.tree.root / ".venv/bin/python"), "-m", "harness_evolve", "night"),
            *("--app-home", home, "--night", day, *words),
        ]

    def started(self, *words: str, day: str = DAY) -> subprocess.Popen[str]:
        self.programs.append(subprocess.Popen(
            self.command(*words, day=day), cwd=self.tree.root / "python", env={**os.environ},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        ))  # fmt: skip
        return self.programs[-1]

    def night(self, *words: str, day: str = DAY) -> Json:
        done = self.started(*words, day=day)
        out, problem = done.communicate(timeout=LONG_S)
        assert done.returncode == 0, problem
        found: Json = json.loads(out)
        return found

    def inside(self, *hands: Json, **more: Any) -> Night:
        """The same engine in this process, for what a test cannot do to a computer."""
        given = hands_in(self.hands(*(hands or (self.hand(),))))
        return Night(self.desk.system, self.desk.home, self.desk.clock, DAY, given, **more)

    def works(self, *hands: Json, day: str = DAY) -> Json:
        return self.night("--hands", str(self.hands(*(hands or (self.hand(),)))), day=day)

    # ---------- what is there afterwards ----------

    def record(self, day: str = DAY) -> Json:
        found: Json = json.loads((self.desk.home / FOLDER / f"{day}.json").read_text("utf-8"))
        return found

    def requests(self) -> int:
        """How often the arm was started."""
        return len(self.asked.read_text().splitlines()) if self.asked.exists() else 0

    def in_use(self) -> dict[str, str | None]:
        """Each part that the store knows, with the version that is in use, if there is one."""
        return dict(listed(self.desk.system))

    def attempts(self) -> int:
        """How many attempts of proofs have ended, in all trials."""
        trials = self.desk.home / "evals" / "trials"
        return sum(len(attempts_in(one)) for one in trials.glob("*"))

    def waits_until(
        self, is_so: Callable[[], bool], what: str, night: subprocess.Popen[str] | None = None
    ) -> None:
        """`night`: the program that has to bring it about. One that has ended brings nothing."""
        end = time.monotonic() + PATIENCE_S
        while not is_so():
            if night is not None and night.poll() is not None and not is_so():
                raise AssertionError(f"ended before {what}: {night.communicate()}")
            assert time.monotonic() < end, f"never came: {what}"
            time.sleep(0.05)


def stop(program: subprocess.Popen[str], number: int = signal.SIGTERM) -> tuple[int, str]:
    program.send_signal(number)
    _, problem = program.communicate(timeout=PATIENCE_S)
    return program.returncode, problem


@pytest.fixture
def nights(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Nights]:
    tree = Installation(tmp_path / "tree")
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        # stands in: the 80 private families of the generator, which take minutes to make. A proof
        # that ends before them does not look at them. The sealed ones are made by the generator.
        tasks_at(desk.home / "evals/batches/private-1/evals/private", "private", 2)
        made = Nights(desk, tree, tmp_path)
        made.does()
        try:
            yield made
        finally:
            # A test that fails can leave a night at work, and a stop of it ends all below it.
            for program in made.programs:
                if program.poll() is None:
                    stop(program)
