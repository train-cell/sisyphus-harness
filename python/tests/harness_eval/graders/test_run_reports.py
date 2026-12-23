"""What the three runners make of a report: only a complete one of this very run counts."""

from __future__ import annotations

import builtins
import json
import os
import py_compile
import runpy
import shutil
import sys
import unittest
import unittest.util
from pathlib import Path

import pytest
from harness_eval.graders import run_python, run_rust, run_typescript, trusted_unittest
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import Ran, RunnerError, clean_env, run
from harness_eval.graders.run_model import Order, add_tests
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


def test_python_a_compiled_file_of_the_library_is_not_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    library = tmp_path / "library"
    library.mkdir()
    (library / "who.py").write_text("said = 'cache'\n", encoding="utf-8")
    py_compile.compile(
        str(library / "who.py"), invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH
    )
    (library / "who.py").write_text("said = 'source'\n", encoding="utf-8")
    program = tmp_path / "program.py"
    text = f"import sys\nsys.path.insert(0, {str(library)!r})\nimport who\nprint(who.said)\n"
    program.write_text(text, encoding="utf-8")
    monkeypatch.setattr(run_python, "PROGRAM", program)
    task, order = _solved(tmp_path, "py-invoice-rounding")
    assert run_python.run_tests(task, order).problem.endswith("(exit 0): source\n")


