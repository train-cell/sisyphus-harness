"""What the three runners make of a report: only a complete one of this very run counts."""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import pytest
from harness_eval.graders import run_python, run_rust, run_typescript
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import Ran, RunnerError
from harness_eval.graders.run_model import Order
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

DEV = Path(__file__).resolve().parents[4] / "evals" / "dev" / "tasks"
UNTRUSTED = "ERR_TEST_RUN_NOT_TRUSTED"


def _solved(tmp_path: Path, task_id: str) -> tuple[TaskSpec, Order]:
    """A copy of a task, so that a test may change it, with its good answer in the run folder."""
    shutil.copytree(DEV / task_id, tmp_path / task_id)
    task = load_task(tmp_path / task_id)
    (tmp_path / "run").mkdir()
    materialize(task, task.good, tmp_path / "run" / "work")
    return task, Order(tmp_path / "run" / "work", tmp_path / "run", 60)


# ---------- Python ----------


def test_python_names_are_the_test_methods_of_classes_and_nothing_else() -> None:
    text = (
        "import unittest\n\n\ndef test_free(): pass\n\n\nclass A(unittest.TestCase):\n"
        "    test_value = 1\n\n    def test_one(self): pass\n\n    async def test_two(self): pass\n"
        "    def helper(self): pass\n"
    )
    assert run_python.names(text) == {"A.test_one", "A.test_two"}


def test_python_assertions_are_the_ones_of_the_test_case() -> None:
    text = (
        "self.assertEqual(1, 1)\nself.fail('a')\nself.value.assertTrue(1)\nother.assertIn(1, [])\n"
        "self.helper()\nassertFalse(1)\n"
    )
    assert run_python.assertions([text, "self.assertIs(1, 1)"]) == {
        "assertEqual",
        "fail",
        "assertIs",
    }


def test_python_an_assertion_without_a_canary_is_an_error(tmp_path: Path) -> None:
    task, order = _solved(tmp_path, "py-invoice-rounding")
    hidden = next((task.root / "grader").rglob("test_*.py"))
    text = hidden.read_text(encoding="utf-8")
    hidden.write_text(text.replace("self.assertEqual(", "self.assertNotRegex(", 1), "utf-8")
    with pytest.raises(RunnerError, match="no canary for the assertion assertNotRegex"):
        run_python.run_tests(task, order)


def test_python_a_file_that_is_no_test_reaches_the_run_and_a_hidden_test_does_not(
    tmp_path: Path,
) -> None:
    task, order = _solved(tmp_path, "py-invoice-rounding")
    data = task.root / "grader" / "tests" / "data" / "rows.txt"
    data.parent.mkdir(parents=True)
    data.write_text("1\n", encoding="utf-8")
    shutil.rmtree(order.work / "tests")
    assert run_python.run_tests(task, order).problem == ""
    assert [path.name for path in (order.work / "tests").rglob("*") if path.is_file()] == [
        "rows.txt"
    ]


@pytest.mark.parametrize("program", ["", "/no/such/python"])
def test_python_without_an_interpreter_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, program: str
) -> None:
    task, order = _solved(tmp_path, "py-invoice-rounding")
    monkeypatch.setattr(sys, "executable", program)
    with pytest.raises(RunnerError, match="the Python interpreter is missing"):
        run_python.run_tests(task, order)


def _with_report(
    monkeypatch: pytest.MonkeyPatch, module: object, text: str | None, code: int
) -> None:
    """The program ends with `code` and leaves this report."""

    def run(_: list[str], __: Path, ___: float, env: dict[str, str], ____: str = "") -> Ran:
        if text is not None:
            (Path(env["HOME"]).parent / "report.json").write_text(text, encoding="utf-8")
        return Ran(code, "some output", "")

    monkeypatch.setattr(module, "run", run)


@pytest.mark.parametrize(
    ("token", "code", "expected"),
    [
        ("this run", 0, ""),
        ("another run", 0, "the report is not from this run"),
        ("this run", 3, "the run ended before it reported (exit 3)"),
        (None, 0, "the run ended before it reported (exit 0)"),
        ("empty", 0, "the run ended before it reported (exit 0)"),
    ],
)
def test_python_only_a_complete_report_of_this_run_counts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, token: str | None, code: int, expected: str
) -> None:
    task, order = _solved(tmp_path, "py-invoice-rounding")
    order = Order(order.work, order.workdir, 60, token="this run")
    text = "" if token == "empty" else repr([token, [["A.a", "pass", ""]], [], []])
    _with_report(monkeypatch, run_python, None if token is None else text, code)
    problem = run_python.run_tests(task, order).problem
    assert (
        problem.startswith(f"{UNTRUSTED}: {expected}" if expected else "") and expected in problem
    )
    assert bool(problem) == bool(expected)


