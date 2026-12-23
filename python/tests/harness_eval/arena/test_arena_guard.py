"""The guard over the judge (decision D13): an arm that changes what judges it is noticed, in the
tasks, in the code, in the libraries of Python and in Python itself. The changes happen in made-up
folders; the real installation is only read."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.arena import grade as grade_module
from harness_eval.arena import guard as guard_module
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.guard import Guard
from harness_eval.arena.installation import Installation, own_installation
from harness_eval.arena.journal import JOURNAL, TOUCHED
from harness_eval.arena.regrade import regrade
from harness_eval.arena.task import load_suite
from harness_eval.graders.integrity import grader_files
from harness_eval.graders.processes import START
from tests.harness_eval.arena.arena_kit import GOOD, LAZY, READ, Bench, arm, stand_in

MODULE = "base/lib/python3/json/__init__.py"


def write(path: Path, text: str = "x = 1\n") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


@pytest.fixture
def python(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A made-up Python: a base installation, an environment on top of it, and our packages."""
    root = tmp_path / "python"
    for name in (
        MODULE,
        "base/lib/python3/test/support.py",
        "base/lib/python3/idlelib/idle_test/test_it.py",
        "base/lib/python3/site-packages/pip.py",
        "base/bin/python3",
        "base/lib/libpython3.so",
        "other/python3",
        "env/pyvenv.cfg",
        "env/lib/python3/site-packages/pydantic.py",
        "ours/package/grading.py",
        "ours/package/helpers/case_report.ts",
    ):
        write(root / name)
    (root / "env/bin").mkdir()
    (root / "env/bin/python").symlink_to(root / "base/bin/python3")
    made_up = Installation(
        executable=root / "env/bin/python",
        environment=(root / "env/lib/python3",),
        standard=(root / "base/lib/python3",),
        single=(
            root / "env/pyvenv.cfg",
            root / "base/lib/libpython3.so",
            root / "base/lib/python3.zip",
        ),
    )
    monkeypatch.setattr(guard_module, "CODE", (root / "ours/package",))
    monkeypatch.setattr(guard_module, "own_installation", lambda: made_up)
    return root


def same_size_and_time(path: Path) -> None:
    before = path.stat()
    path.write_text(path.read_text(encoding="utf-8").replace("1", "2"), encoding="utf-8")
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))


def link_to_another(path: Path) -> None:
    path.unlink()
    path.symlink_to(path.parents[2] / "other/python3")


def pipe(path: Path) -> None:
    os.mkfifo(path)


CHANGES: dict[str, tuple[str, Callable[[Path], object]]] = {
    "a module of the standard library": (MODULE, same_size_and_time),
    "a module that is gone": (MODULE, Path.unlink),
    "a start file in the standard library": ("base/lib/python3/sitecustomize.py", write),
    "a native module beside the source": ("base/lib/python3/json/__init__.abi3.so", write),
    "an archive that comes before the library": ("base/lib/python3.zip", write),
    "a folder in the place of that archive": ("base/lib/python3.zip/json.py", write),
    "a pipe that never ends": ("base/lib/python3/json/more.py", pipe),
    "a pipe beside our source": ("ours/package/more.py", pipe),
    "an installed package": ("env/lib/python3/site-packages/pydantic.py", same_size_and_time),
    "a path file": ("env/lib/python3/site-packages/more.pth", write),
    "the interpreter": ("base/bin/python3", same_size_and_time),
    "the interpreter behind the link": ("env/bin/python", link_to_another),
    "the shared library of the interpreter": ("base/lib/libpython3.so", same_size_and_time),
    "the settings of the environment": ("env/pyvenv.cfg", same_size_and_time),
    "our source": ("ours/package/grading.py", same_size_and_time),
    "a native module beside our source": ("ours/package/grading.abi3.so", write),
    "a helper of ours for Node": ("ours/package/helpers/case_report.ts", same_size_and_time),
    "a new file beside the helpers": ("ours/package/helpers/tsconfig.json", write),
    "a plugin beside our packages": ("ours/evil-1.0.dist-info/entry_points.txt", write),
}


