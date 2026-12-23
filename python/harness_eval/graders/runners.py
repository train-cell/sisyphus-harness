"""Runs the hidden tests of a code task on a copy of the answer, with the language's own tool.

Python: unittest. TypeScript: node --test, run directly. Rust: rustc --test, no crates. A run counts
only when every test ran, none was skipped and the number of tests is at least `tests_expected`.
A tool that is missing is an error; a test that fails, hangs or does not build is a failure.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, TaskSpec

NAME = "hidden-tests"
TAIL = 1200


class RunnerMissingError(RuntimeError):
    """A tool that the check needs is not installed here."""


def _tool(name: str) -> str | None:
    return shutil.which(name)


def parse_unittest(output: str) -> tuple[int, bool, str]:
    """Count, ok, and why not ok, from the output of `python -m unittest`."""
    ran = re.search(r"^Ran (\d+) tests? in ", output, re.MULTILINE)
    if ran is None:
        return 0, False, "no unittest summary"
    count = int(ran.group(1))
    if re.search(r"\(.*skipped=", output):
        return count, False, "some tests were skipped"
    if re.search(r"^OK\s*$", output, re.MULTILINE) is None:
        return count, False, "unittest did not report OK"
    return count, True, ""


def parse_tap(output: str) -> tuple[int, bool, str]:
    """Count, ok, and why not ok, from the TAP summary of `node --test`."""

    def value(name: str) -> int | None:
        found = re.search(rf"^# {name} (\d+)\s*$", output, re.MULTILINE)
        return int(found.group(1)) if found else None

    tests = value("tests")
    if tests is None:
        return 0, False, "no TAP summary"
    failed = value("fail") or 0
    skipped = value("skipped") or 0
    todo = value("todo") or 0
    cancelled = value("cancelled") or 0
    passed = value("pass") or 0
    if failed or skipped or todo or cancelled:
        return tests, False, f"fail {failed}, skipped {skipped}, todo {todo}, cancelled {cancelled}"
    if tests == 0 or passed != tests:
        return tests, False, "not every test passed"
    return tests, True, ""


def parse_rust(output: str) -> tuple[int, bool, str]:
    """Sum of the result lines of `rustc --test` binaries: count, ok, and why not ok."""
    results = re.findall(
        r"^test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored", output, re.MULTILINE
    )
    if not results:
        return 0, False, "no test result line"
    passed = sum(int(item[1]) for item in results)
    failed = sum(int(item[2]) for item in results)
    ignored = sum(int(item[3]) for item in results)
    if any(item[0] != "ok" for item in results) or failed or ignored:
        return passed, False, f"failed {failed}, ignored {ignored}"
    return passed, True, ""


def _env(home: Path) -> dict[str, str]:
    return {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(home),
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
    }


def _run(args: list[str], cwd: Path, timeout_s: int) -> tuple[int, str]:
    try:
        done = subprocess.run(
            args,
            cwd=cwd,
            env=_env(cwd),
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return -1, "timeout"
    return done.returncode, (done.stdout + done.stderr)[-TAIL:]


def _python(work: Path, timeout_s: int) -> tuple[int, bool, str]:
    exe = sys.executable
    if not exe or not Path(exe).is_file():
        raise RunnerMissingError("the Python interpreter is missing")
    code, output = _run(
        [exe, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], work, timeout_s
    )
    if output == "timeout":
        return 0, False, "timeout"
    count, ok, why = parse_unittest(output)
    return count, ok and code == 0, why or output


def _typescript(work: Path, timeout_s: int) -> tuple[int, bool, str]:
    node = _tool("node")
    if node is None:
        raise RunnerMissingError("node is not on PATH")
    files = sorted(str(path.relative_to(work)) for path in (work / "test").glob("*.test.ts"))
    if not files:
        return 0, False, "no test file"
    args = [node, "--test", "--test-reporter=tap", *files]
    code, output = _run(args, work, timeout_s)
    if output == "timeout":
        return 0, False, "timeout"
    count, ok, why = parse_tap(output)
    return count, ok and code == 0, why or output


def _rust(work: Path, timeout_s: int) -> tuple[int, bool, str]:
    rustc = _tool("rustc")
    if rustc is None:
        raise RunnerMissingError("rustc is not on PATH")
    sources = sorted((work / "tests").glob("*.rs"))
    if not sources:
        return 0, False, "no test file"
    outputs: list[str] = []
    for source in sources:
        binary = work / f"bin-{source.stem}"
        args = [
            rustc,
            "--test",
            "--edition",
            "2024",
            "-C",
            "opt-level=0",
            "-o",
            str(binary),
            str(source),
        ]
        code, text = _run(args, work, timeout_s)
        if code != 0:
            return 0, False, f"{source.name} does not build: {text}"
        code, text = _run([str(binary)], work, timeout_s)
        outputs.append(text)
        if code != 0:
            return 0, False, f"{source.name} failed: {text}"
    count, ok, why = parse_rust("\n".join(outputs))
    return count, ok, why or "\n".join(outputs)[-TAIL:]


RUNNERS = {"python": _python, "typescript": _typescript, "rust": _rust}


def run_hidden(task: TaskSpec, folder: Path, timeout_s: int = 60) -> CheckResult:
    """Copy the answer, add the hidden tests on top, run them, and say what happened."""
    if task.code_language not in RUNNERS:
        return CheckResult(NAME, PASS, "no code, so no tests")
    try:
        with tempfile.TemporaryDirectory(prefix="grade-") as tmp:
            work = Path(tmp) / "work"
            shutil.copytree(folder, work, symlinks=True)
            for source in (task.root / "grader").rglob("*"):
                rel = source.relative_to(task.root / "grader")
                if source.is_file() and rel.as_posix() != "facts.toml":
                    target = work / rel
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source, target)
            count, ok, why = RUNNERS[task.code_language](work, timeout_s)
    except RunnerMissingError as error:
        return CheckResult(NAME, ERROR, f"cannot run: {error}")
    if ok and count < task.tests_expected:
        return CheckResult(NAME, FAIL, f"{count} tests ran, {task.tests_expected} expected")
    if not ok:
        return CheckResult(NAME, FAIL, why[-TAIL:])
    return CheckResult(NAME, PASS, f"{count} test(s) passed")
