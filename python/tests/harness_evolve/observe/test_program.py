"""`python -m harness_evolve` as a person or a job starts it."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from harness_eval.arena.cleanup import remove_tree
from tests.harness_evolve.observe.evolve_support import (
    MISSED,
    OBSERVE,
    PROPOSE,
    Call,
    Json,
    Task,
    Work,
)
from tests.harness_evolve.observe.test_reproduce import GUESSES, arm
from tests.harness_memory.memory_support import PATIENCE_S

PYTHON_FOLDER = Path(__file__).resolve().parents[3]


def command(work: Work, name: str, *more: str) -> list[str]:
    home = str(work.lab.home)
    return [sys.executable, "-m", "harness_evolve", name, "--app-home", home, *more]


def started(work: Work, name: str, *more: str) -> tuple[int, Json, str]:
    done = subprocess.run(
        command(work, name, *more), cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False
    )
    # What goes wrong is said on standard error, so a test that fails shows it.
    print(done.stderr, file=sys.stderr)
    return done.returncode, json.loads(done.stdout or "{}"), done.stderr


@pytest.fixture
def places(work: Work) -> Iterator[None]:
    yield
    for kept in work.lab.home.rglob("place.json"):
        remove_tree(Path(json.loads(kept.read_text())))


def test_the_whole_way_from_a_failure_to_its_example(
    work: Work, places: None, tmp_path: Path
) -> None:
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    work.run("Read b.txt", Task(language="en"))
    code, look, _ = started(work, "observe")
    assert (code, look["runs"], look["failed"], look["causes"]) == (0, 3, 2, {"missing_input": 2})
    code, overview, _ = started(work, "cases")
    [case] = overview["cases"]
    assert (code, case["cause"], case["next_step"]) == (0, "missing_input", "check_input")

    first, seen = tmp_path / "first", tmp_path / "seen"
    waits = f"""import subprocess, time
first, seen = pathlib.Path({str(first)!r}), pathlib.Path({str(seen)!r})
if not first.exists():
    first.with_suffix('.part').write_text(str(os.getpid()))
    first.with_suffix('.part').rename(first)
    time.sleep(600)
if not seen.exists():
    ps = ['ps', '-A', '-ww', '-o', 'pid=,ppid=,args=']
    listed = subprocess.run(ps, capture_output=True, text=True)
    seen.write_text(listed.stdout)
"""
    (tmp_path / "arm.json").write_text(json.dumps(arm(waits + GUESSES)))
    words = ("--case", case["case_id"], "--arm", str(tmp_path / "arm.json"))
    refused = started(work, "reproduce", *words)
    assert refused[0] == 1
    assert "ERR_EVOLVE_OFF" in refused[2]

    work.switch(PROPOSE)
    with subprocess.Popen(
        command(work, "reproduce", *words),
        cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    ) as running:  # fmt: skip
        try:
            wait_until(first.exists, "the first attempt")
            running.send_signal(signal.SIGTERM)
            _, said = running.communicate(timeout=PATIENCE_S)
        finally:
            running.kill()
    assert (running.returncode, "goes on where it was" in said) == (130, True)
    wait_until(lambda: not is_alive(int(first.read_text())), "the end of the arm")

    code, done, said = started(work, "reproduce", *words)
    assert (code, done["is_reproduced"], len(done["shown_by"])) == (0, True, 2), said
    # The arm finds its own examples nowhere in the list of processes.
    ours = below(os.getpid(), seen.read_text())
    assert any("harness_evolve --arguments-from-pipe" in one for one in ours)
    assert [one for one in ours if case["case_id"] in one] == []


def below(top: int, listed: str) -> list[str]:
    """The arguments of the programs that this test has started, also through others. The same test
    of another copy of the repository can run at the same time."""
    rows = [line.split(None, 2) for line in listed.splitlines()]
    above = {int(row[0]): int(row[1]) for row in rows}

    def is_ours(pid: int) -> bool:
        while (pid := above.get(pid, 0)) > 1:
            if pid == top:
                return True
        return False

    return [row[2] for row in rows if len(row) == 3 and is_ours(int(row[0]))]


@pytest.mark.parametrize("how", [signal.SIGKILL, signal.SIGINT])
def test_whoever_ends_the_program_ends_the_arm_and_the_same_command_goes_on(
    work: Work, places: None, tmp_path: Path, how: signal.Signals
) -> None:
    """After a kill nobody is left to end the arm, and it could be a model that costs money."""
    work.switch(PROPOSE)
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    work.look()
    [case] = work.cases().cases
    pids, count = tmp_path / "pids", tmp_path / "count"
    waits = f"""import time