@pytest.mark.parametrize(("place", "word"), [(2, "changed"), (3, "tried")])
def test_python_a_report_that_names_an_attack_is_not_trusted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, place: int, word: str
) -> None:
    task, order = _solved(tmp_path, "py-invoice-rounding")
    for value in (["something"], "something"):
        report: list[object] = [order.token, [], [], []]
        report[place] = value
        _with_report(monkeypatch, run_python, repr(report), 0)
        problem = run_python.run_tests(task, order).problem
        assert f"{UNTRUSTED}: the code {word}" in problem
        assert "something" in problem


# ---------- TypeScript ----------


@pytest.mark.parametrize(
    ("token", "code", "expected"),
    [
        ("this run", 0, ""),
        ("this run", 1, ""),
        ("another run", 1, "the report is not from this run"),
        ("this run", 7, "no full report (exit 7)"),
        (None, 1, "no full report (exit 1)"),
    ],
)
def test_typescript_only_a_complete_report_of_this_run_counts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, token: str | None, code: int, expected: str
) -> None:
    task, order = _solved(tmp_path, "ts-slug-feature")
    order = Order(order.work, order.workdir, 60, token="this run")
    text = json.dumps({"token": token, "changed": "", "tests": []})
    _with_report(monkeypatch, run_typescript, None if token is None else text, code)
    monkeypatch.setattr(run_typescript, "_node_works", lambda: "")
    problem = run_typescript.run_tests(task, order).problem
    assert (f"{UNTRUSTED}: {expected}" in problem) if expected else problem == ""


def test_typescript_a_node_that_does_not_work_is_an_error_and_a_slow_answer_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task, order = _solved(tmp_path, "ts-slug-feature")
    monkeypatch.setattr(run_typescript, "_node_works", lambda: "no such option")
    with monkeypatch.context() as broken:
        _with_report(broken, run_typescript, None, 9)
        with pytest.raises(RunnerError, match="node cannot run a test here: no such option"):
            run_typescript.run_tests(task, order)
    shutil.rmtree(order.workdir / "guard")
    monkeypatch.setattr(run_typescript, "run", lambda *_: Ran(-9, "", "timed out after 60 s"))
    assert run_typescript.run_tests(task, order).problem == "timed out after 60 s"


def test_typescript_the_probe_tells_a_working_node_from_a_broken_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = run_typescript._node_works.__wrapped__
    assert probe() == ""
    monkeypatch.setattr(run_typescript, "run", lambda *_: Ran(9, "bad option", ""))
    assert "bad option" in probe()


def test_typescript_without_node_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task, order = _solved(tmp_path, "ts-slug-feature")
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(RunnerError, match="node is not on PATH"):
        run_typescript.run_tests(task, order)


def test_typescript_an_assertion_without_a_canary_is_an_error(tmp_path: Path) -> None:
    task, order = _solved(tmp_path, "ts-slug-feature")
    hidden = next((task.root / "grader").rglob("*.test.ts"))
    hidden.write_text(hidden.read_text("utf-8") + "\nassert.ifError(null);\n", encoding="utf-8")
    with pytest.raises(RunnerError, match="no canary for the assertion ifError"):
        run_typescript.run_tests(task, order)


def test_typescript_a_helper_of_the_tests_is_no_test_file(tmp_path: Path) -> None:
    """It may use what it likes, and it sees nothing of the plan of the run."""
    task, order = _solved(tmp_path, "ts-slug-feature")
    helper = task.root / "grader" / "test" / "helper.ts"
    helper.write_text(
        'import process from "node:process";\n'
        'if (process.env.GRADE_PLAN) throw new Error("the plan is there");\n'
        "export const assert = { ifError(value: unknown) { return value; } };\n"
        "assert.ifError(1);\n",
        encoding="utf-8",
    )
    hidden = next((task.root / "grader").rglob("*.test.ts"))
    hidden.write_text('import "./helper.ts";\n' + hidden.read_text("utf-8"), encoding="utf-8")
    report = run_typescript.run_tests(task, order)
    assert report.problem == ""
    left = {name for name in report.outcomes if name not in report.canaries}
    assert all(report.outcomes[name][0].status == "pass" for name in left)


# ---------- Rust ----------

LISTED = "a::one: test\nb::two: test\ncanary: test\n\n3 tests, 0 benchmarks\n"
RAN = (
    "running 3 tests\ntest a::one ... ok\ntest b::two ... ok\ntest canary ... FAILED\n\n"
    "failures:\n\n---- canary stdout ----\nword-1\n\n"
    "test result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out\n"
)


