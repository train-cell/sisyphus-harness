"""Changes that the gate has accepted, in a real kernel, and the work of a person with them. The
word of the gate is written by the function of the kernel itself (`word-probe`), because a whole
trial has some thousand attempts. Everything after it is what the kernel does."""

from __future__ import annotations

import json
import sqlite3
import subprocess
from collections.abc import Callable, Iterator
from dataclasses import dataclass

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.propose import Proposal
from harness_evolve.propose.part import of_model
from harness_evolve.rollout import Step, Way
from tests.harness_evolve.observe.evolve_support import (
    OBSERVE,
    PROJECT,
    PROPOSE,
    Json,
    Task,
    a_work,
)
from tests.harness_evolve.propose.propose_support import Desk, a_case
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import keep_secrets, kernel_binary, passphrase_of

SETTING = f"context.for-{of_model('small')}"
RULE = f"rule.for-{of_model('small')}"
GOOD = Task()
BAD = Task(state="failed", reason="checks_failed", check="failed")
# `policy/promotion.json`: what the kernel wants to see before it goes on.
WATCHED = 5
TRIED = 20


@dataclass
class Road:
    desk: Desk
    requests: int = 0

    def way(self) -> list[Step]:
        return Way(self.desk.system, self.desk.home, self.desk.clock).go()

    # ---------- a change ----------

    def proposed(self, artifact_id: str = SETTING, case: Case | None = None) -> Proposal:
        made = self.desk.propose(case or a_case(CONTEXT_LOSS), artifact_id=artifact_id)
        assert isinstance(made, Proposal), made
        return made

    def decided(
        self,
        made: Proposal,
        word: str = "accept",
        decides: str = "owner",
        difference: float = 0.0,
        check: Json | None = None,
    ) -> None:
        """The gate has spoken. No kernel runs meanwhile. `check`: another one than the usual."""
        candidate = made.kept["candidate"]
        if check is None:
            check = {"check": "regression", "state": "passed", "code": "PASS"}
            if word != "accept":
                check |= {"state": "failed", "code": "REJECT_REGRESSION"}
        said: Json = {
            "format": "gate_decision/1",
            "candidate_id": made.candidate_id,
            "artifact_id": made.artifact_id,
            "trust_ring": candidate["trust_ring"],
            "candidate_sha256": candidate["candidate_sha256"],
            "baseline_sha256": candidate["baseline_sha256"],
            "experiment_id": "plan-of-a-test",
            "decision": word,
            "decides": decides,
            "checks": [check | {"text": "για τη σύγκριση", "value": difference, "needed": -0.05}],
            "policy_sha256": load_policy().sha256,
            "evidence_sha256": "ab" * 32,
        }
        probe = kernel_binary().with_name("word-probe")
        home = self.desk.home
        with self.desk.work.lab.stopped():
            done = subprocess.run(
                [str(probe), str(home), str(passphrase_of(home))],
                input=json.dumps(said), capture_output=True, text=True,
                timeout=PATIENCE_S, check=False,
            )  # fmt: skip
        assert done.returncode == 0, done.stderr

    def yes(self, made: Proposal) -> None:
        """The owner has read this version."""
        wish: Json = {"candidate_id": made.candidate_id, "candidate_sha256": made.sha256}
        self.desk.owner.call("promotion.approve", wish)

    def story(self, made: Proposal) -> Json:
        found: Json = self.desk.system.call(
            "promotion.rollout", {"candidate_id": made.candidate_id}
        )
        return found

    def damaged(self, sql: str, made: Proposal) -> None:
        """Somebody else has written into the ledger."""
        path = self.desk.home / "state" / "ledger.sqlite"
        with self.desk.work.lab.stopped(), sqlite3.connect(path) as ledger:
            assert ledger.execute(sql, (made.candidate_id,)).rowcount == 1

    # ---------- the work of a person ----------

    def session(self, task: Callable[[dict[str, str]], Task], project: str = PROJECT) -> Json:
        """A new conversation with one task. `task` says how it goes with the versions that it has:
        `old`, `new` or `shadow` for each change."""
        work = self.desk.work
        # Who asks for the same thing twice did not get it the first time: another weakness.
        self.requests += 1
        run_id = work.begin(f"Διόρθωσε το αρχείο {self.requests}", project=project)
        served = self.desk.system.call("promotion.versions", {"run_id": run_id})["versions"]
        arms = {one["candidate_id"]: one["arm"] for one in served}
        for name, arm in arms.items():
            if arm == "shadow":
                # The CLI says this about the choices of both versions.
                choice = {"what": "compaction", "old_choice": "no", "new_choice": "yes"}
                note: Json = {"candidate_id": name, "run_id": run_id, "choices": [choice]}
                self.desk.system.call("promotion.note_shadow", note)
        work.does(run_id, task(arms))
        return arms

    def watched(self, project: str = PROJECT) -> None:
        for _ in range(WATCHED):
            self.session(lambda _: GOOD, project)

    def tried(self, made: Proposal, new: Task = GOOD, project: str = PROJECT) -> None:
        """Sessions until enough of them had the new version, or nobody gets it any more."""
        had = 0
        name = made.candidate_id
        while had < TRIED:
            arms = self.session(lambda arms: new if arms.get(name) == "new" else GOOD, project)
            if name not in arms:
                return
            had += arms[name] == "new"

    def in_use(self, made: Proposal, difference: float = 0.0) -> None:
        self.decided(made, difference=difference)
        self.yes(made)
        # The pilot is the project of real work, so there has to be some.
        self.session(lambda _: GOOD)
        self.way()
        self.watched()
        self.way()
        self.tried(made)
        self.way()
        assert self.story(made)["status"] == "promoted", self.story(made)

    def live(self, artifact_id: str) -> str | None:
        found: Json = self.desk.system.call("promotion.drift_check")["live"]
        return found.get(artifact_id)


def a_road() -> Iterator[Road]:
    for work in a_work():
        # The word of the gate and the yes of the owner have a mark. Its key has to outlive a stop.
        keep_secrets(work.lab.home)
        with work.lab.stopped():
            pass
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
        yield Road(desk)


@pytest.fixture
def road() -> Iterator[Road]:
    """A home in which the owner has switched the engine on, and nothing is live."""
    yield from a_road()
