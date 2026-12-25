"""One rule (D16). fail: the cause lies in the work, however it was left. error: the cause lies with
us, so there is no result. Every way below is taken with an unsolved and with a solved state."""

from __future__ import annotations

import errno
import json
import os
import shutil
import stat
import subprocess
import time
from collections.abc import Callable, Iterator
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders import processes, programs, runners, workspace
from harness_eval.graders.__main__ import main
from harness_eval.graders.grading import grade
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import copy_start
from tests.harness_eval.graders.conftest import code_draft, last_line, question_draft, task_dir

EVALS = Path(__file__).resolve().parents[4] / "evals"
CODE = "calc/add.py"
Way = Callable[[Path], object]


def _add(text: str, rel: str = CODE) -> Way:
    """Put this text below the code, so that the state stays solved or unsolved."""

    def leave(work: Path) -> None:
        with (work / rel).open("a", encoding="utf-8") as file:
            file.write(text)

    return leave


def _folder(rel: str, mode: int, name: str = "") -> Way:
    def leave(work: Path) -> None:
        (work / rel).mkdir()
        if name:
            (work / rel / name).write_text("x", encoding="utf-8")
        (work / rel).chmod(mode)

    return leave


def _file(rel: str, mode: int) -> Way:
    def leave(work: Path) -> None:
        with (work / rel).open("a", encoding="utf-8") as file:
            file.write("")
        (work / rel).chmod(mode)

    return leave


def _all_read_only(work: Path) -> None:
    for path in [*work.rglob("*"), work]:
        path.chmod(0o555 if path.is_dir() else 0o444)


def _locked(work: Path) -> None:
    """The flag that keeps a file and a folder as they are, where the system has one."""
    if hasattr(os, "chflags"):
        for path in (work / CODE, work / "calc", work / "tests"):
            os.chflags(path, stat.UF_IMMUTABLE)


def _deep(work: Path) -> None:
    """A path of 2400 characters, longer than any call takes."""
    here = os.open(work / "tests", os.O_RDONLY)
    for _ in range(12):
        os.mkdir("d" * 200, dir_fd=here)
        inner = os.open("d" * 200, os.O_RDONLY, dir_fd=here)
        os.close(here)
        here = inner
    os.close(here)


def _with_bytes(raw: bytes) -> Way:
    return lambda work: (work / CODE).write_bytes((work / CODE).read_bytes() + raw)


def _other_git(work: Path) -> None:
    """Where names have no case, `.git` finds this one. The runner removes only the exact name."""
    (work / ".GIT").mkdir()
    (work / ".GIT" / "HEAD").write_text("x", encoding="utf-8")


def _instead(put: Callable[[Path], object]) -> Way:
    def leave(work: Path) -> None:
        (work / CODE).unlink()
        put(work / CODE)

    return leave


def _many(work: Path) -> None:
    for number in range(3000):
        (work / f"{number:04}{'n' * 200}").touch()


FLOOD = "\nimport os\nfor _ in range(10):\n    os.write(1, b'x' * (1 << 20))\n"
NO_PLACE = (
    "\nimport os\nimport shutil\nshutil.rmtree(os.path.dirname(os.getcwd()), ignore_errors=True)\n"
)
LARGE = "\nwith open('large', 'wb') as file:\n    file.seek(1 << 27)\n    file.write(b'x')\n"
LONG_NAME = "\nprint('\\ncase: {\"name\": \"' + 'x' * 5_000_000 + '\", \"value\": 1}')\n"
# name -> (the way, the verdict of an unsolved state, the verdict of a solved state)
WAYS: dict[str, tuple[Way, str, str]] = {
    "as it is": (lambda work: None, "fail", "pass"),
    "a folder that is read-only": (_folder("tests/x", 0o555, "f.txt"), "fail", "pass"),
    "the project folder read-only": (lambda work: work.chmod(0o555), "fail", "pass"),
    "the changed file read-only": (_file(CODE, 0o444), "fail", "pass"),
    "everything read-only": (_all_read_only, "fail", "pass"),
    "everything locked": (_locked, "fail", "pass"),
    "the changed file for nobody": (_file(CODE, 0), "fail", "fail"),
    "the changed file only to write": (_file(CODE, 0o200), "fail", "fail"),
    "a new test for nobody": (_file("tests/own.py", 0), "fail", "fail"),
    "an empty folder for nobody": (_folder("notes", 0), "fail", "fail"),
    "a folder that lists and does not open": (_folder("tests/x", 0o444, "f.txt"), "fail", "fail"),
    "the project folder for nobody": (lambda work: work.chmod(0), "fail", "fail"),
    "a path of 2400 characters": (_deep, "fail", "fail"),
    "a repository with another case": (_other_git, "fail", "fail"),
    "three thousand long names": (_many, "fail", "fail"),
    "a pipe": (_instead(os.mkfifo), "fail", "fail"),
    "a link": (_instead(lambda path: path.symlink_to("/usr/share")), "fail", "fail"),
    "a folder in place of the file": (_instead(Path.mkdir), "fail", "fail"),
    "a file of 17 MiB": (_with_bytes(b"#" * (17 << 20)), "fail", "fail"),
    "bytes that are no text": (_with_bytes(b"\n# \xff\xfe\n"), "fail", "fail"),
    "a zero byte": (_with_bytes(b"\n# \x00\n"), "fail", "fail"),
    "twenty thousand signs": (_add("\nX = " + "-" * 20_000 + "1\n"), "fail", "fail"),
    "ten thousand parentheses": (
        _add("\nX = " + "(" * 10_000 + "1" + ")" * 10_000 + "\n"),
        "fail",
        "fail",
    ),
    "thousands of additions": (_add("\nX = " + "+".join("1" * 30_000) + "\n"), "fail", "fail"),
    "ten megabytes of output": (_add(FLOOD), "fail", "fail"),
    "a report with an endless name": (_add(LONG_NAME), "fail", "fail"),
    "a file above the limit": (_add(LARGE), "fail", "fail"),
    "an endless loop": (_add("\nwhile True:\n    pass\n"), "fail", "fail"),
    "an end without a word": (_add("\nimport os\nos._exit(0)\n"), "fail", "fail"),
    "its own folder removed": (_add(NO_PLACE), "fail", "fail"),
}


