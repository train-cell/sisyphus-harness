"""A case out of real runs, and somebody who proposes a change for it."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.trial import FIX
from harness_evolve.clock import SimClock
from harness_evolve.observe.cases import CHANGE, FAILURE, Case, Occasion
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.observe.observer import FORM
from harness_evolve.observe.reproduce import Reproduction, Tries
from harness_evolve.propose import NoProposal, Proposal, Proposer
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import FILE_OF, RULE, Part
from harness_evolve.propose.stage import stage
from harness_evolve.propose.writer import CommandWriter, Model
from harness_protocol.client import KernelClient, Token
from tests.harness_evolve.observe.evolve_support import (
    CORRECTIONS,
    ENDED_UTC,
    LONG_AGO,
    OBSERVE,
    PROPOSE,
    TEMPLATE,
    Json,
    Task,
    Work,
    a_work,
    hashed,
    receipt_of,
)
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

# The project in which the kernel looks for the runs of a measurement.
ABILITY = "model-measurement"
SMALL = Model("local", "small", "rev-1")


def a_case(cause: str = CONTEXT_LOSS, times: int = 2, **more: Any) -> Case:
    """`times` tasks that failed for one reason. None of them is in the ledger before `Desk.saw`."""
    made = Case(
        case_id="",
        kind=FAILURE,
        cause=cause,
        at=None,
        model_id="small",
        project_type="python",
        language="el",
        next_step=CHANGE,
        occasions=(),
        independent=times,
        of_tasks=times,
        slowed=0,
    )
    made = replace(made, **more)
    # It has the name that the engine and the kernel give to what these tasks have in common.
    key = (made.kind, made.cause, made.at, made.model_id, made.project_type, made.language)
    name = hashed(json.dumps(key, ensure_ascii=False))[:32]
    occasions = tuple(
        Occasion(
            task_id=f"{name}-task-{number}",
            run_id=f"{name}-run-{number}",
            seq=number,
            conversation=f"{name}-talk-{number}",
            request_of=f"{name}-run-{number}",
            ended_utc=ENDED_UTC,
            project_id="proj",
            code=None,
            tokens=1_000,
            cost_usd=0.0,
            wall_ms=60_000,
        )
        for number in range(times)
    )
    return replace(made, case_id=f"case-{name}", occasions=occasions)


def using(case: Case, tokens: int) -> Case:
    """The same case when each of its tasks has used so many tokens."""
    return replace(case, occasions=tuple(replace(one, tokens=tokens) for one in case.occasions))


def shown(case: Case, *, wrong: tuple[str, ...] = ("case-one",)) -> Reproduction:
    tries = tuple(Tries(task, 0 if task in wrong else 3, 3 if task in wrong else 0, 0)
                  for task in ("case-one", "case-two"))  # fmt: skip
    return Reproduction(case.case_id, bool(wrong), None if wrong else "it goes right now", tries)


@dataclass
class Desk:
    work: Work

    def __post_init__(self) -> None:
        self.system = self.work.lab.system
        self.owner = self.work.lab.owner
        self.home = self.work.lab.home
        self.clock = SimClock(datetime.now(UTC))

    def proposer(self, **more: Any) -> Proposer:
        return Proposer(self.system, self.home, self.clock, **more)

    def propose(self, case: Case, **more: Any) -> Proposal | NoProposal:
        artifact_id = more.pop("artifact_id", None)
        self.saw(case)
        return self.proposer(**more).propose(case, shown(case), artifact_id=artifact_id)

    def saw(self, case: Case) -> None:
        """The kernel hears of two of these tasks, in the words of the observer. It makes the case
        of them once more, and does not believe the engine without it. What the observer itself has
        written down stays as it is."""
        ask: Json = {"kind": "task_fail", "since_utc": LONG_AGO, "limit": 2_000}
        told = self.system.call("ledger.query_telemetry", ask)
        known = {event["metadata"].get("run_id") for event in told}
        for one in case.occasions[:2]:
            if one.run_id in known:
                continue
            facts: Json = {"form": FORM, "seq": one.seq, "run_id": one.run_id}
            facts |= {"task_id": one.task_id, "request_of": one.request_of, "at": case.at}
            facts |= {"ended_utc": one.ended_utc, "tokens": one.tokens}
            facts |= {"language": case.language, "project_type": case.project_type}
            event: Json = {
                "origin_id": "user",
                "session_hash": hashed(one.conversation),
                # A change is tried first where its weakness shows, and nobody works in "proj".
                "project_id": None,
                "model_id": case.model_id,
                "provider_id": "local",
                "kind": "task_fail",
                "failure_class": case.cause,
                "gap_signature": None,
                "artifact_versions": {},
                "prompt_tokens": None,
                "cached_tokens": None,
                "completion_tokens": None,
                "wall_ms": one.wall_ms,
                "metadata": facts,
            }
            name = hashed(json.dumps(event))[:32]
            self.system.call("ledger.record_telemetry", event | {"command_id": f"saw-{name}"})

    def candidates(self) -> list[Json]:
        found: list[Json] = self.system.call("promotion.candidates", {"limit": 100})["items"]
        return found

    def limits(self, **trials: int) -> None:
        """The owner's limits, as the file has them."""
        path = self.home / "config" / "limits.json"
        path.parent.mkdir(mode=0o700, exist_ok=True)
        path.write_text(json.dumps({"trials": trials}))
        path.chmod(0o600)

    def budget(self, **members: Any) -> None:
        path = self.home / "config" / "limits.json"
        path.parent.mkdir(mode=0o700, exist_ok=True)
        path.write_text(json.dumps(members))
        path.chmod(0o600)

    def switches(self, evolution: bool, growth: bool) -> None:
        wish: Json = {"evolution_enabled": evolution, "growth_enabled": growth}
        self.owner.call("guards.set_killswitch", wish)


