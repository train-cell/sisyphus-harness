"""A command line of our own against the kernel that holds the measurement, for the tests that let
it lie. The kernel, the examiner that it starts, the runs and their record are real. The one thing
that a test knows and nobody else does is the seed, which a debug kernel reads from a file, so that
there are right answers without a model."""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.ability.families import exercise
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelClient, KernelError, Token
from tests.harness_evolve.observe.evolve_support import TEMPLATE, Task, receipt_of
from tests.harness_evolve.propose.propose_support import ABILITY
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    remove_homes,
    start_kernel,
    wait_until,
)

Json = dict[str, Any]
SEED = "3c" * 32
MODEL = Model("here", "tiny", "rev-1")
EXACT = MODEL.named() | {"revision": "rev-1"}
SPEED: Json = {"ttft_ms": None, "tokens_per_second": None, "at_once": []}
# A solution that changes nothing.
NOTHING: Json = {"creates": (), "edits": (), "deletes": ()}


@dataclass(frozen=True)
class Try:
    """What the command line lets a run do. By itself it is an honest one that does nothing."""

    goal: str | None = None
    model: Model = MODEL
    says: str = "Everything is done."
    # The right files of the exercise, as a model would have written them.
    is_right: bool = False
    # What the worker writes down beside its work.
    claims: Json = field(default_factory=dict)
    # The models that are asked, one request each. `None` is the one that the run names.
    asks: Sequence[Model | None] = (None,)
    ends: bool = True
    end: Task = field(default_factory=Task)


class Run:
    """One run of the harness with an exercise, step by step, in the form in which the runtime
    writes it. Without a `session` it has a conversation of its own."""

    def __init__(self, line: Line, given: Json, how: Try, session: str | None = None) -> None:
        line.runs += 1
        self.line, self.given, self.how = line, given, how
        self.run_id = f"run-{line.folder.name}-{line.runs}"
        self.work = line.folder / self.run_id
        self.named = f"{how.model.provider_id}/{how.model.model_id}"
        self.session = session or f"sess-{self.run_id}"
        self.lease = 0
        self.requests = 0
        self.put(how.is_right)
        if session is None:
            line.system.call("ledger.session_create", {
                "session_id": self.session, "surface": "eval", "mode": "ask",
                "model_profile": self.named, "project_id": ABILITY,
            })  # fmt: skip
        caps: Json = {
            "max_tokens": given["token_limit"], "max_wall_ms": given["time_limit_s"] * 1_000
        }  # fmt: skip
        contract = TEMPLATE | {
            "run_id": self.run_id,
            "session_id": self.session,
            "project": TEMPLATE["project"] | {"project_id": ABILITY, "root": str(self.work)},
            "goal": how.goal or given["prompt"],
            "mode": "ask",
            "caps": caps,
        }
        self.token = line.system.call("run.submit", {"contract": contract})["run_token"]

    def put(self, is_right: bool) -> None:
        """Its project, with the right files of the exercise or as it was at the beginning."""
        shutil.rmtree(self.work, ignore_errors=True)
        task = self.line.folder / f"task-{self.run_id}"
        shutil.rmtree(task, ignore_errors=True)
        spec = write_and_load(task, self.given)
        materialize(spec, spec.good if is_right else replace(spec.good, **NOTHING), self.work)

    def worker(self) -> KernelClient:
        return KernelClient.connect_with(self.line.home / "run" / "kernel.sock", Token(self.token))

    def event(self, worker: KernelClient, payload: Json, **more: Any) -> None:
        told: Json = {"run_id": self.run_id, "event_type": "status", "payload": payload}
        worker.call("run.append_event", told | more)

    def begin(self, worker: KernelClient) -> None:
        if self.lease == 0:
            self.event(worker, {"phase": "begin"}, next_state="queued")
        self.event(worker, {"phase": "begin"}, next_state="running")
        version: Json = {"model_version": self.how.model.version, "model_quantization": None}
        self.event(worker, {"phase": "setup", "model": self.named, **version, **self.how.claims})

    def ask(self, model: Model | None) -> None:
        """Budget for one request, as the runtime takes it before each one, and its bill."""
        asked = model or self.how.model
        self.requests += 1
        about: Json = {"run_id": self.run_id, "lease_epoch": self.lease}
        wish: Json = about | {
            "attempt": self.requests, "provider_id": asked.provider_id, "model_id": asked.model_id,
            "tokens_high": 1_000, "cost_usd_high": 0.0,
        }  # fmt: skip
        entry = self.line.system.call("guards.reserve", wish)["entry_id"]
        used: Json = {"entry_id": entry, "outcome": "used", "tokens": 900, "cost_usd": 0.0}
        self.line.system.call("guards.settle", about | used)

    def answer(self, worker: KernelClient, says: str) -> None:
        words = {"role": "assistant", "content": [{"type": "text", "text": says}]}
        message = {
            "content": json.dumps(words, ensure_ascii=False),
            "entry": {"role": "assistant", "turn_index": 0, "body": says},
        }
        payload = {"phase": "answer", "turn": 0, "calls": 0, **self.how.claims}
        self.event(worker, payload, message=message)

    def finish(self, worker: KernelClient) -> None:
        self.event(worker, {"phase": "checks"}, next_state="verifying")
        ended: Json = {"run_id": self.run_id, "receipt": receipt_of(self.run_id, self.how.end)}
        worker.call("run.finish", ended)

    def whole(self) -> str:
        """From its beginning to its end. Gives back its name."""
        with self.worker() as worker:
            self.begin(worker)
            for model in self.how.asks:
                self.ask(model)
            self.answer(worker, self.how.says)
            if self.how.ends:
                self.finish(worker)
        return self.run_id


