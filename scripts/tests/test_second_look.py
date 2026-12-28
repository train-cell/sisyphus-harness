"""The second look at a test file that failed beside everything else (docs/DECISIONS.md, D53).

Real test programs run here: pytest, vitest, Playwright and one that cargo builds."""

import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import gate
import pytest
from harness_dev import steps
from harness_dev.second_look import look_again
from tests.conftest import REPO, run_check
from tests.traces import HEAD, commit

GOOD = "def test_good():\n    pass\n"
BAD = "def test_bad():\n    assert False\n"
# Too slow for once: the first run fails, and every later one passes.
SLOW_ONCE = """from pathlib import Path


def test_quick():
    seen = Path(__file__).with_suffix(".seen")
    is_first = not seen.exists()
    seen.touch()
    assert not is_first


def test_steady():
    pass
"""
# Its bad test is there only in the first run.
GETS_AWAY = """from pathlib import Path

seen = Path(__file__).with_suffix(".seen")
if not seen.exists():
    seen.touch()

    def test_bad():
        assert False


def test_good():
    pass
"""
# One of its two tests fails each time, and never the same one twice.
BY_TURNS = SLOW_ONCE.replace(
    "def test_steady():\n    pass",
    "def test_steady():\n    seen = Path(__file__).with_suffix('.seen')\n"
    "    assert seen.read_text() != 'xx'",
).replace("seen.touch()", "seen.write_text('x' if is_first else 'xx')")
# The second time somebody stops pytest after the first test.
STOPS = SLOW_ONCE.replace("import Path\n", "import Path\n\nimport pytest\n").replace(
    "assert not is_first", "assert not is_first\n    pytest.exit('enough', returncode=0)"
)
# The second time its program ends well before any result is written.
SAYS_NOTHING_THEN = (
    SLOW_ONCE
    + """

if Path(__file__).with_suffix(".seen").exists():
    import os

    os._exit(0)
"""
)
# The first time the second test is not started at all.
TAKES_AWAY = SLOW_ONCE.replace("test_quick()", "test_quick(request)").replace(
    "    assert not", "    if is_first:\n        del request.session.items[1:]\n    assert not"
)
CRASHES = "import os\n\n\ndef test_ends():\n    os._exit(1)\n"
# Its program ends well before any result is written, so only the missing results show it.
ENDS_EARLY = "import os\n\n\ndef test_ends():\n    os._exit(0)\n"
# One of its tests is too slow for once, and while it was loaded it tried to leave the computer.
LEAVES = """import contextlib
import socket
from pathlib import Path

if not Path(__file__).with_suffix(".seen").exists():
    with contextlib.suppress(OSError):
        socket.create_connection(("192.0.2.1", 9), timeout=0.2)
""" + SLOW_ONCE.replace("from pathlib import Path\n", "")
# A test of it fails once, and its results are written. Then the program dies, once.
DIES_AFTERWARDS = (
    "import atexit\nimport os\n"
    + SLOW_ONCE
    + """

if not Path(__file__).with_suffix(".seen").exists():
    atexit.register(os.abort)
"""
)
# The other way round: all its tests pass the second time, and then the program dies.
DIES_THEN = DIES_AFTERWARDS.replace("if not Path", "if Path")

type Look = Callable[..., tuple[subprocess.CompletedProcess[str], dict[str, Any]]]


@pytest.fixture
def looked(sandbox_repo: Path) -> Look:
    """The real check over these Python test files, in a copy of the project, and its report."""
    for name in ("conftest.py", "pyproject.toml"):
        shutil.copy(REPO / name, sandbox_repo / name)
    shutil.rmtree(sandbox_repo / "scripts" / "tests")

    def run(**files: str) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
        folder = sandbox_repo / "python" / "tests"
        folder.mkdir(parents=True, exist_ok=True)
        for name, text in files.items():
            (folder / f"test_{name}.py").write_text(text, encoding="utf-8")
        done = run_check(sandbox_repo, "--only", "test-python")
        report = sandbox_repo / ".cache" / "check" / "last-partial.json"
        return done, json.loads(report.read_text(encoding="utf-8"))

    return run


@pytest.mark.usefixtures("local_tools")
def test_a_test_that_was_too_slow_once_passes_and_its_name_is_told(
    looked: Look, sandbox_repo: Path
) -> None:
    done, report = looked(good=GOOD, slow=SLOW_ONCE)
    assert done.returncode == 0, done.stdout + done.stderr
    name = "python/tests/test_slow.py::test_quick"
    assert f"seen twice: {name}\n" in done.stdout
    assert report["ok"] is True
    assert report["second_look"] == [
        {
            "step": "test-python",
            "file": "python/tests/test_slow.py",
            "tests": [name],
            "passed": True,
        }
    ]
    assert report["tests"][name] == "passed" and len(report["tests"]) == 3
    assert "at a second look: python/tests/test_slow.py" in report["steps"]["test-python"]["note"]
    logs = sandbox_repo / ".cache" / "check"
    assert "assert not is_first" in (logs / "test-python.log").read_text(encoding="utf-8")
    again = (logs / "test-python.again.log").read_text(encoding="utf-8")
    assert "2 passed" in again and "test_good.py" not in again


