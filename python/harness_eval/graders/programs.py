"""How each language runs the cases of a task, and its visible tests, behind the wall.

Every program gets the real path of its tool, a folder of its own, and an environment with nothing
of the caller in it.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from harness_eval.graders.processes import Ran, RunnerError, clean_env, run
from harness_eval.graders.sandbox import Box, Tool

HELPERS = Path(__file__).with_name("helpers")
BUILD_LIMIT_S = 120.0
RUST_LIBRARY = "src/lib.rs"
RUST_MAIN = "case_main.rs"
RUST_FLAGS = ("--edition", "2024", "-C", "debuginfo=0", "-A", "warnings")
# Started with an argument the program does nothing. macOS inspects a new program at its first
# start, which can take long on a busy machine, and that is not the time of the answer.
RUST_MAIN_TEXT = """mod case_report;
mod cases;

fn main() {
    if std::env::args().count() == 1 {
        cases::cases();
    }
}
"""


@dataclass(frozen=True)
class Room:
    """One run: `folder` is all that the judged code can write, and `work` in it holds the copy of
    the answer, the case program and the helper."""

    folder: Path
    work: Path
    box: Box
    tool: Tool
    limit_s: float

    def start(self, args: Sequence[str], limit_s: float | None = None) -> Ran:
        """Start judged code, or a program that reads it. It can start no other one."""
        command = [*self.box.alone, *args]
        return run(command, self.work, limit_s or self.limit_s, clean_env(self.folder))

    def build(self, args: Sequence[str]) -> Ran:
        """Start the compiler, which starts the linker."""
        command = [*self.box.build, str(self.tool.program), *args]
        return run(command, self.work, BUILD_LIMIT_S, clean_env(self.folder))


@dataclass(frozen=True)
class Language:
    """`cases` and `tests` start the programs. `passed` finds the number of passed visible tests.
    `probe` is a case program without judged code, to tell a broken tool from a broken answer."""

    suffix: str
    tool: Callable[[], Tool]
    cases: Callable[[Room], Ran]
    tests: Callable[[Room, Sequence[str]], Ran]
    passed: re.Pattern[str]
    probe: str

    @property
    def case_file(self) -> str:
        return f"cases{self.suffix}"

    @property
    def helper(self) -> str:
        return f"case_report{self.suffix}"


# ---- Python ----


def _python_tool() -> Tool:
    """The interpreter below a virtual environment, whose own folder is part of the repository."""
    return Tool(Path(sys.executable).resolve(), Path(sys.base_prefix).resolve())


def _python(room: Room) -> list[str]:
    return [str(room.tool.program), "-E", "-s", "-S", "-B"]


def _python_cases(room: Room) -> Ran:
    return room.start([*_python(room), "cases.py"])


def _python_tests(room: Room, files: Sequence[str]) -> Ran:
    return room.start([*_python(room), "-m", "unittest", *files])


# ---- TypeScript ----


def _found(name: str) -> Path:
    path = shutil.which(name)
    if path is None:
        raise RunnerError(f"{name} is not on PATH")
    return Path(path).resolve()


def _node_tool() -> Tool:
    program = _found("node")
    return Tool(program, program.parent.parent)


def _node_cases(room: Room) -> Ran:
    return room.start([str(room.tool.program), "--no-warnings", "cases.ts"])


def _node_tests(room: Room, files: Sequence[str]) -> Ran:
    flags = ["--no-warnings", "--test", "--test-isolation=none", "--test-reporter=tap"]
    return room.start([str(room.tool.program), *flags, *files])


# ---- Rust ----


@lru_cache(maxsize=1)
def _rust_tool() -> Tool:
    """The compiler itself. `rustc` on PATH can be a proxy that reads settings of the home."""
    asked = subprocess.run(
        [str(shutil.which("rustc") or _found("rustc")), "--print", "sysroot"],
        capture_output=True,
        text=True,
        timeout=BUILD_LIMIT_S,
        check=False,
    )
    root = Path(asked.stdout.strip() or "/").resolve()
    if asked.returncode != 0 or not (root / "bin" / "rustc").is_file():
        raise RunnerError(f"rustc does not name its folder: {asked.stderr[-300:]}")
    return Tool((root / "bin" / "rustc").resolve(), root)


def _not_built(built: Ran) -> Ran:
    return Ran(built.code, built.text, f"does not build{built.problem and ': '}{built.problem}")


def _rust_run(room: Room, program: Path, nothing: str) -> Ran:
    """Run a new program, after a first start with an argument that makes it do nothing. Code of
    the answer can run before `main`, so a problem of the first start is a problem of the run."""
    first = room.start([str(program), nothing], BUILD_LIMIT_S)
    if first.problem:
        return first._replace(problem=f"the first start of the program {first.problem}")
    return room.start([str(program)])


def _rust_cases(room: Room) -> Ran:
    """The answer is a crate of its own, so its macros and private parts do not reach the cases."""
    library, program = room.folder / "libapp.rlib", room.folder / "cases"
    crate = ["--crate-type", "rlib", "--crate-name", "app", "-o", str(library), RUST_LIBRARY]
    built = room.build([*RUST_FLAGS, *crate])
    if built.code != 0:
        return _not_built(built)
    (room.work / RUST_MAIN).write_text(RUST_MAIN_TEXT, encoding="utf-8")
    built = room.build([*RUST_FLAGS, "--extern", f"app={library}", "-o", str(program), RUST_MAIN])
    return _rust_run(room, program, "nothing") if built.code == 0 else _not_built(built)


def _rust_tests(room: Room, files: Sequence[str]) -> Ran:
    said = ""
    for number, rel in enumerate(files):
        program = room.folder / f"tests{number}"
        built = room.build([*RUST_FLAGS, "--test", "-o", str(program), rel])
        if built.code != 0:
            return _not_built(built)
        ran = _rust_run(room, program, "--list")
        said += ran.text
        if ran.code != 0 or ran.problem:
            return Ran(ran.code, said, ran.problem)
    return Ran(0, said, "")


LANGUAGES = {
    "python": Language(
        suffix=".py",
        tool=_python_tool,
        cases=_python_cases,
        tests=_python_tests,
        passed=re.compile(r"^Ran (\d+) tests? in ", re.MULTILINE),
        probe='from case_report import report\n\nreport("probe", lambda: 1)\n',
    ),
    "typescript": Language(
        suffix=".ts",
        tool=_node_tool,
        cases=_node_cases,
        tests=_node_tests,
        passed=re.compile(r"^# pass (\d+)$", re.MULTILINE),
        probe='import { report } from "./case_report.ts";\n\nawait report("probe", () => 1);\n',
    ),
    "rust": Language(
        suffix=".rs",
        tool=_rust_tool,
        cases=_rust_cases,
        tests=_rust_tests,
        passed=re.compile(r"^test result: ok\. (\d+) passed", re.MULTILINE),
        probe='pub fn cases() {\n    crate::case_report::report("probe", || 1);\n}\n',
    ),
}
