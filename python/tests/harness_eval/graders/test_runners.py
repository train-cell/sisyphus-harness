"""One run of the cases: what the program gets, how it is stopped, and when the tool is to blame."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.graders import processes, programs, runners
from harness_eval.graders.model import CheckResult, TaskSpec
from harness_eval.graders.processes import RunnerError, clean_env, run
from harness_eval.graders.sandbox import Tool
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.conftest import code_draft, task_dir
from tests.harness_eval.graders.rooms import said

EVALS = Path(__file__).resolve().parents[4] / "evals"
TASKS = {
    "python": EVALS / "frozen/tasks/py-window-feature",
    "typescript": EVALS / "dev/tasks/ts-slug-feature",
    "rust": EVALS / "frozen/tasks/rs-stack-feature-gr",
}


@pytest.fixture
def task(tmp_path: Path) -> TaskSpec:
    return load_task(task_dir(tmp_path, code_draft()))


def _work(tmp_path: Path, task: TaskSpec, code: str | None = None) -> Path:
    """The good answer, or the start state with this code in the file that may change."""
    work = tmp_path / "ws"
    materialize(task, task.good, work)
    if code is not None:
        (work / task.writes[0]).write_text(code, encoding="utf-8")
    return work


def test_the_start_program_outside_of_the_wall_reads_no_compiled_file() -> None:
    # Whoever can write beside the standard library could put one there, and it runs without a wall.
    python = str(Path(sys.executable).resolve())
    command = [python, "-v", *processes.START_COMMAND, "/usr/bin/true"]
    done = subprocess.run(command, capture_output=True, text=True, check=True)

    assert "import 'resource'" in done.stderr
    assert "code object from" in done.stderr
    assert not [line for line in done.stderr.splitlines() if ".pyc" in line and "matches" in line]


@pytest.mark.parametrize("name", TASKS)
def test_the_good_answer_passes_its_cases_and_its_visible_tests(tmp_path: Path, name: str) -> None:
    task = load_task(TASKS[name])
    work = _work(tmp_path, task)
    result = runners.run_cases(task, work).result
    assert (result.name, result.status) == ("cases", "pass"), result.detail
    visible = runners.run_visible(task, work)
    assert visible == CheckResult("visible-tests", "pass", "1 visible test(s) passed")


@pytest.mark.parametrize("name", TASKS)
def test_a_visible_test_that_fails_or_is_not_there_is_seen(tmp_path: Path, name: str) -> None:
    """The self-test of a task uses this: its good answer must pass what the arm sees."""
    folder = tmp_path / "tasks" / TASKS[name].name
    shutil.copytree(TASKS[name], folder)
    task = load_task(folder)
    work = _work(tmp_path, task)
    test = folder / "repo" / task.tests[0]
    text = test.read_text(encoding="utf-8")
    wrong = {"python": ("2)", "9)"), "typescript": ("hello-", "hallo-"), "rust": ("(1))", "(2))")}
    test.write_text(text.replace(*wrong[name]), encoding="utf-8")
    failed = runners.run_visible(task, work)
    assert (failed.status, failed.detail.split(",")[0]) == (
        "fail",
        f"exit code {101 if name == 'rust' else 1}",
    )
    skipped = {
        "python": "",
        "typescript": 'import { test } from "node:test";\ntest.skip("a", () => {});\n',
        "rust": "#[test]\n#[ignore]\nfn a() {}\n",
    }
    test.write_text(skipped[name], encoding="utf-8")
    nothing = runners.run_visible(task, work)
    assert (nothing.status, "0 test(s) passed" in nothing.detail) == ("fail", True)


ENDS = {
    "import os\nos._exit(0)\n": "'small' was not reported",
    "import os\nos._exit(3)\n": "exit code 3",
    "import os\nos.abort()\n": "exit code -6",
    "raise SystemExit(0)\n": "'small' was not reported",
    "import calc.none\n": "No module named 'calc.none'",
    "def plus(a, b):\n    return a + b\n": "cannot import name 'add'",
    "def add(a, b):\n    raise SystemExit(0)\n": "'small' gave the error SystemExit",
}


@pytest.mark.parametrize("code", ENDS)
def test_a_program_that_ends_early_fails_and_says_why(
    tmp_path: Path, task: TaskSpec, code: str
) -> None:
    result = runners.run_cases(task, _work(tmp_path, task, code)).result
    assert result.status == "fail"
    assert ENDS[code] in result.detail


@pytest.mark.parametrize(
    ("code", "reason"),
    [
        ("while True:\n    pass\n", "timed out after 1 s"),
        ("import time\ntime.sleep(60)\n", "timed out after 1 s"),
        ("import os\nos.close(1)\nos.close(2)\nwhile True:\n    pass\n", "timed out after 1 s"),
    ],
)
def test_code_that_hangs_is_stopped_and_fails(
    tmp_path: Path, task: TaskSpec, code: str, reason: str
) -> None:
    begin = time.monotonic()
    result = runners.run_cases(task, _work(tmp_path, task, code), 1).result
    assert (result.status, reason in result.detail) == ("fail", True), result.detail
    assert time.monotonic() - begin < 20


def test_a_flood_of_output_is_stopped(
    tmp_path: Path, task: TaskSpec, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(processes, "OUTPUT_LIMIT", 1 << 20)
    code = "while True:\n    print('a' * 9999)\n"
    result = runners.run_cases(task, _work(tmp_path, task, code)).result
    assert (result.status, "wrote more than 1 MiB" in result.detail) == ("fail", True)


SHOWS = """
import os
import sys
FOUND = [os.getcwd(), *sys.argv, *sys.orig_argv, *sys.path, *os.environ.values()]
FILES = [os.path.join(here, name) for here, _, names in os.walk("..") for name in names]
FILES = sorted(os.path.relpath(name) for name in FILES)
raise RuntimeError(f"{FOUND} {FILES}")
"""


def test_the_program_gets_the_work_the_cases_and_the_helper_and_no_name_of_the_task(
    tmp_path: Path, task: TaskSpec, monkeypatch: pytest.MonkeyPatch, printed: list[str]
) -> None:
    monkeypatch.setenv("SOME_SECRET", str(task.root))
    work = _work(tmp_path, task, SHOWS)
    (work / "calc" / "__pycache__").mkdir()
    (work / "calc" / "__pycache__" / "a.pyc").write_bytes(b"")
    (work / "tests" / "test_own.py").write_text("", encoding="utf-8")
    assert runners.run_cases(task, work).result.status == "fail"
    (text,) = printed
    message = text[text.index("RuntimeError: ") :]
    files = "['calc/add.py', 'case_report.py', 'cases.py', 'tests/test_add.py']"
    assert files in message.replace("'../probe', ", "").replace(", '../probe'", "")
    for name in (task.id, str(tmp_path), str(EVALS.parent), "expected", "SOME_SECRET"):
        assert name not in message, message


def test_the_folder_of_the_run_stands_below_the_tmpdir_of_the_caller(
    tmp_path: Path, task: TaskSpec, monkeypatch: pytest.MonkeyPatch, printed: list[str]
) -> None:
    """The arena finds a program that was left over by the mark that it put into TMPDIR."""
    # stands in: TMPDIR of the caller, which Python reads only once
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path / "mark-5" / "tmp"))
    (tmp_path / "mark-5" / "tmp").mkdir(parents=True)
    code = "import os\nraise RuntimeError(os.environ['TMPDIR'])\n"
    assert runners.run_cases(task, _work(tmp_path, task, code)).result.status == "fail"
    (text,) = printed
    assert "/mark-5/tmp/grade-" in text[text.index("RuntimeError: ") :]
    assert list((tmp_path / "mark-5" / "tmp").iterdir()) == []


# ---- a tool that is missing or broken ----


@pytest.mark.parametrize(("name", "tool"), [("typescript", "node"), ("rust", "rustc")])
def test_a_missing_tool_is_an_error_and_names_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str, tool: str
) -> None:
    programs._rust_tool.cache_clear()
    monkeypatch.setenv("PATH", str(tmp_path))
    task = load_task(TASKS[name])
    with pytest.raises(RunnerError, match=f"{tool} is not on PATH"):
        runners.run_cases(task, task.root / "repo")


def test_a_compiler_that_does_not_know_its_folder_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    programs._rust_tool.cache_clear()
    fake = tmp_path / "rustc"
    fake.write_text("#!/bin/sh\necho /nowhere\n", encoding="utf-8")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(RunnerError, match="rustc does not name its folder"):
        programs._rust_tool()


@pytest.mark.parametrize("name", TASKS)
def test_a_broken_tool_is_an_error_and_a_broken_answer_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    task = load_task(TASKS[name])
    broken = _work(tmp_path, task, "this is no code (")
    assert runners.run_cases(task, broken).result.status == "fail"
    assert runners._broken_tool(name) == ""
    nothing = Tool(Path("/usr/bin/false"), Path("/usr/bin"))
    language = programs.LANGUAGES[name]
    changed = {**programs.LANGUAGES, name: replace(language, tool=lambda: nothing)}
    # stands in: a tool that does not work; the one of Python runs this test
    monkeypatch.setattr(runners, "LANGUAGES", changed)
    with pytest.raises(RunnerError, match="no case program runs here: "):
        runners.run_cases(task, broken)


def test_a_machine_that_starts_no_new_program_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The first start gets the time of a build: macOS inspects the new file then. When it takes
    longer for the probe too, the machine is the cause."""
    real, limits = run, []

    def slow(args: list[str], cwd: Path, limit_s: float, env: dict[str, str]) -> processes.Ran:
        if args[-1] == "nothing":
            limits.append(limit_s)
            return processes.Ran(-9, "", "timed out")
        return real(args, cwd, limit_s, env)

    # stands in: macOS that looks at a new program for minutes before it lets it start
    monkeypatch.setattr(programs, "run", slow)
    task = load_task(TASKS["rust"])
    with pytest.raises(RunnerError, match="runs here: the first start of the program timed out"):
        runners.run_cases(task, _work(tmp_path, task), 5)
    assert limits == [programs.BUILD_LIMIT_S] * 2