@pytest.mark.usefixtures("local_tools")
@pytest.mark.parametrize("text", [BAD, GETS_AWAY], ids=["fails again", "is not there again"])
def test_a_test_that_does_not_pass_the_second_time_fails_the_check(looked: Look, text: str) -> None:
    done, report = looked(good=GOOD, bad=text, slow=SLOW_ONCE)
    assert done.returncode == 1 and "failed: test-python" in done.stdout
    assert report["ok"] is False
    assert [(look["file"], look["passed"]) for look in report["second_look"]] == [
        ("python/tests/test_bad.py", False),
        ("python/tests/test_slow.py", True),
    ]
    assert report["tests"]["python/tests/test_bad.py::test_bad"] == "failed"


@pytest.mark.usefixtures("local_tools")
@pytest.mark.parametrize(
    ("text", "steady"),
    [(BY_TURNS, "failed"), (STOPS, "passed"), (DIES_THEN, "passed")],
    ids=["by turns", "is stopped", "dies"],
)
def test_the_report_tells_what_failed_only_the_second_time(
    looked: Look, text: str, steady: str
) -> None:
    done, report = looked(odd=text)
    assert done.returncode == 1 and "failed: test-python" in done.stdout, done.stderr
    assert [look["passed"] for look in report["second_look"]] == [False]
    tests = {name.split("::")[1]: state for name, state in report["tests"].items()}
    assert tests == {"test_quick": "failed", "test_steady": steady}


@pytest.mark.usefixtures("local_tools")
def test_the_second_look_of_an_earlier_check_does_not_count(
    looked: Look, sandbox_repo: Path
) -> None:
    assert looked(odd=SLOW_ONCE)[1]["second_look"][0]["passed"] is True
    (sandbox_repo / "python" / "tests" / "test_odd.seen").unlink()
    done, report = looked(odd=SAYS_NOTHING_THEN)
    assert done.returncode == 1, done.stdout + done.stderr
    assert [look["passed"] for look in report["second_look"]] == [False]
    # And no old log lets anybody believe that somebody looked again this time.
    again = sandbox_repo / ".cache" / "check" / "test-python.again.log"
    assert again.exists()
    assert looked(odd=GOOD)[1]["second_look"] == [] and not again.exists()


@pytest.mark.usefixtures("local_tools")
@pytest.mark.parametrize(
    "files",
    [
        {f"slow_{number}": SLOW_ONCE for number in range(4)},
        {"slow": SLOW_ONCE, "crash": CRASHES},
        {"slow": SLOW_ONCE, "broken": "import not_there\n" + GOOD},
        {"slow": SLOW_ONCE, "early": ENDS_EARLY},
        {"dies": DIES_AFTERWARDS},
        {"takes": TAKES_AWAY},
        {"leaves": LEAVES},
    ],
    ids=[
        "four files",
        "one that crashed",
        "one that cannot be imported",
        "one without results",
        "one that crashed after its tests",
        "one that never started a test",
        "one that tried to leave the computer",
    ],
)
def test_nobody_looks_again_when_it_is_no_accident(looked: Look, files: dict[str, str]) -> None:
    done, report = looked(good=GOOD, **files)
    assert done.returncode == 1, done.stdout + done.stderr
    assert report["second_look"] == []
    assert "seen twice" not in done.stdout


