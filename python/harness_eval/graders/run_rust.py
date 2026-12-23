"""Runs the Rust tests of a task with `rustc`, without cargo and without crates.

The answer is built as a crate of its own, and the tests as another one. So the macros, the
`#[test]` functions and the private parts of the answer cannot reach the tests, and `crate::` means
the answer, as its author expects. The test files stay as they are: next to them stands a
`src/lib.rs` that passes on the public parts of the answer. The compiler refuses unsafe code.
"""

from __future__ import annotations

import re
import shutil
import tempfile
from functools import cache
from pathlib import Path

from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import Ran, RunnerError, clean_env, run
from harness_eval.graders.run_model import (
    NOT_TRUSTED,
    START_LIMIT_S,
    Order,
    Outcome,
    Report,
    new_name,
    test_files,
)

LIBRARY = "src/lib.rs"
TEST = re.compile(r"#\[test\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?fn\s+(\w+)")
LINE = re.compile(r"^test ([\w:]+)(?: - should panic)? \.\.\. (ok|FAILED|ignored)\b", re.MULTILINE)
LISTED = re.compile(r"^([\w:]+): test$", re.MULTILINE)
SUMMARY = re.compile(r"^test result: FAILED\. (\d+) passed; (\d+) failed; (\d+) ignored;", re.M)
# A macro of the answer would then stand in the place of `assert_eq!`.
TAKES_EVERYTHING = re.compile(r"\buse\s+(?:self::|super::|crate::)?app\s*::\s*(?:\*|\{[^;]*\*)")
STATUS = {"ok": "pass", "FAILED": "fail", "ignored": "skip"}
FAILED_TESTS = 101
BUILD_LIMIT_S = 120.0
COMMON = ["--edition", "2024", "-C", "opt-level=0", "-C", "debuginfo=0", "-A", "warnings"]


def names(rel: str, text: str) -> set[str]:
    """`file::function` of every test in the file."""
    return {f"{Path(rel).stem}::{name}" for name in TEST.findall(text)}


def _rustc(args: list[str], cwd: Path, workdir: Path) -> Ran:
    rustc = shutil.which("rustc")
    if rustc is None:
        raise RunnerError("rustc is not on PATH")
    return run([rustc, *COMMON, *args], cwd, BUILD_LIMIT_S, clean_env(workdir))


@cache
def _rustc_works() -> str:
    """Why nothing can be built here, or an empty text. Asked only after a failed build."""
    with tempfile.TemporaryDirectory(prefix="grade-probe-") as tmp:
        workdir = Path(tmp)
        (workdir / "probe.rs").write_text("#[test]\nfn probe() {}\n", encoding="utf-8")
        built = _rustc(["--test", "-o", "probe", "probe.rs"], workdir, workdir)
    return "" if built.code == 0 and not built.problem else built.problem or built.text[-600:]


def _build(args: list[str], cwd: Path, workdir: Path) -> str:
    """Builds one crate. Returns why the answer does not build, or an empty text."""
    built = _rustc(args, cwd, workdir)
    if built.code == 0 and not built.problem:
        return ""
    broken = _rustc_works()
    if broken:
        raise RunnerError(f"rustc cannot build a test here: {broken}")
    return f"does not build: {built.problem or built.text[-1200:]}"


def _lay_out_judge(task: TaskSpec, judge: Path, canary: str, word: str) -> None:
    """The crate of the tests: every test file as a module, the canary, and the answer as `app`."""
    modules: list[str] = []
    for rel, source in test_files(task).items():
        target = judge / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        if rel.endswith(".rs"):
            if TAKES_EVERYTHING.search(target.read_text(encoding="utf-8")):
                raise RunnerError(f"{rel} says `use app::*`; a test names what it takes")
            modules.append(f'#[path = "{rel}"]\nmod {Path(rel).stem};\n')
    (judge / "src").mkdir(exist_ok=True)
    (judge / LIBRARY).write_text("pub use answer::*;\n", encoding="utf-8")
    failing = f'#[test]\nfn {canary}() {{\n    assert_eq!("left", "right", "{word}");\n}}\n'
    (judge / "judge.rs").write_text("".join(modules) + failing, encoding="utf-8")


def _read(text: str, canary: str, word: str) -> dict[str, list[Outcome]]:
    outcomes: dict[str, list[Outcome]] = {}
    for name, status in LINE.findall(text):
        printed = rf"^---- {re.escape(name)} stdout ----\n(.*?)(?=^----|\Z)"
        said = re.search(printed, text, re.MULTILINE | re.DOTALL)
        outcomes.setdefault(name, []).append(Outcome(STATUS[status], said[1] if said else ""))
    return outcomes


def run_tests(task: TaskSpec, order: Order) -> Report:
    if not (order.work / LIBRARY).is_file():
        return Report(problem=f"{LIBRARY} is missing")
    start = (task.root / "repo" / LIBRARY).read_text(encoding="utf-8")
    safe = [] if re.search(r"\bunsafe\b", start) else ["-F", "unsafe_code"]
    library = str(order.workdir / "libanswer.rlib")
    crate = ["--crate-type", "rlib", "--crate-name", "answer", *safe, "-o", library, LIBRARY]
    problem = _build(crate, order.work, order.workdir)
    if problem:
        return Report(problem=f"the answer {problem}")
    # Only now, so that the answer could not take the hidden tests in while it was built.
    judge, canary = order.workdir / "judge", new_name()
    _lay_out_judge(task, judge, canary, order.word)
    binary = str(order.workdir / "judge-tests")
    problem = _build(
        ["--test", "--extern", f"answer={library}", "-o", binary, "judge.rs"], judge, order.workdir
    )
    if problem:
        return Report(problem=f"the tests of the answer: {problem}")
    shutil.rmtree(judge)
    shutil.rmtree(order.work)
    return _run_binary(binary, canary, order)


def _run_binary(binary: str, canary: str, order: Order) -> Report:
    empty = order.workdir / "empty"
    empty.mkdir()
    env = clean_env(order.workdir)
    # macOS inspects a new program before its first start, and that can take long on a busy machine.
    # Listing the tests runs no test, so this wait does not count as the time of the answer.
    listed = run([binary, "--list"], empty, START_LIMIT_S, env)
    if listed.problem:
        raise RunnerError(f"the test program did not start: {listed.problem}")
    ran = run([binary, "--test-threads=1"], empty, order.limit_s, env)
    if ran.problem:
        return Report(problem=ran.problem)
    outcomes = _read(ran.text, canary, order.word)
    counts = SUMMARY.findall(ran.text)
    passed = sum(item.status == "pass" for seen in outcomes.values() for item in seen)
    if (
        ran.code != FAILED_TESTS
        or len(counts) != 1
        or int(counts[0][0]) != passed
        or set(outcomes) != set(LISTED.findall(listed.text))
    ):
        return Report(problem=f"{NOT_TRUSTED}: the run was cut short (exit {ran.code})")
    return Report(outcomes, frozenset({canary}))
