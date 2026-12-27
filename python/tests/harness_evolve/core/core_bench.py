"""A small copy of this repository with a mistake in its code, a kernel that runs out of it, and an
author that a test can tell what to do. The kernel, its judge, the tests and the wall are real."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.frozen import freeze
from harness_evolve.core.author import by_command
from harness_evolve.core.pipeline import CorePipeline
from harness_evolve.economics.amounts import Amount
from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import INVALID_PROVIDER_OUTPUT
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.writer import Model
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout
from tests.harness_evolve.observe.evolve_support import Json, a_work
from tests.harness_evolve.propose.propose_support import Desk, a_case, measured, shown
from tests.harness_evolve.prove.prove_support import tasks_at
from tests.harness_protocol.client_support import REPO_ROOT

AUTHOR = Path(__file__).with_name("written_author.py")
MODEL = Model("local", "able", "rev-1", "Q8")
MOST = Amount.of(0.0, 50_000, 0.0)
# Eleven of twelve in each family, which is the highest level.
VERY_ABLE = (12, 12, 12)


def small_checkout(root: Path) -> Checkout:
    """With a mistake in how a budget is shared, and three open tasks."""
    suites = ("evals/dev/tasks/", "evals/frozen/tasks/")
    made = Checkout(root, files=share.BASE, without=suites)
    tasks_at(made.root / "evals/dev", "open", 2)
    tasks_at(made.root / "evals/frozen", "frozen", 1)
    freeze(made.root, confirm=True)
    made.commit()
    return made


@dataclass
class CoreBench:
    desk: Desk
    checkout: Checkout
    folder: Path
    case: Case = field(default_factory=lambda: a_case(INVALID_PROVIDER_OUTPUT))

    @property
    def told(self) -> Path:
        return self.folder / "what.json"

    def writes(self, tests: Any = None, patch: Any = None) -> None:
        """What the author does from now on. Without a word it is the good repair."""
        good = {
            "tests": {"files": {share.MORE: share.NEW_TEST}},
            "patch": {"files": {share.CODE: share.REPAIRED}},
        }
        given = {"tests": tests or good["tests"], "patch": patch or good["patch"]}
        self.told.write_text(json.dumps(given, ensure_ascii=False), encoding="utf-8")

    def asked(self) -> list[dict[str, Any]]:
        """What the author has been asked for, in this order."""
        place = self.told.with_suffix(".asked")
        lines = place.read_text(encoding="utf-8").splitlines() if place.is_file() else []
        return [json.loads(line) for line in lines]

    def pipeline(self) -> CorePipeline:
        author = by_command([sys.executable, str(AUTHOR), str(self.told)], MODEL, MOST, seconds=120)
        proposer = self.desk.proposer()
        home, root = self.desk.home, self.checkout.root
        return CorePipeline(self.desk.system, home, proposer, author, checkout=root)

    def propose(self, *starts: str) -> Proposal | NoProposal:
        named = starts or (share.CODE,)
        return self.pipeline().propose(self.case, self.shown(), named)

    def typed(self, *words: str, language: str = "el_GR.UTF-8") -> tuple[int, str]:
        """What the person reads after typing this into the command line of this checkout."""
        node, program = REPO_ROOT / ".venv/bin/node", REPO_ROOT / "packages/cli/src/bin.ts"
        env = {**os.environ, "APP_HOME": str(self.desk.home), "LANG": language}
        done = subprocess.run(
            [str(node), str(program), *words],
            cwd=self.folder, env=env, capture_output=True, text=True, check=False,
        )  # fmt: skip
        return done.returncode, " ".join(f"{done.stdout} {done.stderr}".split())

    def shown(self) -> Reproduction:
        return shown(self.case)

    def smaller_ones_fail(self) -> int:
        return smaller_ones_fail(self.desk, self.case)


def smaller_ones_fail(desk: Desk, case: Case) -> int:
    """Every setting and every rule for this case is proposed, and a person does not want it."""
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    count = 0
    while isinstance(made := desk.propose(case), Proposal):
        wish: Json = {"candidate_id": made.candidate_id, "reason": "δεν βοήθησε"}
        desk.owner.call("promotion.reject", wish)
        count += 1
    assert made.code == "nothing_left", made
    return count


def a_core_bench(
    checkout: Checkout, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(checkout.kernel))
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        measured(desk, MODEL, "able", VERY_ABLE)
        made = CoreBench(desk, checkout, folder)
        made.writes()
        yield made