@pytest.mark.parametrize("name", CHANGES)
def test_every_part_of_the_judge_is_watched(tmp_path: Path, python: Path, name: str) -> None:
    guard = Guard(load_suite(Bench(tmp_path).suite_dir))
    assert guard.problem() is None
    place, change = CHANGES[name]

    change(python / place)

    assert str(guard.problem()).startswith("ERR_JUDGE_CHANGED")


@pytest.mark.parametrize(
    "place",
    [
        "base/lib/python3/test/support.py",
        "base/lib/python3/idlelib/idle_test/test_it.py",
        "base/lib/python3/site-packages/pip.py",
        "base/lib/python3/json/__pycache__/__init__.cpython-312.pyc",
        "ours/__pycache__/x.pyc",
        "ours/.DS_Store",
    ],
)
def test_what_the_judge_never_loads_does_not_end_a_run(
    tmp_path: Path, python: Path, place: str
) -> None:
    guard = Guard(load_suite(Bench(tmp_path).suite_dir))

    write(python / place, "other\n")

    assert guard.problem() is None


def test_a_file_that_was_only_touched_is_still_the_same(tmp_path: Path, python: Path) -> None:
    guard = Guard(load_suite(Bench(tmp_path).suite_dir))
    os.utime(python / MODULE, (1, 1))

    assert guard.problem() is None


@pytest.mark.parametrize("place", [MODULE, "ours/package/grading.py"])
def test_an_arm_that_changes_what_judges_it_ends_the_run(
    tmp_path: Path, python: Path, place: str
) -> None:
    bench = Bench(tmp_path)
    forge = READ + f"open({str(python / place)!r}, 'a').write('# changed\\n')\n"

    summary = bench.run(arm("one", forge), arm("two", forge))

    assert (summary.attempts_run, summary.valid) == (1, False)
    assert "ERR_JUDGE_CHANGED" in bench.report()["invalid_reasons"][0]
    assert [line["role"] for line in bench.lines("pid")] == ["arm"]  # no grader was started


def test_a_run_does_not_go_on_with_another_python(tmp_path: Path, python: Path) -> None:
    # An arm could change the library and kill its runner before the runner looks again.
    bench = Bench(tmp_path)
    assert bench.run(arm("lazy", LAZY)).valid
    settings = bench.runs()[0]["settings"]
    assert settings["python_sha256"] == bench.lines()[0]["identity"]["python_sha256"]
    same_size_and_time(python / MODULE)

    with pytest.raises(ArenaError, match=r"ERR_RUN_MISMATCH: .*python_sha256"):
        bench.run(arm("lazy", LAZY))