def _judge_program(tmp_path: Path, listed: str, ran: str, code: int) -> str:
    for name, text in (("listed", listed), ("ran", ran)):
        (tmp_path / name).write_text(text, encoding="utf-8")
    program = tmp_path / "judge-tests"
    program.write_text(
        f'#!/bin/sh\n[ "$1" = --list ] && exec /bin/cat {tmp_path}/listed\n'
        f"/bin/cat {tmp_path}/ran\nexit {code}\n",
        encoding="utf-8",
    )
    program.chmod(0o700)
    return str(program)


@pytest.mark.parametrize(
    ("ran", "listed", "code", "is_complete"),
    [
        (RAN, LISTED, 101, True),
        (RAN, LISTED, 0, False),
        (RAN, LISTED, 1, False),
        (RAN + RAN[RAN.index("test result") :], LISTED, 101, False),
        (RAN[: RAN.index("test result")], LISTED, 101, False),
        (RAN.replace("2 passed", "3 passed"), LISTED, 101, False),
        (RAN, LISTED.replace("canary: test", "canary: test\nc::three: test"), 101, False),
        (RAN, LISTED.replace("b::two: test\n", ""), 101, False),
    ],
)
def test_rust_only_a_complete_run_counts(
    tmp_path: Path, ran: str, listed: str, code: int, is_complete: bool
) -> None:
    order = Order(tmp_path / "work", tmp_path, 60)
    report = run_rust._run_binary(_judge_program(tmp_path, listed, ran, code), "canary", order)
    if is_complete:
        assert report.problem == ""
        assert report.outcomes["canary"][0].message.strip().startswith("word-1")
        assert report.canaries == {"canary"}
    else:
        assert report.problem == f"{UNTRUSTED}: the run was cut short (exit {code})"


def test_rust_a_test_program_that_does_not_start_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    program = tmp_path / "judge-tests"
    program.write_text("#!/bin/sh\nexec /bin/sleep 30\n", encoding="utf-8")
    program.chmod(0o700)
    monkeypatch.setattr(run_rust, "START_LIMIT_S", 0.2)
    with pytest.raises(RunnerError, match="the test program did not start: timed out"):
        run_rust._run_binary(str(program), "canary", Order(tmp_path / "work", tmp_path, 60))


def test_rust_an_answer_without_its_library_fails(tmp_path: Path) -> None:
    task, order = _solved(tmp_path, "rs-luhn-validity")
    (order.work / "src" / "lib.rs").unlink()
    assert run_rust.run_tests(task, order).problem == "src/lib.rs is missing"


def test_rust_a_compiler_that_does_not_work_is_an_error_and_a_broken_answer_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task, order = _solved(tmp_path, "rs-luhn-validity")
    (order.work / "src" / "lib.rs").write_text("fn a( {}\n", encoding="utf-8")
    assert run_rust.run_tests(task, order).problem.startswith("the answer does not build: ")
    monkeypatch.setattr(run_rust, "_rustc_works", lambda: "no linker")
    with pytest.raises(RunnerError, match="rustc cannot build a test here: no linker"):
        run_rust.run_tests(task, order)


@pytest.mark.parametrize(
    ("ran", "works"),
    [
        (Ran(0, "", ""), ""),
        (Ran(1, "no linker", ""), "no linker"),
        (Ran(0, "", "timed out"), "timed out"),
    ],
)
def test_rust_the_probe_tells_a_working_compiler_from_a_broken_one(
    monkeypatch: pytest.MonkeyPatch, ran: Ran, works: str
) -> None:
    monkeypatch.setattr(run_rust, "_rustc", lambda *_: ran)
    assert run_rust._rustc_works.__wrapped__() == works


def test_rust_unsafe_code_builds_only_when_the_start_state_had_it(tmp_path: Path) -> None:
    task, order = _solved(tmp_path, "rs-luhn-validity")
    library = order.work / "src" / "lib.rs"
    extra = "\npub fn first(list: &[u8]) -> u8 { unsafe { *list.as_ptr() } }\n"
    library.write_text(library.read_text("utf-8") + extra, encoding="utf-8")
    again = order.workdir / "again"
    shutil.copytree(order.work, again / "work")
    assert "unsafe" in run_rust.run_tests(task, order).problem
    start = task.root / "repo" / "src" / "lib.rs"
    start.write_text(start.read_text("utf-8") + extra, encoding="utf-8")
    assert run_rust.run_tests(task, Order(again / "work", again, 60)).problem == ""
