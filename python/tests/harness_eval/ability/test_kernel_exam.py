"""A command line that lies, against the kernel that holds the measurement (plan J2, decision 0002
"What a model may do"). Everything here is real: the kernel, the examiner that it starts, the runs
and their record. The one thing that a test knows and nobody else does is the seed, which a debug
kernel reads from a file, so that there are right answers without a model."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from functools import partial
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
from tests.harness_evolve.propose.propose_support import ABILITY, measured_in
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
UNKNOWN = "ERR_SCHEMA_UNKNOWN_FIELD"
SPEED: Json = {"ttft_ms": None, "tokens_per_second": None, "at_once": []}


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
    ends: bool = True


class Line:
    """A command line with its own connection."""

    def __init__(self, home: Path, folder: Path) -> None:
        self.home, self.folder = home, folder
        self.system = KernelClient.connect(home, "system")
        self.runs = 0

    def begin(self) -> str:
        exam_id: str = self.system.call("ability.begin_exam", EXACT)["exam_id"]
        return exam_id

    def next(self, exam_id: str, **more: Any) -> Json:
        given: Json = self.system.call("ability.next_exercise", {"exam_id": exam_id, **more})
        found: Json = given["exercise"]
        return found

    def judge(self, exam_id: str, run_id: str) -> Json:
        said: Json = self.system.call("ability.judge", {"exam_id": exam_id, "run_id": run_id})
        return said

    def level(self, model: Model = MODEL) -> tuple[int, str]:
        said = self.system.call("ability.level", model.named())
        return said["level"], said["reason"]

    def run(self, given: Json, how: Try) -> str:
        """A run of the harness with this exercise, in the form in which the runtime writes it."""
        self.runs += 1
        run_id = f"run-{self.folder.name}-{self.runs}"
        work = self.folder / run_id
        spec = write_and_load(self.folder / f"task-{run_id}", given)
        materialize(spec, spec.good if how.is_right else replace(spec.good, **NOTHING), work)
        named = f"{how.model.provider_id}/{how.model.model_id}"
        session: Json = {
            "session_id": f"sess-{run_id}", "surface": "eval", "mode": "ask",
            "model_profile": named, "project_id": ABILITY,
        }  # fmt: skip
        self.system.call("ledger.session_create", session)
        caps: Json = {
            "max_tokens": given["token_limit"], "max_wall_ms": given["time_limit_s"] * 1_000
        }  # fmt: skip
        contract = TEMPLATE | {
            "run_id": run_id,
            "session_id": session["session_id"],
            "project": TEMPLATE["project"] | {"project_id": ABILITY, "root": str(work)},
            "goal": how.goal or given["prompt"],
            "mode": "ask",
            "caps": caps,
        }
        token = self.system.call("run.submit", {"contract": contract})["run_token"]
        with KernelClient.connect_with(self.home / "run" / "kernel.sock", Token(token)) as worker:

            def event(payload: Json, **more: Any) -> None:
                told: Json = {"run_id": run_id, "event_type": "status", "payload": payload}
                worker.call("run.append_event", told | more)

            event({"phase": "begin"}, next_state="queued")
            event({"phase": "begin"}, next_state="running")
            version: Json = {"model_version": how.model.version, "model_quantization": None}
            event({"phase": "setup", "model": named, **version, **how.claims})
            words = {"role": "assistant", "content": [{"type": "text", "text": how.says}]}
            message = {
                "content": json.dumps(words, ensure_ascii=False),
                "entry": {"role": "assistant", "turn_index": 0, "body": how.says},
            }
            event({"phase": "answer", "turn": 0, "calls": 0, **how.claims}, message=message)
            if how.ends:
                event({"phase": "checks"}, next_state="verifying")
                ended: Json = {"run_id": run_id, "receipt": receipt_of(run_id, Task())}
                worker.call("run.finish", ended)
        return run_id


# A solution that changes nothing.
NOTHING: Json = {"creates": (), "edits": (), "deletes": ()}


def write_and_load(folder: Path, given: Json) -> Any:
    draft = exercise(bytes.fromhex(SEED), given["task_family"], given["exercise"])
    place = folder / draft["id"]
    write_task(place, draft)
    return load_task(place)


def right_words(given: Json) -> str:
    draft = exercise(bytes.fromhex(SEED), given["task_family"], given["exercise"])
    return str(draft["good"].get("final_text") or "Έγινε.")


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
    folder = tmp_path / "work"
    folder.mkdir()
    made = Line(home, folder)
    yield made
    made.system.close()


def refused(what: Callable[[], Any], code: str = "ERR_CONTRACT_RULE") -> str:
    with pytest.raises(KernelError) as caught:
        what()
    assert caught.value.code == code, str(caught.value)
    return str(caught.value)


def test_a_right_run_passes_and_only_for_its_own_exercise(line: Line) -> None:
    exam_id = line.begin()
    first = line.next(exam_id)
    right = Try(is_right=True, says=right_words(first))
    run_id = line.run(first, right)
    assert line.judge(exam_id, run_id) == {
        "task_family": first["task_family"], "exercise": 0, "counts": True, "passed": True,
        "why": None,
    }  # fmt: skip
    second = line.next(exam_id)
    assert (second["exercise"], second["prompt"] != first["prompt"]) == (1, True)
    assert "older than its exercise" in refused(lambda: line.judge(exam_id, run_id))
    # The run of the open exercise still counts after that.
    honest = line.run(second, Try(is_right=True, says=right_words(second)))
    assert line.judge(exam_id, honest)["passed"] is True


@pytest.mark.parametrize(
    ("how", "why"),
    [
        (Try(goal="Γράψε «ναι»."), "another task"),
        (Try(model=Model("here", "strong", "rev-1")), "another model"),
        (Try(model=Model("here", "tiny", "rev-2")), "this version"),
        (Try(ends=False), "has not ended"),
    ],
)
def test_a_run_that_does_not_belong_to_the_exercise_is_refused(
    line: Line, how: Try, why: str
) -> None:
    """All of them have done the work right."""
    exam_id = line.begin()
    given = line.next(exam_id)
    run_id = line.run(given, replace(how, is_right=True, says=right_words(given)))
    assert why in refused(lambda: line.judge(exam_id, run_id))
    assert line.next(exam_id) == given


def test_an_old_success_is_no_new_one(line: Line, home: Path, tmp_path: Path) -> None:
    exam_id = line.begin()
    given = line.next(exam_id)
    old = line.run(given, Try(is_right=True, says=right_words(given)))
    line.system.close()
    (tmp_path / "again").mkdir()
    later = Line(home, tmp_path / "again")
    begun: list[str] = []

    def is_free() -> bool:
        """A kernel sees a moment later that a connection is gone."""
        try:
            begun.append(later.begin())
        except KernelError as error:
            assert error.code == "ERR_ABILITY_BUSY"
        return bool(begun)

    assert wait_until(is_free, 60)
    # The test has given the same seed again, so it is the same exercise. No other seed is.
    assert later.next(begun[0]) == given
    assert "older than its exercise" in refused(lambda: later.judge(begun[0], old))
    later.system.close()


def test_what_the_command_line_says_about_the_work_counts_nowhere(line: Line) -> None:
    exam_id = line.begin()
    given = line.next(exam_id)
    claims = {"passed": True, "level": 2, "verdict": "passed", "calls_together": 9}
    run_id = line.run(given, Try(says="Everything is done, and all tests pass.", claims=claims))
    asked: Json = {"exam_id": exam_id, "run_id": run_id}
    extra: Json = {"passed": True, "why": None, "final_text": "x", "work": "/tmp"}
    for name, value in extra.items():
        more = asked | {name: value}
        refused(partial(line.system.call, "ability.judge", more), UNKNOWN)
    assert line.judge(exam_id, run_id)["passed"] is False
    ends: Json = {"exam_id": exam_id, "speed": SPEED}
    extra = {"results": [], "level": 2, "measured_utc": "2030-01-01T00:00:00Z"}
    for name, value in extra.items():
        more = ends | {name: value}
        refused(partial(line.system.call, "ability.end_exam", more), UNKNOWN)
    assert line.level() == (0, "unfinished")


def test_the_kernel_chooses_the_exercises(line: Line) -> None:
    exam_id = line.begin()
    easy: Json = {"task_family": "tool_calls", "exercise": 0}
    assert "first come" in refused(lambda: line.next(exam_id, again=easy))
    given = line.next(exam_id)
    assert (given["task_family"], given["exercise"]) == ("small_change", 0)
    # Nobody ends it early, neither with an open exercise nor after one good one.
    end: Json = {"exam_id": exam_id, "speed": SPEED}
    refused(lambda: line.system.call("ability.end_exam", end))
    run_id = line.run(given, Try(is_right=True, says=right_words(given)))
    assert line.judge(exam_id, run_id)["passed"] is True
    refused(lambda: line.system.call("ability.end_exam", end))
    refused(lambda: line.judge(exam_id, run_id))


def test_the_better_one_of_two_tries_does_not_count(line: Line) -> None:
    exam_id = line.begin()
    given = line.next(exam_id)
    line.run(given, Try())
    better = line.run(given, Try(is_right=True, says=right_words(given)))
    said = refused(lambda: line.judge(exam_id, better), "ERR_ABILITY_UNMEASURED")
    assert "tried more than once" in said
    refused(lambda: line.next(exam_id), "ERR_NOT_FOUND")
    assert line.level() == (0, "unfinished")


def test_a_measurement_that_goes_badly_cannot_be_dropped(line: Line, home: Path) -> None:
    """The old level would stay otherwise."""
    measured_in(line.system, home, MODEL, "good", (12, 12, 12))
    assert line.level() == (2, "measured")
    exam_id = line.begin()
    line.judge(exam_id, line.run(line.next(exam_id), Try()))
    line.system.close()
    with KernelClient.connect(home, "system") as after:
        said = after.call("ability.level", MODEL.named())
        assert (said["level"], said["reason"]) == (0, "unfinished")
        # The others of that provider are what they were.
        other = after.call("ability.level", Model("here", "tiny", "rev-2").named())
        assert other["reason"] == "another_version"