def goes_live(desk: Desk, artifact_id: str, sha256: str) -> None:
    """As the way into use will do it later, with the real switch of the store. No kernel runs
    meanwhile."""
    probe = kernel_binary().with_name("store-probe")
    with desk.work.lab.stopped():
        done = subprocess.run(
            [probe, desk.home / "store", "promote", artifact_id, sha256],
            capture_output=True, text=True, check=False, timeout=PATIENCE_S,
        )  # fmt: skip
    assert done.returncode == 0, done.stderr


def locked(desk: Desk, skill_id: str, pinned: bool) -> None:
    """What `skills lock` and `skills unlock` leave in the kernel. A skill has an account before."""
    known = {row["organ_id"] for row in desk.system.call("ledger.organ_accounts", {})["items"]}
    if skill_id not in known:
        now = desk.clock.now().strftime("%Y-%m-%dT%H:%M:%S.000Z")
        account: Json = {"organ_id": skill_id, "organ_kind": "skill_hook", "state": "active"}
        account |= {"provenance": "upstream", "state_since_utc": now, "last_used_utc": None}
        account |= dict.fromkeys(("invocations_30d", "errors_30d"), 0)
        account |= dict.fromkeys(("avg_prompt_tokens", "avg_wall_ms"), 0)
        desk.system.call("ledger.record_organ", account | {"installed_sha256": hashed(skill_id)})
    desk.owner.call("ledger.pin_organ", {"organ_id": skill_id, "pinned": pinned})


def taught(desk: Desk, name: str, lines: list[str]) -> None:
    """Rules that corrections of the person have taught, in use."""
    text = "---\nname: μάθημα\n---\n" + "".join(f"- {line}\n" for line in lines)
    part = Part(f"rule.learned-{name}", RULE, "1.0.0", None, {})
    draft = Draft(part, {FILE_OF[RULE]: text.encode()}, "μάθημα")
    goes_live(desk, part.artifact_id, stage(desk.system, desk.home, draft, "case-taught"))


@pytest.fixture
def desk() -> Iterator[Desk]:
    """A home in which the owner has switched the engine on. Nothing is live in its store."""
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        # Learning is on, as `learn on` leaves it: a lesson is proposed with it.
        work.switch(CORRECTIONS)
        made = Desk(work)
        made.switches(True, True)
        yield made


def runs_of(desk: Desk) -> dict[str, str]:
    """The runs of the engine and their states."""
    rows = desk.system.call("run.list", {"limit": 500})["runs"]
    return {row["run_id"]: row["state"] for row in rows if row["run_id"].startswith("evolve-")}


def whole_trial(benefit: str) -> int:
    """All attempts that the rules of the gate ask for, counted here by hand: 36 open tasks four
    times, because 125 pairs are wanted, 80 private ones five times, 10 sealed ones three times and
    12 examples of a weakness three times, each with three arms. What is usual is seen three times
    on the open and the private tasks. A second look at the 6 protected tasks has two arms."""
    compared = 36 * 4 + 80 * 5 + 10 * 3 + (12 * 3 if benefit == FIX else 0)
    return compared * 3 + (36 + 80) * 3 + 6 * 9 * 2


def _day(desk: Desk) -> Json:
    ask: Json = {
        "run_id": next(iter(runs_of(desk))),
        "lease_epoch": 0,
        "attempt": 1,
        "provider_id": "unknown",
        "tokens_high": 0,
        "cost_usd_high": 0.0,
    }
    found: Json = desk.system.call("guards.check_budget", ask)["day"]
    return found


def held_tokens(desk: Desk) -> tuple[int, int]:
    """What the budget of the day holds for work that has not ended, and what nobody knows of."""
    day = _day(desk)
    return day["reserved_tokens"], day["uncertain_tokens"]