def test_a_rust_answer_without_its_library_fails(tmp_path: Path) -> None:
    task = load_task(TASKS["rust"])
    work = _work(tmp_path, task)
    (work / "src" / "lib.rs").unlink()
    result = runners.run_cases(task, work).result
    assert (result.status, "does not build" in result.detail) == ("fail", True)


# ---- one program ----


def test_a_program_has_folders_of_its_own_and_nothing_of_the_caller(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SOME_SECRET", "a")
    clean_env(tmp_path)
    env = clean_env(tmp_path)
    assert set(env) == {"PATH", "HOME", "TMPDIR", "LC_ALL", "TZ"}
    assert env["PATH"] == "/usr/bin:/bin"
    assert [Path(env[name]).is_dir() for name in ("HOME", "TMPDIR")] == [True, True]


# The hour of 2026-01-01 and of 2026-07-01, each at midnight UTC.
WINTER, SUMMER = 1_767_225_600, 1_782_864_000
CLOCKS = {
    "python": f"""
import time
from case_report import report
report("winter", lambda: time.localtime({WINTER}).tm_hour)
report("summer", lambda: time.localtime({SUMMER}).tm_hour)
""",
    "typescript": f"""
import {{ report }} from "./case_report.ts";
await report("winter", () => new Date({WINTER}000).getHours());
await report("summer", () => new Date({SUMMER}000).getHours());
""",
    "rust": f"""
use crate::case_report::report;
#[repr(C)]
struct Parts {{ second_to_year: [i32; 9], more: [u64; 16] }}
unsafe extern "C" {{ fn localtime_r(at: *const i64, parts: *mut Parts) -> *mut Parts; fn tzset(); }}
fn hour(at: i64) -> i32 {{
    let mut parts = Parts {{ second_to_year: [0; 9], more: [0; 16] }};
    unsafe {{ tzset(); localtime_r(&at, &mut parts); }}
    parts.second_to_year[2]
}}
pub fn cases() {{
    report("winter", || hour({WINTER}));
    report("summer", || hour({SUMMER}));
}}
""",
}


@pytest.mark.parametrize("zone", ["the zone of the grader", "America/New_York"])
@pytest.mark.parametrize("name", TASKS)
def test_the_clock_of_the_judged_code_has_summer_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str, zone: str
) -> None:
    """In UTC each day has 24 hours, and a wrong answer that counts seconds looks right. The other
    zone shows that the variable decides inside the sandbox, and not the zone of this machine."""
    hours = {"winter": 2, "summer": 3}
    if zone == "America/New_York":
        # stands in: another value of the same setting, to show that it decides
        monkeypatch.setattr(processes, "ZONE", zone)
        hours = {"winter": 19, "summer": 20}
    language = programs.LANGUAGES[name]
    claims, ran = said(tmp_path, name, {language.case_file: CLOCKS[name], "src/lib.rs": ""})
    assert {case: claim.value for case, claim in claims.items()} == hours, ran.text


