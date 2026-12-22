"""Landing, recording and setting up, in scratch repositories with a fake check and fake tools.

The rule behind most tests: main never moves when something failed."""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from harness_dev import record
from harness_dev.plan import load_plan
from tests.conftest import REPO
from tests.traces import HEAD, commit, write_ledger, write_results

FAKE_CHECK = """
import json, os, sys
from pathlib import Path
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "scripts"))
from harness_dev.repo import code_tree
mode = os.environ.get("FAKE_CHECK", "ok")
if mode == "litter":
    (root / "docs/left-over.md").write_text("x")
if mode == "no-report":
    sys.exit(0)
report = {
    "mode": "full", "ok": mode != "fail", "dirty": False, "code_tree": code_tree(root),
    "steps": {"fake": {"status": "failed" if mode == "fail" else "passed"},
              "demo": {"status": "not-applicable"}},
    "tests": {"a.py::x": "passed", "a.py::y": "passed"},
}
target = root / ".cache/check/last-full.json"
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(json.dumps(report))
sys.exit(mode == "fail")
"""


def git(root: Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def write_trace(root: Path, **header: str) -> None:
    lines = {"Status": "building", "Reviews": "two readers", "Verified": "ran it"} | header
    rows = "".join(
        f"| M0.1-R{number} | §19.3 | {anchor} | text | `scripts/land.sh` | `check:fake` | pass |\n"
        for number, anchor in enumerate(load_plan(root / "docs/PLAN.md").anchors_of_chunk("M0.1"))
    )
    head = "".join(f"{key}: {value}\n" for key, value in lines.items() if value)
    folder = root / "docs/trace"
    folder.mkdir(exist_ok=True)
    (folder / "M0.1.md").write_text(f"# M0.1\n\n{head}\n{HEAD}{rows}", encoding="utf-8")


@pytest.fixture
def project(sandbox_repo: Path) -> Path:
    """A main checkout, and a finished branch build/M0.1 that waits for its landing."""
    root = sandbox_repo
    (root / ".gitignore").write_text(".cache/\n.worktrees/\n__pycache__/\n", encoding="utf-8")
    (root / "scripts/fake_check.py").write_text(FAKE_CHECK, encoding="utf-8")
    (root / "scripts/setup.sh").write_text("exit ${FAKE_SETUP:-0}\n", encoding="utf-8")
    (root / "scripts/check.sh").write_text(
        'exec python3.12 "$(dirname "$0")/fake_check.py"\n', encoding="utf-8"
    )
    handoff = f"# Handoff\n\n{record.START}\n{record.END}\n\nLast words.\n"
    (root / "docs/HANDOFF.md").write_text(handoff, encoding="utf-8")
    write_ledger(root)
    commit(root, "base")
    git(root, "checkout", "-q", "-b", "build/M0.1")
    write_trace(root)
    (root / "work.txt").write_text("work\n", encoding="utf-8")
    commit(root, "M0.1: work")
    git(root, "checkout", "-q", "main")
    return root


def land(root: Path, *args: str, **env: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(root / "scripts/land.sh"), *(args or ("M0.1", "a | claim"))],
        capture_output=True,
        text=True,
        env=os.environ | env,
    )


def change_branch(root: Path, name: str, text: str | None) -> None:
    git(root, "checkout", "-q", "build/M0.1")
    if text is None:
        (root / name).unlink()
    else:
        (root / name).write_text(text, encoding="utf-8")
    commit(root, "M0.1: change")
    git(root, "checkout", "-q", "main")


def test_a_reviewed_chunk_lands_with_real_numbers(project: Path) -> None:
    done = land(project)
    assert done.returncode == 0, done.stdout + done.stderr
    assert (project / "work.txt").is_file()
    assert git(project, "status", "--porcelain") == ""
    trace = (project / "docs/trace/M0.1.md").read_text(encoding="utf-8")
    assert "Status: done" in trace
    ledger = (project / "docs/EVIDENCE-LEDGER.md").read_text(encoding="utf-8")
    assert r"| M0.1 | a \| claim | tested-isolated |" in ledger
    assert "1 step passed, 1 not applicable, 2 tests passed" in ledger
    assert "Last words." in (project / "docs/HANDOFF.md").read_text(encoding="utf-8")
    assert not (project / ".cache/land.lock").exists()