def dollars_of_the_day(desk: Desk) -> float:
    """All known costs, and what is set aside is one of them."""
    found: float = _day(desk)["cost_known_usd"]
    return found


def used_tokens(desk: Desk) -> int:
    found: int = _day(desk)["settled_tokens"]
    return found


def whole_comparison(tokens: int) -> int:
    """What a whole trial of a repair may use when each attempt uses so many."""
    return whole_trial(FIX) * tokens


# ---------- a model that has been measured, and one that writes ----------

FAMILIES = ("small_change", "no_solution", "large_change")
EACH = 12
POLICY: Json = json.loads((REPO_ROOT / "policy" / "ability.json").read_text())


def measured_in(
    system: KernelClient, home: Path, model: Model, prefix: str, passed: tuple[int, int, int]
) -> None:
    """Real runs of a model in the real kernel, and a finished measurement about them that the
    functions of the ledger itself write (`exam-probe`). `passed` says how many of twelve exercises
    of each family were right. `harness_eval/ability` tests how the kernel holds a measurement."""
    attempts: list[Json] = []
    socket = home / "run" / "kernel.sock"
    named = f"{model.provider_id}/{model.model_id}"
    for family, good in zip(FAMILIES, passed, strict=True):
        for exercise in range(EACH):
            run_id = f"{prefix}-{family}-{exercise}"
            session: Json = {
                "session_id": f"sess-{run_id}",
                "surface": "eval",
                "mode": "ask",
                "model_profile": named,
                "project_id": ABILITY,
            }
            system.call("ledger.session_create", session)
            contract = TEMPLATE | {
                "run_id": run_id,
                "session_id": session["session_id"],
                "project": TEMPLATE["project"] | {"project_id": ABILITY},
                "goal": f"The exercise of {run_id}",
                "mode": "ask",
            }
            token = system.call("run.submit", {"contract": contract})["run_token"]
            with KernelClient.connect_with(socket, Token(token)) as worker:

                def event(payload: Json, state: str | None = None, at: str = run_id) -> None:
                    more: Json = {} if state is None else {"next_state": state}
                    told: Json = {"run_id": at, "event_type": "status", "payload": payload}
                    worker.call("run.append_event", told | more)

                event({"phase": "begin"}, "queued")
                event({"phase": "begin"}, "running")
                about = {"model_version": model.version, "model_quantization": model.quantization}
                event({"phase": "setup", "model": named, **about})
                event({"phase": "checks"}, "verifying")
                worker.call("run.finish", {"run_id": run_id, "receipt": receipt_of(run_id, Task())})
            is_good = exercise < good
            attempts.append(
                {
                    "run_id": run_id,
                    "family": family,
                    "exercise": exercise,
                    "why": None if is_good else "cases: a value was not right",
                }
            )
    told: Json = {
        # A server that names no revision has a version of ours with a digest in it.
        "model": model.named()
        | {"revision": None if model.version.startswith("unreported-") else model.version},
        "suite": POLICY["suite"] | {"seed": prefix.encode().hex().ljust(64, "0")},
        "attempts": attempts,
    }
    done = subprocess.run(
        [str(kernel_binary().with_name("exam-probe")), str(home / "state" / "ledger.sqlite")],
        input=json.dumps(told), capture_output=True, text=True, timeout=PATIENCE_S, check=False,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr


def measured(desk: Desk, model: Model, prefix: str, passed: tuple[int, int, int]) -> None:
    measured_in(desk.system, desk.home, model, prefix, passed)


def writes(
    folder: Path, answer: object, model: Model = SMALL, most_usd: float | None = 0.0
) -> CommandWriter:
    """A real program beside us that answers in the form that a writing model has to use. It keeps
    what it was asked. stands in: the model, which is outside of us."""
    program = (
        "import json, sys; "
        f"open({str(folder / 'asked.json')!r}, 'w').write(sys.stdin.read()); "
        f"print({json.dumps(answer)!r})"
    )
    return CommandWriter([sys.executable, "-c", program], model, most_usd=most_usd, seconds=60)


def asked(folder: Path) -> Json:
    found: Json = json.loads((folder / "asked.json").read_text())
    return found


def stored(desk: Desk, made: Proposal, name: str) -> str:
    folder = desk.home / "store" / "artifacts" / made.artifact_id / "versions" / made.sha256
    return (folder / name).read_text()


def left_to_a_model(desk: Desk, artifact_id: str, case: Case) -> None:
    """The owner takes back every change that the fixed rules know for this part."""
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    while isinstance(made := desk.propose(case, artifact_id=artifact_id), Proposal):
        wish: Json = {"candidate_id": made.candidate_id, "reason": "δεν βοήθησε"}
        desk.owner.call("promotion.reject", wish)
    assert made.code == "nothing_left", made
