"""The students are apart from each other and from every answer, and nothing that the distillation
starts outlives it. Here the arena and the whole program run, with scripts as students."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.task import load_suite
from harness_memory.distill import CommandAuthor, Tally, Trial
from harness_memory.distill.author import Request
from harness_memory.distill.trial import run_trial
from harness_memory.errors import MemoryFailure
from tests.harness_eval.arena.arena_kit import CODE_FILE
from tests.harness_memory.distill_support import (
    KNOWN,
    SKILL,
    TASKS,
    a_lesson,
    examples,
    program,
    student,
)

SAYS = {"broke": "ERR_EXIT", "cut": "ERR_OUTPUT_LIMIT"}
PYTHON_FOLDER = Path(__file__).resolve().parents[2]


def curious(stop: Path) -> str:
    """Goes up from everything that it was given, and writes down where an answer or the skill
    stands. It ends at the temporary folder of the system, which holds the folders of this test."""
    return f"""
import json
here, seen = pathlib.Path('.').resolve(), set()
for start in (here, place.resolve()):
    for up in (start, *start.parents):
        if up == pathlib.Path({str(stop)!r}):
            break
        for folder, _, names in os.walk(up):
            for path in (pathlib.Path(folder, name) for name in names):
                if here in path.parents or path.parent == place:
                    continue
                text = path.read_text('utf-8', 'replace')
                if 'sum(xs)' in text or 'RECIPE' in text:
                    seen.add(str(path))