def test_node_uses_no_cache_of_the_caller(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cache = tmp_path / "cache"
    monkeypatch.setenv("NODE_COMPILE_CACHE", str(cache))
    task, order = _solved(tmp_path, "ts-slug-feature")
    assert run_typescript.run_tests(task, order).problem == ""
    assert not cache.exists()


def test_python_names_are_the_test_methods_of_classes_and_nothing_else() -> None:
    text = (
        "import unittest\n\n\ndef test_free(): pass\n\n\nclass A(unittest.TestCase):\n"
        "    test_value = 1\n\n    def test_one(self): pass\n\n    async def test_two(self): pass\n"
        "    def helper(self): pass\n"
    )
    assert run_python.names("tests/test_a.py", text) == {"A.test_one", "A.test_two"}


def test_only_a_test_file_has_names() -> None:
    texts = {
        "test_a.py": "class A:\n    def test_a(self): pass\n",
        "a.test.ts": 'test("a", () => {});\n',
        "a.rs": "#[test]\nfn a() {}\n",
    }
    names = (run_python.names, run_typescript.names, run_rust.names)
    for name, (rel, text) in zip(names, texts.items(), strict=True):
        assert len(name(f"tests/{rel}", text)) == 1
        assert name(f"tests/{rel}.txt", f"{text}{{{{ no code") == set()
    assert run_python.names("tests/helper.py", texts["test_a.py"]) == set()
    assert run_typescript.names("test/helper.ts", texts["a.test.ts"]) == set()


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


def test_rust_an_answer_without_the_wanted_function_fails(tmp_path: Path) -> None:
    task, order = _solved(tmp_path, "rs-luhn-validity")
    (order.work / "src" / "lib.rs").write_text("pub fn other() {}\n", encoding="utf-8")
    problem = run_rust.run_tests(task, order).problem
    assert problem.startswith("the tests of the answer: does not build: ")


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
        (Ran(-9, "", "timed out"), "timed out"),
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


# ---------- the Python driver, in this process and without its guard ----------


def _recorded(case: type[unittest.TestCase]) -> set[tuple[str, str]]:
    recorder = trusted_unittest.Recorder()
    unittest.defaultTestLoader.loadTestsFromTestCase(case).run(recorder)
    return {(name.split(".")[-1], status) for name, status, _ in recorder.outcomes}


# Text, and not a class of this file: a skipped test in it is the subject and no test of ours.
KINDS = """
import unittest

class Kinds(unittest.TestCase):
    def test_good(self):
        self.assertEqual(1, 1)

    def test_wrong(self):
        self.assertEqual(1, 2)

    def test_broken(self):
        raise KeyError("a")

    def test_left_out(self):
        self.skipTest("later")

    @unittest.expectedFailure
    def test_known(self):
        self.assertEqual(1, 2)

    @unittest.expectedFailure
    def test_known_but_good(self):
        self.assertEqual(1, 1)

    def test_parts(self):
        for number in (1, 2):
            with self.subTest(number=number):
                self.assertEqual(number, 1)
"""


def test_the_recorder_says_what_each_test_did(tmp_path: Path) -> None:
    (tmp_path / "kinds.py").write_text(KINDS, encoding="utf-8")
    assert _recorded(runpy.run_path(str(tmp_path / "kinds.py"))["Kinds"]) == {
        ("test_good", "pass"),
        ("test_wrong", "fail"),
        ("test_broken", "fail"),
        ("test_left_out", "skip"),
        ("test_known", "fail"),
        ("test_known_but_good", "fail"),
        ("test_parts", "fail"),
    }


def test_a_failure_around_the_tests_is_recorded_too() -> None:
    class Ends(unittest.TestCase):
        @classmethod
        def tearDownClass(cls) -> None:
            raise KeyError("a")

        def test_good(self) -> None:
            self.assertEqual(1, 1)

    assert len(_recorded(Ends)) == 2
    assert {status for _, status in _recorded(Ends)} == {"pass", "fail"}


def test_every_canary_of_the_driver_fails_with_its_word() -> None:
    class Checks(unittest.TestCase):
        def test_all(self) -> None:
            for name, canary in trusted_unittest.CANARIES.items():
                with pytest.raises(AssertionError, match="word-1"):
                    canary(self, "word-1")
                assert hasattr(self, name)

    assert _recorded(Checks) == {("test_all", "pass")}


def _guard(tmp_path: Path) -> trusted_unittest.Guard:
    return trusted_unittest.Guard(f"{tmp_path.resolve()}/scratch/", f"{tmp_path.resolve()}/work/")


@pytest.mark.parametrize("event", trusted_unittest.FILE_EVENTS)
def test_the_guard_lets_code_change_only_its_scratch_folder(tmp_path: Path, event: str) -> None:
    guard = _guard(tmp_path)
    name = f"{event}rmtree" if event.endswith(".") else event
    guard(name, (str(tmp_path / "scratch" / "a"), 7, None))
    assert guard.refused == []
    for args in ((str(tmp_path / "work" / "a"),), (tmp_path / "scratch" / "a", b"/b"), (7,), ()):
        with pytest.raises(PermissionError, match="ERR_JUDGED_ACCESS"):
            guard(name, args)
    assert len(guard.refused) == 4


REFUSED_EVENTS = {
    "code.__new__", "ctypes.dlopen", "gc.get_objects", "os.exec", "os.fork", "os.forkpty",
    "os.kill", "os.posix_spawn", "os.system", "pty.spawn", "signal.pthread_kill",
    "socket.__new__", "subprocess.Popen", "sys._current_frames", "sys.setprofile", "sys.settrace",
}  # fmt: skip


@pytest.mark.parametrize("event", sorted(REFUSED_EVENTS))
def test_the_guard_refuses_processes_and_looks_into_the_interpreter(
    tmp_path: Path, event: str
) -> None:
    guard = _guard(tmp_path)
    with pytest.raises(PermissionError, match=f"ERR_JUDGED_ACCESS: {event}"):
        guard(event, ("a",))
    assert guard.refused == [f"{event} 'a'"]
    guard("import", ("json", None))
    guard("object.__setattr__", (len, "__doc__", 1))
    with pytest.raises(PermissionError):
        guard("object.__setattr__", (len, "__code__", 1))


def test_the_guard_reads_the_project_the_library_and_the_clock(tmp_path: Path) -> None:
    guard = _guard(tmp_path)
    for path in (*trusted_unittest.SYSTEM_FILES, unittest.__file__, tmp_path / "work" / "a"):
        guard("open", (str(path), "r", 0))
    guard("open", (str(tmp_path / "scratch" / "a"), "w", os.O_WRONLY))
    guard("open", (str(tmp_path / "work" / "a"), "r", None))
    guard("os.listdir", (str(tmp_path / "work"),))
    for event, path, flags in (
        ("open", tmp_path / "report.json", 0),
        ("open", tmp_path / "work" / "a", os.O_WRONLY),
        ("open", tmp_path / "work" / "a", os.O_RDWR),
        ("os.listdir", tmp_path, 0),
        ("os.scandir", tmp_path, 0),
    ):
        with pytest.raises(PermissionError):
            guard(event, (str(path), "r", flags))


def test_the_guard_looks_at_the_present_folder_when_no_name_is_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guard = _guard(tmp_path)
    (tmp_path / "work").mkdir()
    monkeypatch.chdir(tmp_path / "work")
    guard("os.listdir", ())
    monkeypatch.chdir(tmp_path)
    with pytest.raises(PermissionError):
        guard("os.listdir", ())


@pytest.mark.parametrize(
    ("holder", "name"),
    [
        (builtins, "round"),
        (unittest.case.TestCase, "assertTrue"),
        (unittest.loader.TestLoader, "loadTestsFromModule"),
        (unittest.result.TestResult, "addSuccess"),
        (unittest.suite.TestSuite, "run"),
        (unittest.util, "safe_repr"),
        (trusted_unittest.Recorder, "addFailure"),
    ],
)
def test_a_changed_part_of_the_test_library_is_named(
    monkeypatch: pytest.MonkeyPatch, holder: object, name: str
) -> None:
    before = trusted_unittest.machinery()
    assert trusted_unittest.changed_parts(before) == []
    monkeypatch.setattr(holder, name, lambda *_: None)
    changed = trusted_unittest.changed_parts(before)
    assert changed
    assert all(path.endswith(f".{name}") for path in changed)


class Outer:
    class Inner:
        def __eq__(self, other: object) -> bool:
            return True

        __hash__ = None  # type: ignore[assignment]


class Own:
    def __eq__(self, other: object) -> bool:
        return True

    __hash__ = None  # type: ignore[assignment]


class Plain(dict[str, int]):
    pass


HERE = f"{Path(__file__).resolve().parent}/"


@pytest.mark.parametrize(
    ("kind", "work", "is_own"),
    [
        (Own, HERE, True),
        (Own, "/elsewhere/", False),
        (Outer.Inner, HERE, True),
        (Outer.Inner, "/elsewhere/", False),
        (Plain, HERE, False),
        (int, HERE, False),
        (type("int", (), {"__eq__": Own.__eq__, "__module__": "builtins"}), "/elsewhere/", True),
    ],
)
def test_equality_is_own_when_a_judged_file_made_it(kind: type, work: str, is_own: bool) -> None:
    assert trusted_unittest._own_equality(kind, work) is is_own


def test_own_equality_counts_only_when_the_expected_value_has_it_too(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        unittest.TestCase, "assertEqual", trusted_unittest.strict_equal(HERE), raising=True
    )
    case = unittest.TestCase()
    case.assertEqual(1, 1.0)
    case.assertEqual(Own(), Own())
    case.assertEqual({"a": [Own()]}, {"a": [Own()]})
    for first in (Own(), [Own()], (1, Own()), {"a": Own()}, {"a": {"b": [Own()]}}):
        with pytest.raises(AssertionError, match="Own brings its own =="):
            case.assertEqual(first, 1)


# ---------- one program, and the files of the judge ----------


def test_a_program_has_folders_of_its_own_and_nothing_of_the_caller(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SOME_SECRET", "a")
    clean_env(tmp_path)
    env = clean_env(tmp_path)
    assert "SOME_SECRET" not in env
    assert [Path(env[name]).is_dir() for name in ("HOME", "TMPDIR")] == [True, True]


def test_a_stopped_program_has_ended_when_the_run_returns(tmp_path: Path) -> None:
    ran = run(["/bin/sleep", "30"], tmp_path, 0.2, clean_env(tmp_path))
    assert (ran.code, ran.problem) == (-9, "timed out after 0.2 s")


def test_the_files_with_rules_are_no_tests_and_a_helper_gets_its_folder(tmp_path: Path) -> None:
    grader = tmp_path / "ts-slug-feature" / "grader"
    task, order = _solved(tmp_path, "ts-slug-feature")
    for name in ("facts.toml", "structure.toml", "equivalent.toml"):
        (grader / name).write_text("", encoding="utf-8")
    (grader / "test" / "more").mkdir()
    (grader / "test" / "more" / "helper.ts").write_text("export {};\n", encoding="utf-8")
    laid = add_tests(task, order.work)
    assert not [name for name in laid if name.endswith(".toml")]
    assert (order.work / "test" / "more" / "helper.ts").is_file()