open({str(count)!r}, 'a').write('x')
if len(open({str(count)!r}).read()) == 2:
    pathlib.Path({str(pids)!r} + '.part').write_text(f"{{os.getpid()}} {{os.getppid()}}")
    pathlib.Path({str(pids)!r} + '.part').rename({str(pids)!r})
    time.sleep(600)
"""
    (tmp_path / "arm.json").write_text(json.dumps(arm(waits + GUESSES)))
    words = ("--case", case.case_id, "--arm", str(tmp_path / "arm.json"))
    with subprocess.Popen(
        command(work, "reproduce", *words),
        cwd=PYTHON_FOLDER, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ) as running:  # fmt: skip
        try:
            wait_until(pids.exists, "the second attempt")
            running.send_signal(how)
            running.wait(PATIENCE_S)
        finally:
            running.kill()
    # The arm, and the arena above it.
    both = [int(pid) for pid in pids.read_text().split()]
    wait_until(lambda: not any(is_alive(pid) for pid in both), "the end of the arm")
    code, done, said = started(work, "reproduce", *words)
    assert (code, done["is_reproduced"]) == (0, True), said
    # Six attempts, and the one in which it was ended is made again.
    assert count.read_text() == "x" * 7


def test_with_both_switches_off_the_program_says_so(work: Work) -> None:
    work.switch(OBSERVE, False)
    work.run("Διόρθωσε το a.txt", MISSED)
    assert started(work, "observe")[1]["is_on"] is False
    assert started(work, "cases")[1]["is_on"] is False
    assert work.told() == []


def test_wrong_input_is_named(work: Work, tmp_path: Path) -> None:
    (tmp_path / "arm.json").write_text("[]")
    words = ("--arm", str(tmp_path / "arm.json"))
    code, _, said = started(work, "reproduce", "--case", "case-1", *words)
    assert (code, "ERR_CASE" in said) == (1, True)
    done = subprocess.run(
        [sys.executable, "-m", "harness_evolve", "cases", "--app-home", str(tmp_path)],
        cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False,
    )  # fmt: skip
    assert done.returncode == 1
    assert done.stderr.startswith("evolve: ")
    assert "Traceback" not in done.stderr


@pytest.mark.parametrize("text", [None, "", "{no arm", "[]"])
def test_a_file_that_holds_no_arm_is_named(work: Work, tmp_path: Path, text: str | None) -> None:
    work.switch(PROPOSE)
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    work.look()
    [case] = work.cases().cases
    file = tmp_path / "ο βραχίονας.json"
    if text is not None:
        file.write_text(text)
    code, _, said = started(work, "reproduce", "--case", case.case_id, "--arm", str(file))
    assert (code, len(said.splitlines())) == (1, 1)
    assert said.startswith("evolve: ERR_ARM: ")
    assert str(file) in said
    # And nothing was tried.
    assert list((work.lab.home / "evals").rglob("attempts.jsonl")) == []


def test_two_projects_with_the_same_name_stay_two(work: Work) -> None:
    """A folder can be copied, and both have the same name and the same words in them. The same
    failure in both is two occasions. The same work is a habit only within one of them."""
    steps = Task([Call("bash", None, "shell", f"step {number}") for number in range(3)])
    for number in range(2):
        work.run("Διόρθωσε το a.txt", MISSED, project=f"prj-{number}")
    for number in range(4):
        work.run("Δες τα νέα", steps, project=f"prj-{number % 2}")
    work.look()
    [case] = work.cases().cases
    assert (case.kind, case.independent) == ("failure", 2)
    assert {one.project_id for one in case.occasions} == {"prj-0", "prj-1"}
    work.run("Δες τα νέα", steps, project="prj-0")
    work.look()
    [habit] = [case for case in work.cases().cases if case.kind == "repeat"]
    assert {one.project_id for one in habit.occasions} == {"prj-0"}


def test_the_command_line_knows_the_same_two_switches() -> None:
    """The person sets them there, and this program reads them."""
    text = (PYTHON_FOLDER.parent / "packages/cli/src/work/flags.ts").read_text(encoding="utf-8")
    assert set(re.findall(r'flag_id: "(evolve\.\w+)"', text)) == {OBSERVE, PROPOSE}


def wait_until(is_so: Callable[[], bool], what: str) -> None:
    until = time.monotonic() + PATIENCE_S
    while not is_so():
        assert time.monotonic() < until, f"{what} did not come"
        time.sleep(0.02)


def is_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True