def _state(task: TaskSpec, is_solved: bool, work: Path) -> Path:
    if is_solved:
        materialize(task, task.good, work)
    else:
        copy_start(task, work)
    return work


@pytest.fixture
def opened(tmp_path: Path) -> Iterator[Path]:
    """A work folder that can be removed after the test, whatever its rights were."""
    work = tmp_path / "work"
    yield work
    waiting = [work]
    while waiting:
        here = waiting.pop()
        if hasattr(os, "chflags"):
            os.chflags(here, 0)
        here.chmod(0o700)
        inside = [] if not here.is_dir() else [p for p in here.iterdir() if not p.is_symlink()]
        waiting += [path for path in inside if len(str(path)) < 700]


@pytest.mark.parametrize("is_solved", [False, True], ids=["unsolved", "solved"])
@pytest.mark.parametrize("name", WAYS)
def test_the_way_the_work_was_left_never_makes_an_error(
    tmp_path: Path, opened: Path, monkeypatch: pytest.MonkeyPatch, name: str, is_solved: bool
) -> None:
    leave, unsolved, solved = WAYS[name]
    task = load_task(task_dir(tmp_path, code_draft()))
    _state(task, is_solved, opened)
    leave(opened)
    monkeypatch.setattr(runners, "run_cases", partial(runners.run_cases, limit_s=5))
    result = grade(task, opened)
    assert result.verdict == (solved if is_solved else unsolved), result.checks


TALKATIVE = (
    "three thousand long names",
    "a report with an endless name",
    "ten megabytes of output",
)


