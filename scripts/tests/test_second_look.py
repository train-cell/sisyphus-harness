"""The second look at a test file that failed beside everything else (docs/DECISIONS.md, D53).

Real test programs run here: pytest, vitest and one that cargo builds."""

import json
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_dev import steps
from harness_dev.second_look import look_again
from tests.conftest import REPO, run_check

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
CRASHES = "import os\n\n\ndef test_ends():\n    os._exit(1)\n"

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
    "files",
    [
        {f"slow_{number}": SLOW_ONCE for number in range(4)},
        {"slow": SLOW_ONCE, "crash": CRASHES},
        {"slow": SLOW_ONCE, "broken": "import not_there\n" + GOOD},
    ],
    ids=["four files", "one that crashed", "one that cannot be imported"],
)
def test_nobody_looks_again_when_it_is_no_accident(looked: Look, files: dict[str, str]) -> None:
    done, report = looked(good=GOOD, **files)
    assert done.returncode == 1, done.stdout + done.stderr
    assert report["second_look"] == []
    assert "seen twice" not in done.stdout


def finished(
    outcome: steps.Outcome, *others: steps.Outcome
) -> dict[str, tuple[steps.Outcome, float]]:
    return {"test-rust": (outcome, 1.0)} | {
        f"other-{at}": (one, 1.0) for at, one in enumerate(others)
    }


def test_a_rust_test_gets_its_second_look_too(rust_project: steps.Context) -> None:
    runs = rust_project.root / "crates" / "prog" / "tests" / "runs.rs"
    runs.write_text(
        """#[test]
fn quick() {
    let seen = std::path::Path::new("seen");
    let is_first = !seen.exists();
    std::fs::write(seen, "").unwrap();
    assert!(!is_first);
}
""",
        encoding="utf-8",
    )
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


def test_a_typescript_test_gets_its_second_look_too(tmp_path: Path) -> None:
    root = tmp_path / "typescript"
    folder = root / "packages" / "x"
    folder.mkdir(parents=True)
    (root / "node_modules").symlink_to(REPO / "node_modules")
    (root / "vitest.config.ts").write_text("export default {};\n", encoding="utf-8")
    head = """import { existsSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
const seen = new URL("./NAME.seen", import.meta.url);
const isFirst = !existsSync(seen);
writeFileSync(seen, "");
"""
    slow = "it('is quick', () => expect(isFirst).toBe(false));\nit('is steady', () => {});\n"
    start = "if (isFirst) throw new Error('no kernel in time');\nit('is there', () => {});\n"
    for name, text in {"slow": slow, "start": start}.items():
        path = folder / f"{name}.test.ts"
        path.write_text(head.replace("NAME", name) + text, encoding="utf-8")
    subprocess.run(["git", "-C", str(root), "init", "-q"], check=True)
    (root / ".git" / "info" / "exclude").write_text("node_modules\n", encoding="utf-8")
    log_dir = tmp_path / "log"
    log_dir.mkdir()
    context = steps.Context(root, "full", {"typescript"}, [], log_dir)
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