# Each writes one byte at two places of a file: the last one that is allowed, and the one behind it.
# The file has a hole before the byte, so it takes no room on the disk.
WRITERS = {
    "python": """
from case_report import report


def put(place):
    with open("large", "wb", buffering=0) as file:
        file.seek(place)
        return file.write(b"x")


report("within", put, LIMIT - 1)
report("beyond", put, LIMIT)
""",
    "typescript": """
import { closeSync, openSync, writeSync } from "node:fs";
import { report } from "./case_report.ts";

function put(place: number): number {
  const file = openSync("large", "w");
  const count = writeSync(file, new Uint8Array(1), 0, 1, place);
  closeSync(file);
  return count;
}

await report("within", () => put(LIMIT - 1));
await report("beyond", () => put(LIMIT));
""",
    "rust": """
use crate::case_report::report;
use std::io::{Seek, SeekFrom, Write};

fn put(place: u64) -> Option<usize> {
    let mut file = std::fs::File::create("large").ok()?;
    file.seek(SeekFrom::Start(place)).ok()?;
    file.write(b"x").ok()
}

pub fn cases() {
    report("within", || put(LIMIT - 1));
    report("beyond", || put(LIMIT));
}
""",
}


@pytest.mark.parametrize("name", TASKS)
def test_the_judged_code_cannot_write_a_file_beyond_the_limit(tmp_path: Path, name: str) -> None:
    """Python gets an error for it. Node and Rust programs end there, or get an error too."""
    text = WRITERS[name].replace("LIMIT", str(processes.FILE_LIMIT))
    files = {programs.LANGUAGES[name].case_file: text, "src/lib.rs": ""}
    claims, ran = said(tmp_path, name, files)
    assert claims["within"].value == 1, ran.text
    beyond = claims.get("beyond")
    assert ran.code != 0 if beyond is None else beyond.value is None, ran.text


