"""A stop while a model writes a change: a real process, a real SIGKILL and a real kernel. The model
is asked once, and what it has used is charged once.

stands in: the program that writes, for the model, which is outside of us. Each of its answers is
another one, as with a real model.
"""

from __future__ import annotations

import json
import signal
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.part import of_model
from harness_evolve.propose.writer import CommandWriter, Model
from tests.harness_evolve.propose.propose_support import (
    Desk,
    a_case,
    held_tokens,
    left_to_a_model,
    measured,
    runs_of,
    stored,
    used_tokens,
)
from tests.harness_memory.memory_support import PATIENCE_S

RULE = f"rule.for-{of_model('small')}"
ABLE = Model("local", "able", "rev-1", "Q4")
PYTHON_FOLDER = Path(__file__).parents[3]

# It counts how often it was asked. `mid` ends the program that asks while the answer is not there.
PROGRAM = """
    import json, os, pathlib, signal, sys
    folder, mid = pathlib.Path(sys.argv[1]), sys.argv[2] == "mid"
    asked = len(list(folder.glob("asked-*"))) + 1
    (folder / f"asked-{asked}").write_text(sys.stdin.read())
    if mid and asked == 1:
        os.kill(int((folder / "pid").read_text()), signal.SIGKILL)
    text = f"Γράψε πρώτα τι ζητήθηκε, εκδοχή {asked}."
    print(json.dumps({"text": text, "tokens": 700 + asked, "cost_usd": 0.0}))
"""
DIES = """
    import os, signal, sys
    from pathlib import Path
    from harness_evolve.clock import SystemClock
    from harness_evolve.propose import Proposer
    from harness_protocol.client import KernelClient
    from tests.harness_evolve.propose.propose_support import a_case, shown
    from tests.harness_evolve.propose.test_writer_stops import RULE, counts

    home, folder, method, when = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4]
    (folder / "pid").write_text(str(os.getpid()))

    class Line(KernelClient):
        def call(self, name, params=None, **more):
            # The writer has answered or not: only what comes after its answer counts here.
            here = name == method and list(folder.glob("asked-*"))
            if here and when == "before":
                os.kill(os.getpid(), signal.SIGKILL)
            answer = super().call(name, params, **more)
            if here:
                os.kill(os.getpid(), signal.SIGKILL)
            return answer

    case = a_case("context_loss")
    with Line.connect(home, "system") as system:
        proposer = Proposer(system, home, SystemClock(), writer=counts(folder, when))
        proposer.propose(case, shown(case), artifact_id=RULE)
"""


def counts(folder: Path, when: str = "") -> CommandWriter:
    command = [sys.executable, "-c", textwrap.dedent(PROGRAM), str(folder), when]
    return CommandWriter(command, ABLE, most_usd=0.0, seconds=60)


def killed(desk: Desk, folder: Path, method: str, when: str) -> None:
    done = subprocess.run(
        [sys.executable, "-c", textwrap.dedent(DIES), str(desk.home), str(folder), method, when],
        cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
    )  # fmt: skip
    assert done.returncode == -signal.SIGKILL, done.stderr


def asked(folder: Path) -> list[str]:
    return sorted(path.name for path in folder.glob("asked-*"))


@pytest.fixture
def ready(desk: Desk) -> Desk:
    left_to_a_model(desk, RULE, a_case(CONTEXT_LOSS))
    measured(desk, ABLE, "able", (12, 12, 0))
    return desk


@pytest.mark.parametrize(
    ("method", "when"),
    [
        ("guards.settle", "before"),
        ("guards.settle", "after"),
        ("store.stage_candidate", "before"),
        ("store.stage_candidate", "after"),
        ("promotion.propose", "before"),
    ],
)
def test_the_answer_that_was_there_is_the_one_that_counts(
    ready: Desk, tmp_path: Path, method: str, when: str
) -> None:
    before = used_tokens(ready)
    killed(ready, tmp_path, method, when)
    made = ready.propose(a_case(CONTEXT_LOSS), artifact_id=RULE, writer=counts(tmp_path))
    assert isinstance(made, Proposal), made
    assert asked(tmp_path) == ["asked-1"]
    assert "εκδοχή 1." in stored(ready, made, "RULE.md")
    assert used_tokens(ready) - before == 701
    assert not list((ready.home / "candidates").iterdir())


def test_an_answer_that_never_came_is_charged_and_the_trial_is_over(
    ready: Desk, tmp_path: Path
) -> None:
    killed(ready, tmp_path, "nothing", "mid")
    again = ready.propose(a_case(CONTEXT_LOSS), artifact_id=RULE, writer=counts(tmp_path))
    assert isinstance(again, NoProposal), again
    assert again.code == "unfit"
    assert asked(tmp_path) == ["asked-1"]
    # Nobody knows what it has used, so all that was set aside for it stays charged.
    assert held_tokens(ready) == (0, 20_000)
    assert "running" not in runs_of(ready).values()
    assert not list((ready.home / "candidates").iterdir())
    made = ready.propose(a_case(CONTEXT_LOSS), artifact_id=RULE, writer=counts(tmp_path))
    assert isinstance(made, Proposal), made
    assert json.loads((tmp_path / "asked-2").read_text())["wanted"] == "line"
