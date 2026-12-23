"""Runs the hidden tests of a task on a copy of the answer, and judges what the run really did.

A pass needs three things. A canary, a test with a random name added to this run, must fail with a
random word. Every test of the task (visible and hidden) must be reported exactly once, by name,
and passed. The run must not end early. Text that a test process prints is not evidence on its own,
because the judged code runs in the same process: the changed-files check refuses the common tricks,
and the canary and the names catch the rest. Until the sandbox of M1.7 this is a deliberate limit.
"""

from __future__ import annotations

import ast
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import NamedTuple

from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, TaskSpec
from harness_eval.graders.workspace import BUILD_PRODUCTS

NAME = "hidden-tests"
TAIL = 1200
NOT_TRUSTED = "ERR_TEST_RUN_NOT_TRUSTED"
TRUSTED_PYTHON = Path(__file__).with_name("trusted_unittest.py")
TS_TITLE = re.compile(r'\btest\(\s*"([^"]+)"')
TS_LINE = re.compile(r"^\s*(not ok|ok) \d+ - (.+?)\s*(?:# ([A-Z]+)\b.*)?$", re.MULTILINE)
RUST_TEST = re.compile(r"#\[test\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?fn\s+(\w+)")
RUST_LINE = re.compile(r"^test (\w+) \.\.\. (ok|FAILED|ignored)\b", re.MULTILINE)
RUST_STATUS = {"ok": "pass", "FAILED": "fail", "ignored": "skip"}
CANARY_TS = (
    'import {{ test }} from "node:test";\nimport assert from "node:assert/strict";\n\n'
    'test("{name}", () => {{\n  assert.fail("{word}");\n}});\n'
)


class RunnerMissingError(RuntimeError):
    """A tool that the run needs is not installed."""


class Outcome(NamedTuple):
    status: str
    message: str


@dataclass
class Trusted:
    """What one run reported. `problem` says why the run gives no verdict at all."""

    outcomes: dict[str, list[Outcome]] = field(default_factory=dict)
    output: str = ""
    problem: str = ""
    canaries: int = 1  # how many test binaries carry the canary; each must report it


class _Ran(NamedTuple):
    code: int
    text: str
    timed_out: bool


Runner = Callable[[Path, str, str, int, Path], Trusted]


def _tool(name: str) -> str | None:
    return shutil.which(name)


def _env(home: Path) -> dict[str, str]:
    return {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(home),
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
    }


def _run(args: list[str], cwd: Path, timeout_s: int, extra: Mapping[str, str]) -> _Ran:
    env = {**_env(cwd), **extra}
    try:
        done = subprocess.run(
            args, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout_s, check=False
        )
    except subprocess.TimeoutExpired:
        return _Ran(-1, f"timed out after {timeout_s} s", True)
    return _Ran(done.returncode, done.stdout + done.stderr, False)


def _python(work: Path, canary: str, word: str, timeout_s: int, workdir: Path) -> Trusted:
    exe = sys.executable
    if not exe or not Path(exe).is_file():
        raise RunnerMissingError("the Python interpreter is missing")
    result = workdir / "result.json"
    ran = _run(
        [exe, "-I", str(TRUSTED_PYTHON)],
        work,
        timeout_s,
        {
            "HARNESS_WORK": str(work),
            "HARNESS_RESULT": str(result),
            "HARNESS_CANARY": canary,
            "HARNESS_WORD": word,
        },
    )
    if ran.timed_out:
        return Trusted(problem=ran.text)
    if not result.is_file():
        return Trusted(
            output=ran.text,
            problem=f"{NOT_TRUSTED}: the run ended before it reported (exit {ran.code})",
        )
    text = result.read_text(encoding="utf-8")
    payload = json.loads(text)
    outcomes = {
        (canary if key == f"CanaryCheck.{canary}" else key): [Outcome(status, message)]
        for key, (status, message) in payload["tests"].items()
    }
    return Trusted(outcomes, output=text)


def _typescript(work: Path, canary: str, word: str, timeout_s: int, workdir: Path) -> Trusted:
    node = _tool("node")
    if node is None:
        raise RunnerMissingError("node is not on PATH")
    canary_file = work / "test" / f"zz_canary_{canary}.test.ts"
    canary_file.write_text(CANARY_TS.format(name=canary, word=word), encoding="utf-8")
    files = sorted(str(path.relative_to(work)) for path in (work / "test").glob("*.test.ts"))
    report = workdir / "report.tap"
    args = [
        node,
        "--test",
        "--test-isolation=none",
        "--test-reporter=tap",
        f"--test-reporter-destination={report}",
        *files,
    ]
    ran = _run(args, work, timeout_s, {})
    if ran.timed_out:
        return Trusted(problem=ran.text)
    if not report.is_file():
        return Trusted(
            output=ran.text, problem=f"{NOT_TRUSTED}: no report was written (exit {ran.code})"
        )
    text = report.read_text(encoding="utf-8")
    return Trusted(tap_outcomes(text, files), output=text)


def tap_outcomes(text: str, files: list[str]) -> dict[str, list[Outcome]]:
    """Read a TAP report. Any directive after '#' (for example SKIP) makes a test a skip,
    which the judge never counts as a pass."""
    outcomes: dict[str, list[Outcome]] = {}
    for match in TS_LINE.finditer(text):
        name = match.group(2).strip()
        if name in files:
            continue  # the file's own entry, not a test
        status = "skip" if match.group(3) else "pass" if match.group(1) == "ok" else "fail"
        outcomes.setdefault(name, []).append(Outcome(status, ""))
    return outcomes


