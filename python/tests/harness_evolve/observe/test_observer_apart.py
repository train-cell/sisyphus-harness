"""The real program beside a real kernel: what it says and leaves, a kill, and several of them at
once (plan §10.1, H10)."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from tests.harness_evolve.observe.evolve_support import (
    MISSED,
    OBSERVE,
    PROPOSE,
    Call,
    Json,
    Task,
    Work,
    hashed,
)
from tests.harness_evolve.observe.tap import Side, Tap, a_tap
from tests.harness_memory.memory_support import PATIENCE_S

SECRET = "Ο κωδικός μου είναι ήλιος 77"
PYTHON_FOLDER = Path(__file__).resolve().parents[3]


def program(home: Path, name: str = "observe") -> subprocess.Popen[str]:
    """The real program, as a person or a job starts it."""
    return subprocess.Popen(
        [sys.executable, "-m", "harness_evolve", name, "--app-home", str(home)],
        cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )  # fmt: skip


def result_of(running: subprocess.Popen[str]) -> tuple[int, Json, str]:
    """Its exit code, its answer and what it has said."""
    answer, said = running.communicate(timeout=PATIENCE_S)
    return running.returncode, json.loads(answer or "{}"), said


@pytest.fixture
def tap(work: Work) -> Iterator[Tap]:
    with a_tap(work.lab.home) as made:
        yield made


@pytest.mark.parametrize("flag", [None, PROPOSE])
def test_without_the_switch_nothing_is_asked(work: Work, tap: Tap, flag: str | None) -> None:
    """In a fresh profile both are off. The second one alone does not make the harness look."""
    work.run("Διόρθωσε το a.txt", MISSED)
    work.switch(OBSERVE, False)
    if flag is not None:
        work.switch(flag)
    code, look, _ = result_of(program(tap.home))
    assert (code, look["is_on"], look["runs"]) == (0, False, 0)
    if flag is None:
        assert result_of(program(tap.home, "cases"))[1]["is_on"] is False
    assert set(tap.methods) == {"kernel.handshake", "flags.list"}
    assert work.told() == []


def test_no_word_is_asked_for_or_kept(work: Work, tap: Tap) -> None:
    """The words of a person, of a model and of a file stand wherever an event has room for them.
    The test looks at everything that a program could say or leave: each line between it and the
    kernel, its answer and its errors, every column that it fills, and the log of the kernel."""
    key = f"sk-{'a1B2' * 8}"
    path = "/Users/example/ήλιος.pdf"
    noisy = [
        Call("read", "ERR_FILE_MISSING", what=SECRET),
        # A model can ask for any name, and a code can come from anywhere.
        *(Call(name, "ERR_TOOL_UNKNOWN", what=SECRET) for name in (SECRET, key, path)),
        Call("bash", SECRET, "shell", SECRET),
        Call("bash", "ERR_6900000000", "shell", SECRET),
    ]
    status = [
        {"phase": "retry", "turn": 1, "reason": SECRET, "wait_ms": 1},
        {"phase": "answer", "turn": 1, "refused": SECRET, "text": SECRET},
        {"phase": "inside_result", "tool": SECRET, "ok": False, "code": SECRET, "ms": 1},
    ]
    for _ in range(2):
        work.run(SECRET, Task(noisy, "failed", "repeated_failure", status))
    answers = [result_of(program(tap.home, name)) for name in ("observe", "cases")]
    assert [code for code, *_ in answers] == [0, 0]
    assert answers[0][1]["failed"] == 2
    assert set(tap.methods) == {
        "kernel.handshake",
        "flags.list",
        "ledger.query_telemetry",
        "ledger.observe",
        "ledger.keep_findings",
    }
    with sqlite3.connect(work.lab.home / "state" / "ledger.sqlite") as ledger:
        kept = [
            ledger.execute(f"SELECT * FROM {table}").fetchall()
            for table in ("observed_runs", "telemetry_events")
        ]
    assert [len(rows) for rows in kept] == [2, len(work.told())]
    logs = "".join(file.read_text() for file in (work.lab.home / "logs").iterdir())
    seen = "\n".join([tap.text, str(kept), logs, json.dumps(answers, ensure_ascii=False)])
    words = [SECRET, "ήλιος", "κωδικός", "example", "6900000000", key]
    digests = [hashed(text) for text in (SECRET, SECRET.strip(), key, path)]
    for trace in (*words, SECRET.encode().hex(), json.dumps(SECRET)[1:-1], *digests):
        assert trace not in seen


@pytest.mark.parametrize("side", ["question", "answer"])
def test_a_kill_while_the_findings_are_kept_loses_and_doubles_nothing(
    work: Work, tap: Tap, side: Side
) -> None:
    """The program is killed between the reading and the keeping, and once more after the kernel has
    kept everything and before the program knows it. The kernel is killed too."""
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    tap.hold("ledger.keep_findings", side)
    with program(tap.home) as running:
        tap.wait_until_held()
        running.kill()
    is_kept = side == "answer"
    assert len(work.told("task_fail")) == (2 if is_kept else 0)
    with work.lab.stopped():
        pass
    assert work.look().failed == (0 if is_kept else 2)
    assert work.look().runs == 0
    assert len(work.told("task_fail")) == 2
    assert [case.independent for case in work.cases().cases] == [2]


def test_of_two_observers_the_slower_one_keeps_nothing(work: Work, tap: Tap) -> None:
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    tap.hold("ledger.keep_findings", "question")
    slower = program(tap.home)
    tap.wait_until_held()
    assert result_of(program(work.lab.home))[1]["failed"] == 2
    # A run ends meanwhile, and it is only for the slower one.
    work.run("Διόρθωσε το αρχείο 3", MISSED)
    tap.let_go()
    code, look, said = result_of(slower)
    assert (code, look["runs"], look["failed"]) == (0, 1, 1), said
    assert "ERR_STALE_BASE" in tap.text
    assert len(work.told("task_fail")) == 3


def test_many_observers_at_once_count_each_run_once(work: Work) -> None:
    """The runs fill two pages exactly, so each of the programs comes to the end of a full page."""
    for number in range(100):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    together = [program(work.lab.home) for _ in range(4)]
    ends = [result_of(one) for one in together]
    assert [code for code, *_ in ends] == [0] * 4, ends
    assert sum(look["runs"] for _, look, _ in ends) == 100
    assert len(work.told("task_fail")) == 100
    assert work.look().runs == 0


def test_without_room_for_diagnostics_the_same_runs_come_again(work: Work, tap: Tap) -> None:
    """stands in: the answer of a kernel whose disk is nearly full. Nobody fills the disk of this
    computer for a test. That the kernel answers so and keeps nothing is shown by
    `crates/harness-kernel/tests/low_disk.rs`."""
    work.run("Διόρθωσε το a.txt", MISSED)
    tap.answer_instead("ledger.keep_findings", {"is_kept": False})
    code, look, _ = result_of(program(tap.home))
    assert (code, look["is_shed"], look["runs"]) == (0, True, 0)
    assert work.told() == []
    assert work.look().failed == 1


_HOLDER = """
import sqlite3, sys
ledger = sqlite3.connect(sys.argv[1], isolation_level=None)
ledger.execute("BEGIN IMMEDIATE")
print("held", flush=True)
sys.stdin.read()
"""


@contextmanager
def ledger_held_by_another(home: Path) -> Iterator[None]:
    """Another program writes into the ledger and does not finish. It is a program of its own: when
    this one closes any file of the ledger, the system drops the locks that it holds there."""
    command = [sys.executable, "-c", _HOLDER, str(home / "state/ledger.sqlite")]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as holder:
        assert holder.stdout is not None
        assert holder.stdout.readline() == b"held\n"
        yield


def test_a_refusal_is_told_and_the_next_look_has_everything(work: Work) -> None:
    work.run("Διόρθωσε το a.txt", MISSED)
    with ledger_held_by_another(work.lab.home):
        code, look, said = result_of(program(work.lab.home))
    assert (code, look) == (1, {})
    assert said.startswith("evolve: ERR_LOCKED: ")
    assert "Traceback" not in said
    assert work.told() == []
    assert work.look().failed == 1