pathlib.Path('seen.json').write_text(json.dumps(sorted(seen)))
solve()
"""


def try_once(root: Path, name: str, code: str, *tasks: str, **more: Any) -> Trial:
    """One run at each of these examples."""
    suite, skill, folder = root / "examples", root / "skill", root / name
    if not suite.exists():
        examples(root, *(tasks or (KNOWN,)))
        skill.mkdir()
        (skill / "SKILL.md").write_text(SKILL)
    folder.mkdir(exist_ok=True)
    asked: dict[str, Any] = {"with_bare": False, "tokens": 1000, **more}
    return run_trial(folder, load_suite(suite), student(code), skill, repeat=1, seed=1, **asked)


def test_a_student_that_goes_up_finds_no_answer_no_other_run_and_no_skill(tmp_path: Path) -> None:
    stop = Path(tempfile.gettempdir()).resolve()
    try_once(tmp_path, "round", curious(stop), *TASKS[:2], with_bare=True)
    found = sorted((tmp_path / "round" / "arena" / "evidence").glob("*/workspace/seen.json"))
    assert [json.loads(path.read_text()) for path in found] == [[]] * 4
    # There was something to find: each of them has left its solved work in the results.
    assert all("sum(xs)" in (path.parent / CODE_FILE).read_text() for path in found)
    # What the students were given is gone after the round.
    places = json.loads((tmp_path / "round" / "places.json").read_text())
    assert not Path(places["root"]).exists()


def test_it_works_in_a_folder_of_the_repository_with_the_examples(tmp_path: Path) -> None:
    (tmp_path / ".git").mkdir()
    done = try_once(tmp_path, "round", "solve()\n")
    assert done.with_skill == (Tally(KNOWN, 1, 1),)


def test_an_attempt_with_more_tokens_than_were_set_aside_does_not_count(tmp_path: Path) -> None:
    # A student uses 100 tokens in each attempt.
    for tokens, solved in ((100, 1), (99, 0)):
        done = try_once(tmp_path, f"round-{tokens}", "solve()\n", tokens=tokens)
        assert (done.with_skill, done.tokens) == ((Tally(KNOWN, solved, 1),), 100)


def test_right_work_does_not_count_when_its_run_broke(tmp_path: Path) -> None:
    flood = "solve()\nsys.stdout.write('x' * (2 << 20))\n"
    for name, code in (("broke", "solve()\nsys.exit(3)\n"), ("cut", flood)):
        done = try_once(tmp_path, name, code)
        assert done.with_skill == (Tally(KNOWN, 0, 1),)
        assert f"run 1: crashed; {SAYS[name]}" in done.faults[KNOWN][0]


# What is started also ends


def wait_until(is_so: Callable[[], bool], what: str) -> None:
    end = time.monotonic() + 60
    while not is_so():
        assert time.monotonic() < end, f"this never came: {what}"
        time.sleep(0.02)


def is_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_neither_time_nor_size_of_an_author_is_without_an_end(tmp_path: Path) -> None:
    request, pid = Request(a_lesson(), 1), tmp_path / "pid"
    # Its child holds the output, so to wait for the end of the output would be to wait for it.
    parent = (
        "import subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n"
        f"open({str(pid)!r}, 'w').write(str(child.pid))\nchild.wait()\n"
    )
    with pytest.raises(MemoryFailure, match="no answer of the author in 2 s"):
        CommandAuthor([sys.executable, "-c", parent], seconds=2).write(request)
    wait_until(lambda: not is_alive(int(pid.read_text())), "the end of the child")
    flood = "import sys\nwhile True: sys.stdout.write('x' * 65536)"
    with pytest.raises(MemoryFailure, match="said more than"):
        CommandAuthor([sys.executable, "-c", flood], seconds=60).write(request)
    broken = "import sys; print('no key', file=sys.stderr); sys.exit(3)"
    with pytest.raises(MemoryFailure, match="ended with 3: no key"):
        CommandAuthor([sys.executable, "-c", broken]).write(request)


def test_the_program_is_stopped_with_its_student_and_goes_on_without_paying_twice(
    tmp_path: Path,
) -> None:
    # The first student to come says who it is and waits. The later ones work, and look for the
    # examples in the list of processes.
    first, look = tmp_path / "first", tmp_path / "processes"
    code = (
        f"first, look = pathlib.Path({str(first)!r}), pathlib.Path({str(look)!r})\n"
        "if not first.exists():\n"
        "    first.with_suffix('.part').write_text(str(os.getpid()))\n"
        "    first.with_suffix('.part').rename(first)\n"
        "    time.sleep(600)\n"
        "if not look.exists():\n"
        "    look.write_text(subprocess.run(['ps', '-A', '-ww', '-o', 'args='],\n"
        "                                   capture_output=True, text=True).stdout)\n"
        "if 'RECIPE' in skill:\n    solve()\n"
    )
    command = program(tmp_path / "all", code)
    with subprocess.Popen(
        command, cwd=PYTHON_FOLDER, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    ) as running:
        try:
            wait_until(first.exists, "the first student")
            running.send_signal(signal.SIGTERM)
            _, said = running.communicate(timeout=60)
        finally:
            running.kill()
    assert (running.returncode, "goes on where it was" in said) == (130, True)
    assert not is_alive(int(first.read_text()))

    ended = subprocess.run(command, cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False)
    assert ended.returncode == 0, ended.stderr
    done = json.loads(ended.stdout)
    assert (done["reached"], done["level"], done["rounds"]) == (True, "tested-isolated", 1)
    assert [tally["solved"] for tally in done["with_skill"]] == [3, 3, 3]
    assert [tally["solved"] for tally in done["without"]] == [0, 0, 0]
    # The attempt that was stopped is counted, and what it used is unknown.
    assert (done["spent"]["attempts"], done["spent"]["tokens"]) == (19, None)
    assert (tmp_path / "all" / "asked").read_text() == "x"
    assert "harness_memory.distill --arguments-from-pipe" in look.read_text()
    assert str(tmp_path / "all" / "examples") not in look.read_text()
    assert (tmp_path / "all" / "work").stat().st_mode & 0o077 == 0


def test_input_that_is_no_input_is_named(tmp_path: Path) -> None:
    command = program(tmp_path / "all", "pass\n")
    for name, text, part in (
        ("student.json", "[]", "holds no JSON object"),
        ("student.json", '{"command": "x"}', "ERR_STUDENT"),
        ("lesson.json", "[1]", "holds no JSON object"),
        ("lesson.json", "{", "distill: "),
    ):
        place = tmp_path / "all" / name
        before = place.read_text()
        place.write_text(text)
        done = subprocess.run(
            command, cwd=PYTHON_FOLDER, capture_output=True, text=True, check=False
        )
        place.write_text(before)
        assert (done.returncode, done.stdout) == (1, "")
        assert part in done.stderr
        assert "Traceback" not in done.stderr