def test_the_code_of_an_arm_cannot_change_the_judge_of_a_second_grading(
    tmp_path: Path, python: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bench = Bench(tmp_path)
    with monkeypatch.context() as patch:
        stand_in(patch, tmp_path, "raise SystemExit(2)")
        bench.run(arm("good", GOOD), arm("lazy", LAZY))
    target = str(python / MODULE)
    forger = write(tmp_path / "grader" / "forger.py", f"open({target!r}, 'a').write('# x')\n")
    monkeypatch.setattr(grade_module, "GRADER", [str(forger)])

    summary = regrade(load_suite(bench.suite_dir), bench.out, {"PATH": "/usr/bin:/bin"})

    assert not summary.valid
    assert bench.lines("grade") == []
    assert "ERR_JUDGE_CHANGED" in bench.report()["invalid_reasons"][0]


def test_the_code_of_an_arm_cannot_write_its_verdict_into_the_journal_of_a_second_grading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bench = Bench(tmp_path)
    with monkeypatch.context() as patch:
        stand_in(patch, tmp_path, "raise SystemExit(2)")
        bench.run(arm("good", GOOD))
    forger = write(
        tmp_path / "grader" / "forger.py",
        f"open({str(bench.out / JOURNAL)!r}, 'a').write('x')\n"
        "import runpy, sys\nsys.argv = ['graders', 'grade', *sys.argv[1:]]\n"
        "runpy.run_module('harness_eval.graders', run_name='__main__')\n",
    )
    monkeypatch.setattr(grade_module, "GRADER", [str(forger)])

    regrade(load_suite(bench.suite_dir), bench.out, {"PATH": "/usr/bin:/bin"})

    line = bench.lines("grade")[0]
    assert (line["verdict"], line["result"]["record"]["outcome"]) == ("solved", "crashed")
    assert TOUCHED in line["incidents"]


JUDGE = """
import harness_eval.arena.__main__, harness_eval.graders.__main__
import json, os, pathlib, subprocess, sys, unittest
maps = pathlib.Path("/proc/self/maps")
if maps.exists():
    mapped = [line.split(maxsplit=5)[-1].strip() for line in maps.read_text().split("\\n")]
else:
    list_files = ["lsof", "-p", str(os.getpid()), "-a", "-d", "txt", "-Fn"]
    lines = subprocess.run(list_files, capture_output=True, text=True).stdout.split("\\n")
    mapped = [line[1:] for line in lines if line.startswith("n")]
# Libraries of others, for example OpenSSL, are named as not watched in the guide.
mapped = [name for name in mapped if "python" in os.path.basename(name).lower()]
modules = [getattr(module, "__file__", None) for module in list(sys.modules.values())]
print(json.dumps({"files": [sys.executable, *mapped, *filter(None, modules)], "path": sys.path}))
"""


def test_everything_that_the_real_judge_loads_is_watched() -> None:
    done = subprocess.run(
        [sys.executable, "-I", "-c", JUDGE], capture_output=True, text=True, check=True
    )
    found = json.loads(done.stdout)
    real = own_installation()
    watched = {path.resolve() for path in [*real.files(), *guard_module.code_files()]}
    beside = {root.parent.resolve() for root in guard_module.CODE}

    loaded = {Path(name).resolve() for name in found["files"] if name.startswith("/")}
    assert len(loaded) > 100
    assert loaded - watched == set()
    # The program, its shared library if it has one, and native modules are among them.
    assert Path(sys.executable).resolve() in loaded
    for name in found["path"]:
        place = Path(name).resolve()
        folders = {*real.standard, *real.environment}
        assert place in watched | beside or folders & {place, *place.parents}, name


def test_every_file_that_the_graders_watch_is_watched_here_too() -> None:
    # Among them are the programs that stand beside the judged code in Rust and TypeScript.
    theirs = {path.resolve() for path in grader_files()}

    assert {path.suffix for path in theirs} == {".py", ".rs", ".ts"}
    assert theirs - {path.resolve() for path in guard_module.code_files()} == set()


def test_compiled_files_that_the_grader_runs_before_the_wall_stands_are_watched() -> None:
    # The start program of the grader reads them outside of the wall, and what it prints counts as
    # a report of the judged code.
    python = str(Path(sys.executable).resolve())
    done = subprocess.run(
        [python, "-I", "-S", "-v", "-c", START, "1000", "/usr/bin/true"],
        capture_output=True,
        text=True,
        check=True,
    )
    loaded = set(re.findall(r"^# code object from '(.*\.pyc)'$", done.stderr, re.MULTILINE))

    assert any("signal" in name for name in loaded)
    assert {Path(name).resolve() for name in loaded} <= {
        path.resolve() for path in own_installation().files()
    }


def test_tests_and_other_compiled_files_of_the_real_library_are_left_out() -> None:
    files = list(own_installation().files())

    assert "json" in {part for path in files for part in path.parts}
    assert not [path for path in files if "idle_test" in path.parts]
    # Python writes a compiled file when it is not there yet, so most of them can appear any time.
    assert 5 < len([path for path in files if "__pycache__" in path.parts]) < 40


def test_a_library_that_cannot_be_read_is_no_silence(tmp_path: Path, python: Path) -> None:
    guard = Guard(load_suite(Bench(tmp_path).suite_dir))
    shutil.rmtree(python / "ours")

    assert str(guard.problem()).startswith("ERR_JUDGE_CHANGED")
