"""Which tasks a trial has (plan §11.2, §11.4): the open suites, more examples of the weakness, and
two batches that nobody has seen. A sealed batch is made for one candidate. A private one serves as
many as the rules allow, and then comes the next.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.drafts import Draft
from harness_eval.gate.policy import Policy
from harness_eval.gate.size import tasks_for as numbers_for
from harness_eval.gate.tasks import (
    BATCHES,
    EXAMPLES,
    OPEN_SUITES,
    PRIVATE_NAME,
    batch_in,
    sealed_name,
)
from harness_eval.gate.trial import FIX, PRIVATE, REGRESSION, REPAIR, SEALED
from harness_eval.graders.authoring import write_task
from harness_memory.distill.place import keep

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.examples import drafts_for, tasks_for
from harness_evolve.observe.reproduce import about_in
from harness_evolve.suites import OPEN_SUITE, ROOT

GENERATOR: Final = ROOT / "evals" / "generator" / "generate.py"
SEED_BYTES: Final = 32
# Checking every task of a batch with its right answers takes a while.
MAKING_SECONDS: Final = 3600

type Roots = Mapping[str, tuple[Path, ...]]


@dataclass(frozen=True)
class Tasks:
    """`open_suites` are the ones that everybody may see."""

    app_home: Path
    policy: Policy
    open_suites: tuple[Path, ...] = OPEN_SUITES

    def of(
        self,
        trial: Path,
        candidate_id: str,
        case_id: str,
        benefit: str,
        own: Sequence[Draft] = (),
    ) -> Roots:
        """The folders for each stage. Asked again for the same trial it gives the same ones. `own`
        are the examples that the new version brings itself (`ability`)."""
        kept = trial / BATCHES
        if not kept.is_file():
            names = {PRIVATE: self._private(), SEALED: sealed_name(candidate_id)}
            keep(kept, names)
        names = json.loads(kept.read_text(encoding="utf-8"))
        counts = numbers_for(self.policy, 0)
        roots: dict[str, tuple[Path, ...]] = {
            split: (batch_of(self.app_home, split, names[split], counts[split]),)
            for split in (PRIVATE, SEALED)
        }
        roots[REGRESSION] = self.open_suites
        if benefit == FIX:
            roots[REPAIR] = (self._examples(trial, case_id, own),)
        return roots

    # ---------- unseen ----------

    def _private(self) -> str:
        """The newest batch, as long as it may serve one more candidate."""
        uses: dict[int, int] = {}
        for path in (self.app_home / "evals" / "trials").glob(f"*/{BATCHES}"):
            found = PRIVATE_NAME.fullmatch(json.loads(path.read_text(encoding="utf-8"))[PRIVATE])
            if found is not None:
                uses[int(found[1])] = uses.get(int(found[1]), 0) + 1
        newest = max(uses, default=1)
        if uses.get(newest, 0) >= self.policy.private.looks_per_batch:
            newest += 1
        return f"private-{newest}"

    # ---------- the weakness ----------

    def _examples(self, trial: Path, case_id: str, own: Sequence[Draft]) -> Path:
        """As many examples as the rules ask for. The ones of the contract are among them."""
        root = trial / EXAMPLES
        if root.is_dir():
            return root
        beside = trial / f"{EXAMPLES}.new"
        remove_tree(beside)
        tasks = beside / "tasks"
        tasks.mkdir(mode=0o700, parents=True)
        if own:
            for draft in own:
                write_task(tasks / draft["id"], draft)
        else:
            self._of_the_case(tasks, case_id)
        beside.rename(root)
        return root

    def _of_the_case(self, tasks: Path, case_id: str) -> None:
        case = about_in(self.app_home, case_id)
        count = self.policy.benefit.examples
        for draft in drafts_for(case, count):
            write_task(tasks / draft["id"], draft)
        if not any(tasks.iterdir()):
            for task in tasks_for(case, OPEN_SUITE, count):
                shutil.copytree(task.folder, tasks / task.spec.id)


def batch_of(app_home: Path, split: str, name: str, count: int) -> Path:
    """Tasks that nobody has seen, with a new seed for each batch, in a folder that only the owner
    can open. Asked again for the same name it gives the same ones."""
    root = batch_in(app_home, split, name)
    batch = root.parents[1]
    if batch.is_dir():
        return root
    batch.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    beside = batch.with_name(f"{name}.new")
    remove_tree(beside)
    beside.mkdir(mode=0o700)
    with os.fdopen(os.open(beside / "seed", os.O_CREAT | os.O_WRONLY, 0o600), "w") as file:
        file.write(secrets.token_hex(SEED_BYTES))
    done = subprocess.run(
        [
            *(sys.executable, str(GENERATOR), "--split", split, "--count", str(count)),
            *("--seed-file", str(beside / "seed")),
        ],
        env={**os.environ, "APP_HOME": str(beside)},
        capture_output=True, text=True, timeout=MAKING_SECONDS, check=False,
    )  # fmt: skip
    if done.returncode != 0:
        # The reason stands at the beginning, and the names of the tasks after it.
        raise EvolveFailure("ERR_BATCH", f"no {split} tasks: {done.stderr.strip()[:400]}")
    # There whole or not at all, also after a kill.
    beside.rename(batch)
    return root