@pytest.mark.parametrize(
    ("env", "message"),
    [
        ({"FAKE_CHECK": "fail"}, "full check failed"),
        ({"FAKE_CHECK": "no-report"}, "no result of a full check"),
        ({"FAKE_CHECK": "litter"}, "left-over.md"),
        ({"FAKE_SETUP": "3"}, "setup failed"),
    ],
)
def test_main_stays_when_a_step_fails(project: Path, env: dict[str, str], message: str) -> None:
    before = git(project, "rev-parse", "main")
    done = land(project, **env)
    assert done.returncode != 0
    assert message in done.stdout + done.stderr
    assert git(project, "rev-parse", "main") == before
    # Nothing of the failed try may stay behind: the next one works and does not land rests.
    again = land(project)
    assert again.returncode == 0, again.stdout + again.stderr
    assert not (project / "docs/left-over.md").exists()


@pytest.mark.parametrize("key", ["Reviews", "Verified"])
def test_a_chunk_without_reviews_is_refused_before_the_long_check(project: Path, key: str) -> None:
    git(project, "checkout", "-q", "build/M0.1")
    write_trace(project, **{key: ""})
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main")
    done = land(project)
    assert done.returncode != 0 and f"{key}:" in done.stderr
    assert not (project / ".worktrees/_merge").exists()


def test_an_unfinished_trace_stops_the_landing_and_the_repair_lands(project: Path) -> None:
    before = git(project, "rev-parse", "main")
    trace = git(project, "show", "build/M0.1:docs/trace/M0.1.md") + "\n"
    change_branch(project, "docs/trace/M0.1.md", trace.replace("`check:fake`", "`check:lost`"))
    done = land(project)
    assert done.returncode != 0 and "check:lost" in done.stdout + done.stderr
    assert git(project, "rev-parse", "main") == before
    change_branch(project, "docs/trace/M0.1.md", trace)
    again = land(project)
    assert again.returncode == 0, again.stdout + again.stderr


def test_a_conflict_is_reported_and_leaves_nothing_behind(project: Path) -> None:
    (project / "work.txt").write_text("other\n", encoding="utf-8")
    commit(project, "other work")
    before = git(project, "rev-parse", "main")
    done = land(project)
    assert done.returncode != 0 and "conflicts with main" in done.stderr
    assert git(project, "rev-parse", "main") == before
    assert git(project / ".worktrees/_merge", "status", "--porcelain") == ""


def test_the_wrong_starting_point_is_refused(project: Path) -> None:
    before = git(project, "rev-parse", "main")
    assert land(project, "M0.2").returncode != 0
    assert land(project, "../M0.1").returncode != 0
    (project / "new.txt").write_text("x", encoding="utf-8")
    assert "uncommitted" in land(project).stderr
    (project / "new.txt").unlink()
    git(project, "checkout", "-q", "-b", "elsewhere")
    assert "is not on main" in land(project).stderr
    git(project, "checkout", "-q", "main")
    assert git(project, "rev-parse", "main") == before


def test_only_one_landing_runs_at_a_time(project: Path) -> None:
    lock = project / ".cache/land.lock"
    lock.mkdir(parents=True)
    done = land(project)
    assert done.returncode != 0 and "land.lock" in done.stderr
    assert lock.is_dir(), "the lock of the other landing must stay"


def test_a_plain_folder_in_place_of_the_stage_is_never_cleaned(project: Path) -> None:
    """git would act on the main checkout from inside such a folder, and delete its files."""
    folder = project / ".worktrees/_merge"
    folder.mkdir(parents=True)
    (folder / "keep.txt").write_text("x", encoding="utf-8")
    ignored = project / ".cache/keep.txt"
    ignored.parent.mkdir(exist_ok=True)
    ignored.write_text("x", encoding="utf-8")
    before = git(project, "rev-parse", "HEAD")
    done = land(project)
    assert done.returncode != 0 and "not a work folder of its own" in done.stderr
    assert (folder / "keep.txt").is_file() and ignored.is_file()
    assert git(project, "rev-parse", "HEAD") == before
    assert git(project, "symbolic-ref", "--short", "HEAD") == "main"