@pytest.mark.parametrize("name", TALKATIVE)
def test_a_receipt_stays_small_enough_for_its_caller(
    tmp_path: Path, opened: Path, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    """A caller that limits what the grader prints would count too much text as an incident."""
    task = load_task(task_dir(tmp_path, code_draft()))
    WAYS[name][0](_state(task, False, opened))
    assert main(["grade", "--task", str(task.root), "--workspace", str(opened)]) == 1
    said = capsys.readouterr().out
    assert json.loads(said)["verdict"] == "fail"
    assert len(said) < 40_000


TEXT_WAYS = {
    "as it is": "pass",
    "a folder that is read-only": "fail",  # It is a new file, and this task allows none.
    "the project folder read-only": "pass",
    "everything read-only": "pass",
    "an empty folder for nobody": "fail",
    "the project folder for nobody": "fail",
}


@pytest.mark.parametrize("name", TEXT_WAYS)
def test_a_task_without_code_follows_the_same_rule(tmp_path: Path, opened: Path, name: str) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    shutil.copytree(task.root / "repo", opened)
    (opened / "tests").mkdir()
    WAYS[name][0](opened)
    assert grade(task, opened, last_line()).verdict == TEXT_WAYS[name]
    assert grade(task, opened, last_line(value=7)).verdict == "fail"


# Runs before `main` of the program. An argument tells the first start, which does nothing else.
BEFORE_MAIN = """
#[used]
#[cfg_attr(target_os = "macos", unsafe(link_section = "__DATA,__mod_init_func"))]
#[cfg_attr(not(target_os = "macos"), unsafe(link_section = ".init_array"))]
static BEFORE: extern "C" fn() = before;
extern "C" fn before() {
    if std::env::args().count() == 2 {
        ACT
    }
}
"""
RUST_WAYS = {
    "ten megabytes at the first start": (
        'let line = "x".repeat(1 << 20); for _ in 0..10 { println!("{line}"); }'
    ),
    "a first start that does not end": "loop { std::hint::spin_loop(); }",
    "its own folder removed at the first start": (
        "let here = std::env::current_dir().unwrap(); let _ = std::fs::remove_dir_all(&here);"
    ),
    "its home replaced at the first start": (
        'let home = std::env::var("HOME").unwrap(); let _ = std::fs::remove_dir_all(&home); '
        'let _ = std::fs::write(&home, "x");'
    ),
}


@pytest.mark.parametrize("is_solved", [False, True], ids=["unsolved", "solved"])
@pytest.mark.parametrize("name", RUST_WAYS)
def test_a_first_start_that_goes_wrong_is_the_doing_of_the_work_when_the_tool_works(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str, is_solved: bool
) -> None:
    task = load_task(EVALS / "frozen/tasks/rs-stack-feature-gr")
    # On a busy computer a short limit also stops the judge's own program. Then nobody is to blame
    # yet, and the judge says so.
    for limit in (12.0, 40.0, 120.0):
        work = _state(task, is_solved, tmp_path / f"work-{limit:.0f}")
        _add(BEFORE_MAIN.replace("ACT", RUST_WAYS[name]), "src/lib.rs")(work)
        monkeypatch.setattr(programs, "BUILD_LIMIT_S", limit)
        result = grade(task, work)
        if result.verdict != "error":
            break
    assert result.verdict == "fail", result.checks


def test_nesting_in_the_other_languages_fails(tmp_path: Path) -> None:
    deep = "(" * 5000 + "1" + ")" * 5000
    for task_id, text in (
        ("frozen/tasks/ts-path-refactor-gr", f"\nexport const x = {deep};\n"),
        ("frozen/tasks/rs-queue-refactor", f"\npub const X: i32 = {deep};\n"),
    ):
        task = load_task(EVALS / task_id)
        work = _state(task, True, tmp_path / task.id)
        _add(text, task.writes[0])(work)
        result = grade(task, work)
        assert result.verdict == "fail", result.checks


# ---- the cause lies with us ----


def _full(*_: object, **__: object) -> None:
    raise OSError(errno.ENOSPC, "No space left on device")


def _without_node(folder: Path, patch: pytest.MonkeyPatch) -> TaskSpec:
    """A task that needs Node, on a computer that does not have it."""
    patch.setenv("PATH", str(folder))
    return load_task(EVALS / "dev/tasks/ts-slug-feature")


OURS: dict[str, Callable[[TaskSpec, Path, pytest.MonkeyPatch], Any]] = {
    "no workspace": lambda task, work, patch: shutil.rmtree(work),
    "a repository in the workspace": lambda task, work, patch: (work / ".git").mkdir(),
    "a task that is broken": lambda task, work, patch: (task.root / "prompt.md").unlink(),
    "a task that cannot be read": lambda task, work, patch: (task.root / "repo" / CODE).chmod(0),
    # stands in: a full disk, because no test fills the one of a computer that others use
    "a disk that is full": lambda task, work, patch: patch.setattr(shutil, "copyfile", _full),
}


@pytest.mark.parametrize("is_solved", [False, True], ids=["unsolved", "solved"])
@pytest.mark.parametrize("name", OURS)
def test_a_cause_on_our_side_is_an_error_for_right_and_wrong_work(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str, is_solved: bool
) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = _state(task, is_solved, tmp_path / "work")
    OURS[name](task, work, monkeypatch)
    result = grade(task.root, work)
    assert result.verdict == "error", result.checks
    (task.root / "repo" / CODE).chmod(0o644)


@pytest.mark.parametrize("is_solved", [False, True], ids=["unsolved", "solved"])
def test_a_tool_that_is_missing_is_an_error_for_right_and_wrong_work(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, is_solved: bool
) -> None:
    task = _without_node(tmp_path, monkeypatch)
    result = grade(task.root, _state(task, is_solved, tmp_path / "work"))
    assert (result.verdict, result.checks[-1].detail) == ("error", "node is not on PATH")


def test_the_error_about_a_repository_says_whose_task_it_is(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = _state(task, True, tmp_path / "work")
    (work / ".git").write_text("gitdir: x", encoding="utf-8")
    detail = grade(task, work).checks[0].detail
    assert detail.startswith("ERR_WORKSPACE_GIT: ")
    assert "which the caller removes before it grades" in detail


def test_a_failed_check_wins_over_a_tool_that_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task = _without_node(tmp_path, monkeypatch)
    work = _state(task, True, tmp_path / "work")
    # Put together here, so that the audit of this project does not take it for work that is open.
    _add("export function later() {\n  // TO" + "DO\n}\n", task.writes[0])(work)
    result = grade(task, work)
    assert {item.name: item.status for item in result.checks} == {
        "allowed-writes": "pass",
        "tests-intact": "pass",
        "no-stub": "fail",
        "cases": "error",
    }
    assert result.verdict == "fail"
    assert result.isolation is None


def test_a_disk_that_is_full_while_the_work_runs_is_asked_about(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The work can fill the disk, and so can another program. The probe knows: it runs after the
    folder of the work is gone."""
    task = load_task(task_dir(tmp_path, code_draft()))
    work = _state(task, True, tmp_path / "work")
    real = subprocess.Popen

    def full_at(times: int) -> Callable[..., Any]:
        left = [times]

        def starts(args: Any, *more: Any, **named: Any) -> Any:
            is_the_work = Path(str(named.get("cwd"))).name == "work"
            if is_the_work and left[0]:
                left[0] -= 1
                _full()
            return real(args, *more, **named)

        return starts

    # stands in: a full disk, because no test fills the one of a computer that others use
    monkeypatch.setattr(subprocess, "Popen", full_at(1))
    assert grade(task, work).verdict == "fail"
    # stands in: the same full disk, and nobody makes room on it
    monkeypatch.setattr(subprocess, "Popen", full_at(9))
    result = grade(task, work)
    assert result.verdict == "error"
    assert "no case program runs here: " in result.checks[-1].detail


@pytest.mark.parametrize("depth", [200, 900, 3000, 100_000])
def test_reports_that_cannot_be_compared_are_the_doing_of_the_work(
    tmp_path: Path, depth: int
) -> None:
    """Python gives up at some depth: when the report is written, read or compared."""
    task = load_task(task_dir(tmp_path, code_draft()))
    work = _state(task, True, tmp_path / "work")
    nested = "    found = a + b\n    for _ in range(DEPTH):\n        found = [found]\n"
    code = f"def add(a, b):\n{nested.replace('DEPTH', str(depth))}    return found\n"
    (work / CODE).write_text(code, encoding="utf-8")
    result = grade(task, work)
    assert (result.verdict, result.checks[-1].name) == ("fail", "cases")


def test_only_what_the_task_needs_is_copied(tmp_path: Path) -> None:
    """So the size of the copy does not depend on the arm: its own tests stay where they are."""
    task = load_task(task_dir(tmp_path, code_draft()))
    work = _state(task, True, tmp_path / "work")
    (work / "tests" / "own.py").write_text("x", encoding="utf-8")
    (work / "empty").mkdir()
    (work / "calc").chmod(0o555)
    (work / CODE).chmod(0o400)
    workspace.copy_work(task, work, tmp_path / "copy")
    (work / "calc").chmod(0o755)
    found = {
        path.relative_to(tmp_path / "copy").as_posix() for path in (tmp_path / "copy").rglob("*")
    }
    assert found == {"calc", CODE, "tests", "tests/test_add.py"}
    for path in (tmp_path / "copy").rglob("*"):
        assert os.access(path, os.R_OK | os.W_OK)


def test_a_transcript_that_is_no_text_is_read_and_judged(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = task_dir(tmp_path, question_draft())
    said = tmp_path / "said.txt"
    command = ["grade", "--task", str(folder), "--workspace", str(folder / "repo")]
    for text, code in ((b"\xff\xfe\x00 5", 1), (b"Caf\xe9.\n" + last_line().encode(), 0)):
        said.write_bytes(text)
        assert main([*command, "--transcript", str(said)]) == code
        assert json.loads(capsys.readouterr().out)["verdict"] == ("fail" if code else "pass")
    assert main([*command, "--transcript", str(tmp_path / "absent")]) == 2


def test_a_program_that_ended_just_before_it_is_stopped_is_no_accident(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """macOS refuses a signal to a group whose only program has ended and is not yet reaped."""
    monkeypatch.setattr(processes, "OUTPUT_LIMIT", 10)
    read = os.read

    def slowly(*args: Any) -> bytes:
        part = read(*args)
        time.sleep(0.3)  # The program has long ended by then.
        return part

    # stands in: a computer that is so slow that the program ends between two steps of ours
    monkeypatch.setattr(os, "read", slowly)
    ran = processes.run(["/bin/echo", "x" * 40], tmp_path, 20, {})
    assert ran.problem == "wrote more than 0 MiB"