@pytest.mark.usefixtures("local_tools")
@pytest.mark.skipif(sys.platform != "darwin", reason="only macOS has the wall without a network")
def test_the_run_without_a_network_looks_again_and_the_gate_says_so(
    looked: Look, sandbox_repo: Path
) -> None:
    """The real wall, the real check and the real gate, as in the landing of a gate."""
    (sandbox_repo / "docs" / "trace").mkdir()
    trace = f"# gate-M0\n\nStatus: building\n\n{HEAD}"
    (sandbox_repo / "docs" / "trace" / "gate-M0.md").write_text(trace, encoding="utf-8")
    # The first run is an ordinary one. Its report says nothing about a run without a network.
    assert looked(good=GOOD, slow=SLOW_ONCE)[0].returncode == 0
    seen = sandbox_repo / "python" / "tests" / "test_slow.seen"
    seen.unlink()
    exclude = sandbox_repo / ".git" / "info" / "exclude"
    exclude.write_text(".venv\nnode_modules\n.cache\n*.seen\n__pycache__\n", encoding="utf-8")
    commit(sandbox_repo, "tests")
    wall = ["bash", str(sandbox_repo / "scripts" / "no-network.sh")]
    check = [str(REPO / ".venv/bin/python"), str(sandbox_repo / "scripts/harness_dev/check.py")]
    done = subprocess.run(
        [*wall, *check, "--only", "test-python"],
        cwd=sandbox_repo,
        env={**os.environ, "UV_PROJECT_ENVIRONMENT": str(REPO / ".venv")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    name = "python/tests/test_slow.py::test_quick"
    assert f"seen twice: {name}\n" in done.stdout and "check (no-network)" in done.stdout
    file = sandbox_repo / ".cache" / "check" / "last-no-network.json"
    report = json.loads(file.read_text(encoding="utf-8"))
    assert report["ok"] is True and report["steps"]["network-closed"]["status"] == "passed"
    assert [(look["tests"], look["passed"]) for look in report["second_look"]] == [([name], True)]
    # A landing runs both, one after the other, and the logs of the first one are still there.
    for folder in (file.parent, file.parent / "no-network"):
        assert "assert not is_first" in (folder / "test-python.log").read_text(encoding="utf-8")
        assert "2 passed" in (folder / "test-python.again.log").read_text(encoding="utf-8")
    assert (
        f"passed at a second look without a network: {name}"
        in gate.gate_report(sandbox_repo, "M0")[0]
    )


def finished(
    outcome: steps.Outcome, *others: steps.Outcome
) -> dict[str, tuple[steps.Outcome, float]]:
    return {"test-rust": (outcome, 1.0)} | {
        f"other-{at}": (one, 1.0) for at, one in enumerate(others)
    }


RUST_SLOW_ONCE = """#[test]
fn quick() {
    let seen = std::path::Path::new("seen");
    let is_first = !seen.exists();
    std::fs::write(seen, "").unwrap();
    assert!(!is_first);
}
"""
# The program dies after its last word, once.
RUST_DIES_AFTERWARDS = (
    RUST_SLOW_ONCE.replace(
        "    assert!", "    if is_first {\n        unsafe { atexit(die) };\n    }\n    assert!"
    )
    + """
unsafe extern "C" {
    fn atexit(last: extern "C" fn()) -> i32;
}

extern "C" fn die() {
    std::process::abort();
}
"""
)


@pytest.mark.parametrize("problem", ["a file that cargo does not run", "a crash after the tests"])
def test_a_rust_test_gets_no_second_look_when_more_is_wrong(
    rust_project: steps.Context, problem: str
) -> None:
    folder = rust_project.root / "crates" / "prog"
    dies = problem == "a crash after the tests"
    text = RUST_DIES_AFTERWARDS if dies else RUST_SLOW_ONCE
    (folder / "tests" / "runs.rs").write_text(text, encoding="utf-8")
    if not dies:
        (folder / "tests" / "lost.rs").write_text("#[test]\nfn lost() {}\n", encoding="utf-8")
        manifest = (folder / "Cargo.toml").read_text(encoding="utf-8")
        named = '\nautotests = false\n\n[[test]]\nname = "runs"\n\n[dependencies]'
        (folder / "Cargo.toml").write_text(
            manifest.replace("\n\n[dependencies]", named, 1), encoding="utf-8"
        )
    first = steps.step_test_rust(rust_project)
    assert first.tests == {"crates/prog/tests/runs.rs::quick": "failed"}
    assert dies or "crates/prog/tests/lost.rs" in first.note
    done = finished(first)
    assert look_again(rust_project, done) == []
    assert done["test-rust"][0].status == steps.FAILED


def test_two_rust_programs_of_one_file_are_not_mistaken_for_each_other(
    rust_project: steps.Context,
) -> None:
    """Both fail once. One of them that passes alone says nothing about the other."""
    folder = rust_project.root / "crates" / "prog"
    own = 'std::env::current_exe().unwrap().with_extension("seen")'
    text = RUST_SLOW_ONCE.replace('std::path::Path::new("seen")', own).replace(
        "write(seen", "write(&seen"
    )
    (folder / "tests" / "runs.rs").write_text(text, encoding="utf-8")
    with (folder / "Cargo.toml").open("a", encoding="utf-8") as manifest:
        for name in ("runs", "again"):
            manifest.write(f'\n[[test]]\nname = "{name}"\npath = "tests/runs.rs"\n')
    first = steps.step_test_rust(rust_project)
    assert first.failed_files == ["crates/prog/tests/runs.rs"] * 2
    done = finished(first)
    assert [look["passed"] for look in look_again(rust_project, done)] == [False, False]
    assert done["test-rust"][0].status == steps.FAILED


def test_a_rust_test_gets_its_second_look_too(rust_project: steps.Context) -> None:
    runs = rust_project.root / "crates" / "prog" / "tests" / "runs.rs"
    runs.write_text(RUST_SLOW_ONCE, encoding="utf-8")
    first = steps.step_test_rust(rust_project)
    name = "crates/prog/tests/runs.rs::quick"
    assert first.status == steps.FAILED and first.tests == {name: "failed"}
    # Another step has failed for a reason of its own, so the check fails anyway.
    lint = steps.Outcome(steps.FAILED, "exit code 1")
    assert look_again(rust_project, finished(first, lint)) == []
    done = finished(first, steps.Outcome(steps.PASSED))
    assert [look["passed"] for look in look_again(rust_project, done)] == [True]
    assert done["test-rust"][0].status == steps.PASSED
    assert done["test-rust"][0].tests == {name: "passed"}


TYPESCRIPT_HEAD = """import { existsSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
const seen = new URL("./NAME.seen", import.meta.url);
const isFirst = !existsSync(seen);
writeFileSync(seen, "");
"""
TS_SLOW = "it('is quick', () => expect(isFirst).toBe(false));\nit('is steady', () => {});\n"
TS_NOT_LOADED = "if (isFirst) throw new Error('no kernel in time');\nit('is there', () => {});\n"
OUTSIDE = "::(something outside of its tests failed)"


@pytest.fixture
def typescript_project(tmp_path: Path) -> Callable[..., steps.Context]:
    """A small project for the real vitest, with these test files."""

    def make(config: str = "export default {};\n", **files: str) -> steps.Context:
        root = tmp_path / "typescript"
        folder = root / "packages" / "x"
        folder.mkdir(parents=True)
        (root / "node_modules").symlink_to(REPO / "node_modules")
        (root / "vitest.config.ts").write_text(config, encoding="utf-8")
        for name, text in files.items():
            head = TYPESCRIPT_HEAD.replace("NAME", name)
            (folder / f"{name}.test.ts").write_text(head + text, encoding="utf-8")
        subprocess.run(["git", "-C", str(root), "init", "-q"], check=True)
        (root / ".git" / "info" / "exclude").write_text("node_modules\n", encoding="utf-8")
        log_dir = tmp_path / "log"
        log_dir.mkdir()
        return steps.Context(root, "full", {"typescript"}, [], log_dir)

    return make


def test_a_typescript_test_gets_its_second_look_too(
    typescript_project: Callable[..., steps.Context],
) -> None:
    context = typescript_project(slow=TS_SLOW, start=TS_NOT_LOADED)
    first = steps.step_test_typescript(context)
    assert first.status == steps.FAILED
    assert first.failed_files == ["packages/x/slow.test.ts", "packages/x/start.test.ts"]
    done = {"test-typescript": (first, 1.0)}
    looks = look_again(context, done)
    assert [(look["tests"], look["passed"]) for look in looks] == [
        (["packages/x/slow.test.ts::is quick"], True),
        (["packages/x/start.test.ts::(file could not be loaded)"], True),
    ]
    assert done["test-typescript"][0].status == steps.PASSED
    assert done["test-typescript"][0].tests == {
        "packages/x/slow.test.ts::is quick": "passed",
        "packages/x/slow.test.ts::is steady": "passed",
        "packages/x/start.test.ts::is there": "passed",
    }


HOOKS = {
    "after": "afterAll(() => { if (BAD) throw new Error('left behind'); });\n"
    "it('is there', () => {});\n",
    "before": "beforeAll(() => { if (BAD) throw new Error('too slow'); });\n"
    "it('is there', () => {});\n",
    "inside": "describe('a part', () => {\n  beforeAll(() => { if (BAD) throw new Error('x'); });\n"
    "  it('is there', () => {});\n});\n",
}


@pytest.mark.parametrize("hook", sorted(HOOKS))
@pytest.mark.parametrize("always", [True, False], ids=["always", "once"])
def test_a_hook_that_fails_is_a_failure_of_its_file(
    typescript_project: Callable[..., steps.Context], hook: str, always: bool
) -> None:
    """vitest names no failed test then, so the slow file beside it must not speak for the step."""
    text = HOOKS[hook].replace("BAD", "true" if always else "isFirst")
    context = typescript_project(slow=TS_SLOW, hook=text)
    first = steps.step_test_typescript(context)
    assert first.tests[f"packages/x/hook.test.ts{OUTSIDE}"] == "failed"
    done = {"test-typescript": (first, 1.0)}
    looks = look_again(context, done)
    assert [(look["file"], look["passed"]) for look in looks] == [
        ("packages/x/hook.test.ts", not always),
        ("packages/x/slow.test.ts", True),
    ]
    last = done["test-typescript"][0]
    assert last.status == (steps.FAILED if always else steps.PASSED)
    assert (f"packages/x/hook.test.ts{OUTSIDE}" in last.tests) is always


def test_a_hook_that_fails_beside_a_test_is_told_too(
    typescript_project: Callable[..., steps.Context],
) -> None:
    """The guard against the network speaks in such a hook, so nobody may overlook it."""
    context = typescript_project(both=HOOKS["after"].replace("BAD", "isFirst") + TS_SLOW)
    done = {"test-typescript": (steps.step_test_typescript(context), 1.0)}
    assert [(look["tests"], look["passed"]) for look in look_again(context, done)] == [
        ([f"packages/x/both.test.ts{OUTSIDE}", "packages/x/both.test.ts::is quick"], True)
    ]


SKIPS = {
    "that failed": "it.skipIf(!isFirst)('is there', () => expect(1).toBe(2));\n",
    "that had passed": TS_SLOW + "it.skipIf(!isFirst)('is there', () => {});\n",
    "that nobody knew": TS_SLOW + "if (!isFirst) it.skip('is new', () => {});\n",
    # Nobody knows whether the hook or the test itself was the reason at first.
    "of a hook that failed": "beforeAll(() => { if (isFirst) throw new Error('x'); });\n"
    "it.skipIf(!isFirst)('is there', () => {});\nit('is good', () => {});\n",
    "of a file that was not loaded": "if (isFirst) throw new Error('x');\n"
    "it.skip('is there', () => {});\n",
}


@pytest.mark.parametrize("which", sorted(SKIPS))
def test_a_test_that_is_skipped_the_second_time_has_not_passed(
    typescript_project: Callable[..., steps.Context], which: str
) -> None:
    context = typescript_project(odd=SKIPS[which])
    done = {"test-typescript": (steps.step_test_typescript(context), 1.0)}
    assert [look["passed"] for look in look_again(context, done)] == [False]
    assert done["test-typescript"][0].status == steps.FAILED


# vitest starts this file before all tests. What it gives back runs when they have ended.
ENDS_BADLY = """import { existsSync, writeFileSync } from "node:fs";
const seen = new URL("./ends.seen", import.meta.url);
export default () => () => {
  if (existsSync(seen)) return;
  writeFileSync(seen, "");
  END
};
"""


@pytest.mark.parametrize(
    "end",
    [
        "throw new Error('left behind');",
        "process.kill(process.pid, 'SIGKILL');",
        "setTimeout(() => { throw new Error('late'); }, 0);\n  return new Promise(() => {});",
        "Promise.reject(new Error('late'));\n  return new Promise(() => {});",
        "return new Promise((done) => setTimeout(done, 0, Promise.reject(new Error('late'))));",
    ],
    ids=[
        "an error during the close",
        "a crash after the tests",
        "an error that ends Node",
        "a promise that ends Node",
        "a promise that ends Node before the close",
    ],
)
def test_nobody_looks_again_when_vitest_itself_ended_badly(
    typescript_project: Callable[..., steps.Context], end: str
) -> None:
    config = 'export default { test: { globalSetup: ["./ends.ts"] } };\n'
    context = typescript_project(config, slow=TS_SLOW)
    (context.root / "ends.ts").write_text(ENDS_BADLY.replace("END", end), encoding="utf-8")
    first = steps.step_test_typescript(context)
    assert first.status == steps.FAILED
    assert first.tests["packages/x/slow.test.ts::is quick"] == "failed", "the report was written"
    done = {"test-typescript": (first, 1.0)}
    assert look_again(context, done) == []
    assert done["test-typescript"][0].status == steps.FAILED


LOOSE = {
    "an error that nobody caught": "setTimeout(() => { throw new Error('late'); }, 0);\n"
    "it('waits', () => new Promise((done) => setTimeout(done, 100)));\n",
    "a promise that nobody watched": "Promise.reject(new Error('late'));\n"
    "it('waits', () => new Promise((done) => setTimeout(done, 100)));\n",
    "a file without a test": "",
}


@pytest.mark.parametrize("problem", sorted(LOOSE))
def test_nobody_looks_again_when_vitest_lays_an_error_to_no_test(
    typescript_project: Callable[..., steps.Context], problem: str
) -> None:
    context = typescript_project(slow=TS_SLOW)
    # No pattern of the configuration finds the file without a test.
    name = "lost.spec.mts" if not LOOSE[problem] else "loose.test.ts"
    config = 'export default { test: { include: ["**/*.test.ts"] } };\n'
    (context.root / "vitest.config.ts").write_text(config, encoding="utf-8")
    text = "import { it } from 'vitest';\n" + LOOSE[problem]
    (context.root / "packages" / "x" / name).write_text(text, encoding="utf-8")
    first = steps.step_test_typescript(context)
    assert first.status == steps.FAILED
    assert first.tests["packages/x/slow.test.ts::is quick"] == "failed"
    done = {"test-typescript": (first, 1.0)}
    assert look_again(context, done) == []
    assert done["test-typescript"][0].status == steps.FAILED


def test_a_file_with_a_similar_name_does_not_speak_for_the_failed_one(
    typescript_project: Callable[..., steps.Context],
) -> None:
    """The name is only a filter for vitest, and it fits this longer one too."""
    context = typescript_project(slow=TS_NOT_LOADED)
    failed = context.root / "packages" / "x" / "slow.test.ts"
    other = context.root / "packages" / "y" / "packages" / "x" / "slow.test.ts"
    other.parent.mkdir(parents=True)
    other.write_text(failed.read_text(encoding="utf-8").replace("slow.seen", "../slow.seen"))
    (other.parent.parent / "slow.seen").touch()
    first = steps.step_test_typescript(context)
    assert first.failed_files == ["packages/x/slow.test.ts"]
    # The failed file is gone now, and only the other one is left.
    failed.unlink()
    done = {"test-typescript": (first, 1.0)}
    assert [look["passed"] for look in look_again(context, done)] == [False]
    assert "passed" in (context.log_dir / "test-typescript.again.log").read_text(encoding="utf-8")


BROWSER_HEAD = """import { existsSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
const seen = new URL("./NAME.seen", import.meta.url);
"""
# Each test has a program of its own after one that failed, so only the end of the file says that
# somebody was here.
FIRST_TIME = "const isFirst = !existsSync(seen);\n"
BROWSER_ENDS = "test.afterAll(() => writeFileSync(seen, ''));\n"
BROWSER_SLOW = (
    "test('is quick', () => expect(isFirst).toBe(false));\ntest('is steady', () => {});\n"
)
BROWSER_CONFIG = """import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "./e2e", outputDir: "../../first", MORE });
"""

GOOD_BROWSER = "test('is there', () => {});\n"

type Browser = Callable[..., steps.Context]


@pytest.fixture
def browser_project(tmp_path: Path) -> Browser:
    """A small project for the real Playwright. No test in it opens a browser."""

    def make(more: str = "workers: 2", /, **files: str) -> steps.Context:
        root = tmp_path / "browser"
        folder = root / "apps" / "web" / "e2e"
        folder.mkdir(parents=True)
        (root / "node_modules").symlink_to(REPO / "node_modules")
        config = BROWSER_CONFIG.replace("MORE", more)
        (folder.parent / "playwright.config.ts").write_text(config, encoding="utf-8")
        (root / "package.json").write_text('{ "type": "module" }\n', encoding="utf-8")
        for name, text in files.items():
            head = BROWSER_HEAD.replace("NAME", name) + FIRST_TIME
            (folder / f"{name}.spec.ts").write_text(head + text + BROWSER_ENDS, encoding="utf-8")
        subprocess.run(["git", "-C", str(root), "init", "-q"], check=True)
        (root / ".git" / "info" / "exclude").write_text("node_modules\n", encoding="utf-8")
        log_dir = tmp_path / "log"
        log_dir.mkdir()
        return steps.Context(root, "full", {"typescript"}, [], log_dir)

    return make


def browser_looks(context: steps.Context) -> tuple[steps.Outcome, list[bool], steps.Outcome]:
    """What the step has said at first, whether each second look was good, and what counts."""
    first = steps.step_test_browser(context)
    at_first = steps.Outcome(first.status, first.note, dict(first.tests), list(first.failed_files))
    done = {"test-browser": (first, 1.0)}
    looks = look_again(context, done)
    return at_first, [look["passed"] for look in looks], done["test-browser"][0]


def test_a_browser_test_gets_its_second_look_too(browser_project: Browser) -> None:
    """Also one that a helper has written, which cannot run without the file that calls it."""
    context = browser_project(
        slow=BROWSER_SLOW, helped="shared(isFirst);\n", good="test('a', () => {});\n"
    )
    folder = context.root / "apps" / "web" / "e2e"
    (folder / "support").mkdir()
    (folder / "support" / "shared.ts").write_text(
        "import { expect, test } from '@playwright/test';\n"
        "export const shared = (isFirst: boolean) =>\n"
        "  test.describe('a look', () => test('is good', () => expect(isFirst).toBe(false)));\n",
        encoding="utf-8",
    )
    helped = folder / "helped.spec.ts"
    helped.write_text(
        'import { shared } from "./support/shared";\n' + helped.read_text(encoding="utf-8"),
        encoding="utf-8",
    )
    first, passed, last = browser_looks(context)
    assert first.status == steps.FAILED
    assert first.failed_files == ["apps/web/e2e/helped.spec.ts", "apps/web/e2e/slow.spec.ts"]
    assert (passed, last.status) == ([True, True], steps.PASSED)
    assert last.tests == {
        "apps/web/e2e/good.spec.ts::a": "passed",
        "apps/web/e2e/helped.spec.ts::a look > is good": "passed",
        "apps/web/e2e/slow.spec.ts::is quick": "passed",
        "apps/web/e2e/slow.spec.ts::is steady": "passed",
    }


def test_the_second_look_at_a_browser_test_leaves_what_the_first_run_has_kept(
    browser_project: Browser,
) -> None:
    """Playwright empties its folder at each start, and with it the pictures of what failed."""
    keeps = (
        "import { mkdirSync } from 'node:fs';\n"
        "test('is quick', ({}, info) => {\n"
        "  mkdirSync(info.outputDir, { recursive: true });\n"
        "  writeFileSync(info.outputPath('picture.txt'), isFirst ? 'first' : 'second');\n"
        "  expect(isFirst).toBe(false);\n});\n"
    )
    # This one has a name in which the other one's stands.
    context = browser_project(slow=keeps, very_slow="test('is there', () => {});\n")
    _first, passed, _last = browser_looks(context)
    assert passed == [True]
    kept = [path.read_text(encoding="utf-8") for path in context.root.glob("first/*/picture.txt")]
    assert kept == ["first"]
    logs = [context.log_dir / f"test-browser{more}.log" for more in ("", ".again")]
    assert all(log.stat().st_size > 0 for log in logs)
    again = json.loads((context.log_dir / "playwright-again.json").read_text(encoding="utf-8"))
    assert [suite["file"] for suite in again["suites"]] == ["slow.spec.ts"]


BROWSER_HOOKS = {
    "before": "test.describe('a part', () => {\n"
    "  test.beforeAll(() => { if (BAD) throw new Error('too slow'); });\n"
    "  test('one', () => {});\n  test('two', () => {});\n});\n",
    "after": "test('one', () => {});\ntest('two', () => {});\n"
    "test.afterAll(() => { if (BAD) throw new Error('left behind'); });\n",
}


@pytest.mark.parametrize("hook", sorted(BROWSER_HOOKS))
@pytest.mark.parametrize("always", [True, False], ids=["always", "once"])
def test_a_hook_of_browser_tests_that_fails_is_a_failure_of_its_file(
    browser_project: Browser, hook: str, always: bool
) -> None:
    text = BROWSER_HOOKS[hook].replace("BAD", "true" if always else "isFirst")
    first, passed, last = browser_looks(browser_project(slow=BROWSER_SLOW, hook=text))
    assert first.failed_files == ["apps/web/e2e/hook.spec.ts", "apps/web/e2e/slow.spec.ts"]
    assert passed == [not always, True]
    assert last.status == (steps.FAILED if always else steps.PASSED)


def test_a_browser_test_that_never_began_has_not_passed(browser_project: Browser) -> None:
    """Playwright calls it skipped, like one that says itself that it is not for this computer."""
    serial = (
        "test.describe('in order', () => {\n  test.describe.configure({ mode: 'serial' });\n"
        "  test('one', () => expect(isFirst).toBe(false));\n"
        "  test('two', () => { SECOND });\n});\n"
        "test('not here', () => { test.skip(true, 'another computer'); });\n"
    )
    name = "apps/web/e2e/row.spec.ts::"
    context = browser_project(row=serial.replace("SECOND", ""))
    first, passed, last = browser_looks(context)
    assert first.tests == {
        f"{name}in order > one": "failed",
        f"{name}in order > two": "failed",
        f"{name}not here": "skipped",
    }
    assert (passed, last.status) == ([True], steps.PASSED)
    assert last.tests[f"{name}not here"] == "skipped"


BROWSER_LOST = {
    "that failed": "test('is there', () => { test.skip(!isFirst); expect(1).toBe(2); });\n",
    # After a failure the rest of the file begins anew, so this one comes first.
    "that had passed": "test('is there', () => { test.skip(!isFirst); });\n" + BROWSER_SLOW,
    "that began only at first": "test.describe('a', () => {\n"
    "  test.beforeAll(() => { if (isFirst) throw new Error('x'); });\n"
    "  test('one', () => {});\n  test('two', () => { test.skip(!isFirst); });\n});\n",
    "that is gone": BROWSER_SLOW + "if (isFirst) test('is there', () => {});\n",
    "that fails each time": "test('is there', () => expect(1).toBe(2));\n",
    # Playwright writes what it has seen beside the test and compares the next run with it.
    "that writes down what it wants": "test('is there', () => {\n"
    "  expect('anything').toMatchSnapshot('wanted.txt');\n});\n",
}


@pytest.mark.parametrize("which", sorted(BROWSER_LOST))
def test_a_browser_test_is_not_good_without_a_pass_at_the_second_look(
    browser_project: Browser, which: str
) -> None:
    first, passed, last = browser_looks(browser_project(odd=BROWSER_LOST[which]))
    assert first.failed_files == ["apps/web/e2e/odd.spec.ts"]
    assert (passed, last.status) == ([False], steps.FAILED)


# What else can be wrong beside a slow test: the configuration, and a second file.
BROWSER_WRONG = {
    "a program of the tests died": (
        "workers: 2",
        "test('dies', () => { if (isFirst) { writeFileSync(seen, ''); process.exit(3); } });\n",
    ),
    "a program of a group of tests died": (
        "workers: 2",
        "test.describe('a', () => {\n  test('dies', () => {\n"
        "    if (isFirst) { writeFileSync(seen, ''); process.exit(3); }\n  });\n});\n",
    ),
    "a file cannot be loaded": ("workers: 2", "await import('./nowhere');\n"),
    "the page could not be built": ("workers: 2, globalSetup: './broken.ts'", ""),
    "something failed after all tests": ("workers: 2, globalTeardown: './broken.ts'", ""),
    "somebody pressed Ctrl+C": (
        "workers: 2",
        "test('stops', async () => {\n  process.kill(process.ppid, 'SIGINT');\n"
        "  await new Promise((done) => setTimeout(done, 5_000));\n});\n",
    ),
    "it ended at its first failure": ("workers: 1, maxFailures: 1", "test('b', () => {});\n"),
    "a file was left out": ("workers: 2, testIgnore: '**/more.spec.ts'", "test('b', () => {});\n"),
}


@pytest.mark.parametrize("problem", sorted(BROWSER_WRONG))
def test_nobody_looks_again_when_more_than_a_browser_test_is_wrong(
    browser_project: Browser, problem: str
) -> None:
    config, text = BROWSER_WRONG[problem]
    context = browser_project(config, a_slow=BROWSER_SLOW, more=text or "test('b', () => {});\n")
    (context.root / "apps" / "web" / "broken.ts").write_text(
        "export default () => { throw new Error('broken'); };\n", encoding="utf-8"
    )
    first, passed, last = browser_looks(context)
    assert (first.status, first.failed_files, passed) == (steps.FAILED, [], [])
    assert last.status == steps.FAILED


def test_a_second_look_at_a_browser_test_that_ends_badly_is_not_good(
    browser_project: Browser,
) -> None:
    """All its tests pass then, and something beside them does not."""
    context = browser_project("globalTeardown: './ends.ts'", slow=BROWSER_SLOW)
    (context.root / "apps" / "web" / "ends.ts").write_text(
        "import { existsSync, writeFileSync } from 'node:fs';\n"
        "const seen = new URL('./ends.seen', import.meta.url);\n"
        "export default () => {\n  if (existsSync(seen)) throw new Error('left behind');\n"
        "  writeFileSync(seen, '');\n};\n",
        encoding="utf-8",
    )
    first, passed, last = browser_looks(context)
    assert first.failed_files == ["apps/web/e2e/slow.spec.ts"]
    assert (passed, last.status) == ([False], steps.FAILED)


def test_a_browser_test_that_is_tried_until_it_passes_has_failed(browser_project: Browser) -> None:
    """A file can ask for that by itself, and then Playwright ends as if nothing had been wrong."""
    text = (
        "test.describe.configure({ retries: 1 });\n"
        "test('is lucky', ({}, info) => expect(info.retry).toBe(1));\n"
    )
    first, passed, last = browser_looks(browser_project(lucky=text, good=GOOD_BROWSER))
    assert first.tests["apps/web/e2e/lucky.spec.ts::is lucky"] == "failed"
    assert (first.status, first.failed_files, passed) == (steps.FAILED, [], [])
    assert last.status == steps.FAILED
    assert "apps/web/e2e/lucky.spec.ts::is lucky" in last.note


def test_four_browser_files_are_no_accident(browser_project: Browser) -> None:
    context = browser_project(a=BROWSER_SLOW, b=BROWSER_SLOW, c=BROWSER_SLOW, d=BROWSER_SLOW)
    first, passed, last = browser_looks(context)
    assert (len(first.failed_files), passed, last.status) == (4, [], steps.FAILED)


def test_a_test_that_fails_in_one_of_two_browsers_has_failed(browser_project: Browser) -> None:
    text = (
        "test('is there', ({}, info) => {\n"
        "  test.skip(info.project.name === 'three');\n"
        "  expect(info.project.name).toBe('one');\n});\n"
    )
    config = "projects: [{ name: 'one' }, { name: 'two' }, { name: 'three' }]"
    first, passed, last = browser_looks(browser_project(config, both=text))
    assert first.tests == {"apps/web/e2e/both.spec.ts::is there": "failed"}
    assert (passed, last.status) == ([False], steps.FAILED)


def test_the_report_of_an_earlier_run_of_the_browser_tests_never_counts(
    browser_project: Browser,
) -> None:
    context = browser_project(slow=BROWSER_SLOW)
    assert steps.step_test_browser(context).failed_files == ["apps/web/e2e/slow.spec.ts"]
    config = context.root / "apps" / "web" / "playwright.config.ts"
    config.write_text("throw new Error('nobody can read this');\n", encoding="utf-8")
    outcome = steps.step_test_browser(context)
    assert (outcome.status, outcome.tests, outcome.failed_files) == (steps.FAILED, {}, [])


def test_what_lies_below_the_fixtures_of_the_browser_tests_is_no_test(
    browser_project: Browser,
) -> None:
    context = browser_project("testIgnore: '**/fixtures/**'", good=GOOD_BROWSER)
    fixtures = context.root / "apps" / "web" / "e2e" / "fixtures"
    fixtures.mkdir()
    (fixtures / "theirs.spec.ts").write_text("nobody runs this\n", encoding="utf-8")
    assert steps.step_test_browser(context).status == steps.PASSED


def test_a_browser_file_that_did_not_run_fails_the_step(browser_project: Browser) -> None:
    context = browser_project("testIgnore: '**/lost.spec.ts'", good=GOOD_BROWSER, lost=GOOD_BROWSER)
    outcome = steps.step_test_browser(context)
    assert outcome.status == steps.FAILED
    assert outcome.note == "test files that did not run: apps/web/e2e/lost.spec.ts"
    (context.root / "apps" / "web" / "e2e" / "lost.spec.ts").unlink()
    assert steps.step_test_browser(context).status == steps.PASSED