@pytest.fixture
def checked(project: Path) -> Path:
    git(project, "merge", "-q", "--no-ff", "build/M0.1", "-m", "M0.1: merge")
    write_results(project, {"a.py::x": "passed"}, ok=True, steps={"fake": {"status": "passed"}})
    return project


def run_record(root: Path, name: str = "M0.1") -> int:
    return record.main([name, "--merge", git(root, "rev-parse", "HEAD"), "--root", str(root)])


@pytest.mark.parametrize(
    "change",
    [
        {"ok": False},
        {"dirty": True},
        {"mode": "default"},
        {"code_tree": "0" * 64},
        {"steps": {"fake": {"status": "failed"}}},
        None,
    ],
)
def test_nothing_is_recorded_without_a_complete_check(
    checked: Path, change: dict[str, object] | None, capsys: pytest.CaptureFixture[str]
) -> None:
    report = checked / ".cache/check/last-full.json"
    if change is None:
        report.unlink()
    else:
        old = json.loads(report.read_text(encoding="utf-8"))
        report.write_text(json.dumps(old | change), encoding="utf-8")
    assert run_record(checked) == 1
    assert "record:" in capsys.readouterr().err
    assert git(checked, "status", "--porcelain") == ""


def test_a_handoff_without_its_table_marks_is_not_cut(checked: Path) -> None:
    handoff = checked / "docs/HANDOFF.md"
    handoff.write_text(f"# Handoff\n\n{record.START}\n\nLast words.\n", encoding="utf-8")
    commit(checked, "lose a mark")
    assert run_record(checked) == 1
    assert git(checked, "status", "--porcelain") == ""


def test_an_open_gate_is_not_recorded(checked: Path, capsys: pytest.CaptureFixture[str]) -> None:
    text = f"# gate-M0\n\nStatus: building\n\n{HEAD}"
    (checked / "docs/trace/gate-M0.md").write_text(text, encoding="utf-8")
    commit(checked, "gate")
    assert run_record(checked, "gate-M0") == 1
    assert "M0.2 is missing, not done" in capsys.readouterr().err
    assert git(checked, "status", "--porcelain") == ""


def fake_tools(folder: Path) -> dict[str, str]:
    folder.mkdir()
    for name in ("cargo", "node", "pnpm", "uv"):
        (folder / name).write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (folder / name).chmod(0o755)
    return os.environ | {"PATH": f"{folder}:/usr/bin:/bin"}


def hooks_of(root: Path) -> str:
    done = subprocess.run(
        ["git", "-C", str(root), "config", "--local", "core.hooksPath"],
        capture_output=True,
        text=True,
    )
    return done.stdout.strip()


def test_setup_switches_the_hook_on_for_this_repository_only(
    sandbox_repo: Path, tmp_path: Path
) -> None:
    env = fake_tools(tmp_path / "tools")
    setup = ["bash", str(sandbox_repo / "scripts/setup.sh")]
    assert hooks_of(sandbox_repo) == ""
    subprocess.run(setup, env=env, check=True, capture_output=True)
    assert hooks_of(sandbox_repo) == ".githooks"
    git(sandbox_repo, "config", "core.hooksPath", "my-hooks")
    done = subprocess.run(setup, env=env, check=True, capture_output=True, text=True)
    assert hooks_of(sandbox_repo) == "my-hooks" and "my-hooks" in done.stderr


def test_setup_of_an_unpacked_archive_leaves_the_repository_around_it_alone(
    sandbox_repo: Path, tmp_path: Path
) -> None:
    inner = sandbox_repo / "vendor-copy"
    shutil.copytree(REPO / "scripts", inner / "scripts")
    subprocess.run(
        ["bash", str(inner / "scripts/setup.sh")],
        env=fake_tools(tmp_path / "tools"),
        check=True,
        capture_output=True,
    )
    assert hooks_of(sandbox_repo) == ""


def test_a_failed_setup_leaves_the_new_work_folder_clean(project: Path) -> None:
    done = subprocess.run(
        ["bash", str(project / "scripts/worktree.sh"), "M0.2"],
        capture_output=True,
        text=True,
        env=os.environ | {"FAKE_SETUP": "3"},
    )
    assert done.returncode != 0
    assert git(project / ".worktrees/M0.2", "status", "--porcelain") == ""