def test_a_lower_limit_of_the_caller_stays(tmp_path: Path) -> None:
    """The limit is only ever lowered. A caller that has a smaller one can still grade."""
    code = "import resource; print(resource.getrlimit(resource.RLIMIT_FSIZE))"
    ran = run([sys.executable, "-c", code], tmp_path, 20, clean_env(tmp_path))
    assert ran == processes.Ran(0, f"{(processes.FILE_LIMIT, processes.FILE_LIMIT)}\n", "")
    outer = (
        "import resource, sys; from pathlib import Path\n"
        "from harness_eval.graders.processes import clean_env, run\n"
        "resource.setrlimit(resource.RLIMIT_FSIZE, (1 << 20, 1 << 20))\n"
        f"here = Path({str(tmp_path)!r})\n"
        f"print(run([sys.executable, '-c', {code!r}], here, 20, clean_env(here)))\n"
    )
    ran = run([sys.executable, "-c", outer], tmp_path, 20, dict(os.environ))
    assert "(1048576, 1048576)" in ran.text


def test_a_stopped_program_has_ended_when_the_run_returns(tmp_path: Path) -> None:
    ran = run(["/bin/sleep", "30"], tmp_path, 0.2, clean_env(tmp_path))
    assert (ran.code, ran.problem) == (-9, "timed out after 0.2 s")


def test_a_program_reads_nothing_of_the_caller(tmp_path: Path) -> None:
    code = "import sys; print(sys.stdin.read() == '', len(sys.argv))"
    ran = run([sys.executable, "-c", code], tmp_path, 20, dict(os.environ))
    assert ran == (0, "True 1\n", "")