def _rust(work: Path, canary: str, word: str, timeout_s: int, workdir: Path) -> Trusted:
    rustc = _tool("rustc")
    if rustc is None:
        raise RunnerMissingError("rustc is not on PATH")
    sources = sorted((work / "tests").glob("*.rs"))
    if not sources:
        return Trusted(problem="no test file")
    outcomes: dict[str, list[Outcome]] = {}
    output: list[str] = []
    for source in sources:
        panic = f'\n#[test]\nfn {canary}() {{\n    panic!("{word}");\n}}\n'
        source.write_text(source.read_text(encoding="utf-8") + panic, encoding="utf-8")
        binary = workdir / f"bin-{source.stem}"
        built = _run(
            [
                rustc,
                "--test",
                "--edition",
                "2024",
                "-C",
                "opt-level=0",
                "-o",
                str(binary),
                str(source),
            ],
            work,
            timeout_s,
            {},
        )
        if built.timed_out or built.code != 0:
            return Trusted(problem=f"{source.name} does not build: {built.text[-TAIL:]}")
        ran = _run([str(binary), "--test-threads=1"], work, timeout_s, {})
        if ran.timed_out:
            return Trusted(problem=ran.text)
        output.append(ran.text)
        for match in RUST_LINE.finditer(ran.text):
            status = RUST_STATUS[match.group(2)]
            outcomes.setdefault(match.group(1), []).append(Outcome(status, ""))
    return Trusted(outcomes, output="\n".join(output), canaries=len(sources))


RUNNERS: dict[str, Runner] = {"python": _python, "typescript": _typescript, "rust": _rust}


def expected_names(task: TaskSpec) -> frozenset[str]:
    """Every test of the task by name: the visible tests the arm sees and the hidden ones.

    Python names are Class.method; TypeScript names are the titles; Rust names are the functions.
    """
    visible = [task.root / "repo" / path for path in task.tests]
    hidden = sorted((task.root / "grader").rglob("*"))
    names: set[str] = set()
    for path in [*visible, *hidden]:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        if task.code_language == "python" and path.suffix == ".py":
            for node in ast.parse(text).body:
                if isinstance(node, ast.ClassDef):
                    names.update(
                        f"{node.name}.{item.name}"
                        for item in node.body
                        if isinstance(item, ast.FunctionDef) and item.name.startswith("test")
                    )
        elif task.code_language == "typescript" and path.name.endswith(".test.ts"):
            names.update(match.group(1) for match in TS_TITLE.finditer(text))
        elif task.code_language == "rust" and path.suffix == ".rs":
            names.update(match.group(1) for match in RUST_TEST.finditer(text))
    return frozenset(names)


def judge_canary(trusted: Trusted, canary: str, word: str) -> str | None:
    seen = trusted.outcomes.get(canary, [])
    failed = all(item.status == "fail" for item in seen)
    if len(seen) != trusted.canaries or not failed or word not in trusted.output:
        return f"{NOT_TRUSTED}: the canary did not fail with its word; the run was cut short"
    return None


def judge_names(expected: frozenset[str], outcomes: Mapping[str, list[Outcome]]) -> str | None:
    """None when every expected test is reported exactly once, by name, and passed."""
    missing = sorted(expected - set(outcomes))
    if missing:
        return f"{NOT_TRUSTED}: not reported: " + ", ".join(missing[:5])
    extra = sorted(set(outcomes) - expected)
    if extra:
        return "reported but not in the task: " + ", ".join(extra[:5])
    for name in sorted(expected):
        seen = outcomes[name]
        if len(seen) != 1:
            return f"{name} reported {len(seen)} times"
        if seen[0].status != "pass":
            return f"{name} {seen[0].status}: {seen[0].message[-300:]}"
    return None


def run_hidden(task: TaskSpec, folder: Path, timeout_s: int = 60) -> CheckResult:
    """Copy the answer, add the hidden tests and a canary, run them, and judge the report."""
    if task.code_language not in RUNNERS:
        return CheckResult(NAME, PASS, "no code, so no tests")
    canary = f"canary_{secrets.token_hex(6)}"
    word = f"word-{secrets.token_hex(12)}"
    try:
        with tempfile.TemporaryDirectory(prefix="grade-") as tmp:
            workdir = Path(tmp)
            work = workdir / "work"
            shutil.copytree(
                folder,
                work,
                symlinks=True,
                ignore=shutil.ignore_patterns(*BUILD_PRODUCTS, "*.pyc"),
            )
            for source in sorted((task.root / "grader").rglob("*")):
                rel = source.relative_to(task.root / "grader")
                if source.is_file() and rel.as_posix() != "facts.toml":
                    target = work / rel
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source, target)
            trusted = RUNNERS[task.code_language](work, canary, word, timeout_s, workdir)
    except RunnerMissingError as error:
        return CheckResult(NAME, ERROR, f"cannot run: {error}")
    if trusted.problem:
        return CheckResult(NAME, FAIL, trusted.problem[-TAIL:])
    reported = {name: seen for name, seen in trusted.outcomes.items() if name != canary}
    expected = expected_names(task)
    problem = judge_canary(trusted, canary, word) or judge_names(expected, reported)
    if problem:
        return CheckResult(NAME, FAIL, problem[-TAIL:])
    if len(expected) < task.tests_expected:
        return CheckResult(
            NAME, FAIL, f"{len(expected)} tests named, {task.tests_expected} expected"
        )
    return CheckResult(
        NAME,
        PASS,
        f"{len(expected)} test(s) passed, each reported once by name, and the canary failed",
    )