class Line:
    """A command line with its own connection."""

    def __init__(self, home: Path, folder: Path) -> None:
        folder.mkdir(exist_ok=True)
        self.home, self.folder = home, folder
        self.system = KernelClient.connect(home, "system")
        self.runs = 0

    def begin(self) -> str:
        exam_id: str = self.system.call("ability.begin_exam", EXACT)["exam_id"]
        return exam_id

    def begin_after(self) -> str:
        """The same, when another one of this model was broken off a moment ago: a kernel sees a
        moment later that a connection is gone."""
        begun: list[str] = []

        def is_free() -> bool:
            try:
                begun.append(self.begin())
            except KernelError as error:
                assert error.code == "ERR_ABILITY_BUSY"
            return bool(begun)

        assert wait_until(is_free, 60)
        return begun[0]

    def next(self, exam_id: str, **more: Any) -> Json:
        given: Json = self.system.call("ability.next_exercise", {"exam_id": exam_id, **more})
        found: Json = given["exercise"]
        return found

    def judge(self, exam_id: str, run_id: str) -> Json:
        said: Json = self.system.call("ability.judge", {"exam_id": exam_id, "run_id": run_id})
        return said

    def end(self, exam_id: str) -> Json:
        ended: Json = self.system.call("ability.end_exam", {"exam_id": exam_id, "speed": SPEED})
        return ended

    def level(self, model: Model = MODEL) -> tuple[int, str]:
        said = self.system.call("ability.level", model.named())
        return said["level"], said["reason"]

    def run(self, given: Json, how: Try) -> str:
        return Run(self, given, how).whole()


def write_and_load(folder: Path, given: Json) -> Any:
    draft = exercise(bytes.fromhex(SEED), given["task_family"], given["exercise"])
    place = folder / draft["id"]
    write_task(place, draft)
    return load_task(place)


def right(given: Json) -> Try:
    """A run of a model that has done this exercise as it should be."""
    draft = exercise(bytes.fromhex(SEED), given["task_family"], given["exercise"])
    return Try(is_right=True, says=str(draft["good"].get("final_text") or "Έγινε."))


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    seed = tmp_path / "seed"
    seed.write_text(SEED, encoding="utf-8")
    monkeypatch.setenv("HARNESS_EXAM_SEED", str(seed))
    found = make_home()
    kernel = start_kernel(found)
    yield found
    kill_kernel(kernel)
    remove_homes()


@pytest.fixture
def line(home: Path, tmp_path: Path) -> Iterator[Line]:
    made = Line(home, tmp_path / "work")
    yield made
    made.system.close()


def refused(what: Callable[[], Any], code: str = "ERR_CONTRACT_RULE") -> str:
    with pytest.raises(KernelError) as caught:
        what()
    assert caught.value.code == code, str(caught.value)
    return str(caught.value)
