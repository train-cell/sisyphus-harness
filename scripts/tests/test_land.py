"""Landing, recording and setting up, in scratch repositories with a fake check and fake tools.

The rule behind most tests: main never moves when something failed."""

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import gate
import pytest
from harness_dev import record, ring0
from harness_dev.plan import load_plan
from tests.conftest import REPO
from tests.traces import HEAD, commit, write_ledger, write_results

FAKE_CHECK = """
import json, os, sys, time
from pathlib import Path
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "scripts"))
from harness_dev.repo import code_tree, git
mode = os.environ.get("FAKE_CHECK", "ok")
alone = "--only" in sys.argv
if alone and mode == "network-fail":
    sys.exit(1)
if alone and os.environ.get("HARNESS_NO_NETWORK") != "1":
    sys.exit("this run needs the wall")
if mode == "litter":
    (root / "docs/left-over.md").write_text("x")
if mode == "counts":
    with (root.parents[1] / ".cache/counted").open("a") as counted:
        counted.write("x")
if mode == "no-report":
    sys.exit(0)
if mode == "main-moves":
    git(root.parents[1], "commit", "-q", "--allow-empty", "-m", "somebody else")
if mode == "main-is-left":
    git(root.parents[1], "switch", "-q", "-c", "elsewhere")
if mode == "hangs":
    (root.parents[1] / ".cache/started").touch()
    time.sleep(120)
names = ["network-closed", *sys.argv[-1].split(",")] if alone else ["fake"]
report = {
    "mode": "no-network" if alone else "full", "ok": mode != "fail", "dirty": False,
    "code_tree": code_tree(root), "commit": git(root, "rev-parse", "HEAD").strip(),
    "steps": {name: {"status": "failed" if mode == "fail" else "passed"} for name in names}
    | {"demo": {"status": "not-applicable"}},
    "tests": {"a.py::x": "passed", "a.py::y": "passed"},
}
if mode == "twice":
    look = {"step": "fake", "file": "a.py", "tests": ["a.py::x"], "passed": True}
    report["second_look"] = [look]
target = root / f".cache/check/last-{report['mode']}.json"
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(json.dumps(report))
sys.exit(mode == "fail")
"""


def git(root: Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def write_trace(root: Path, **header: str) -> None:
    anchors = load_plan(root / "docs/PLAN.md").anchors_of_chunk("M0.1")
    write_rows(root, "M0.1", list(anchors), **header)


def write_rows(root: Path, name: str, anchors: list[str], **header: str) -> None:
    lines = {"Status": "building", "Reviews": "two readers", "Verified": "ran it"} | header
    proof = "text | `scripts/land.sh` | `check:fake` | pass"
    rows = "".join(
        f"| {name}-R{number} | §19.3 | {anchor} | {proof} |\n"
        for number, anchor in enumerate(anchors)
    )
    head = "".join(f"{key}: {value}\n" for key, value in lines.items() if value)
    folder = root / "docs/trace"
    folder.mkdir(exist_ok=True)
    (folder / f"{name}.md").write_text(f"# {name}\n\n{head}\n{HEAD}{rows}", encoding="utf-8")


@pytest.fixture
def project(sandbox_repo: Path) -> Path:
    """A main checkout, and a finished branch build/M0.1 that waits for its landing."""
    root = sandbox_repo
    (root / ".gitignore").write_text(".cache/\n.worktrees/\n__pycache__/\n", encoding="utf-8")
    (root / "scripts/fake_check.py").write_text(FAKE_CHECK, encoding="utf-8")
    (root / "scripts/setup.sh").write_text("exit ${FAKE_SETUP:-0}\n", encoding="utf-8")
    (root / "scripts/check.sh").write_text(
        '#!/usr/bin/env bash\nexec python3.12 "$(dirname "$0")/fake_check.py" "$@"\n',
        encoding="utf-8",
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


def test_the_evidence_names_a_test_that_needed_a_second_look(project: Path) -> None:
    done = land(project, FAKE_CHECK="twice")
    assert done.returncode == 0, done.stdout + done.stderr
    ledger = (project / "docs/EVIDENCE-LEDGER.md").read_text(encoding="utf-8")
    assert "2 tests passed; passed at a second look: a.py::x |" in ledger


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
    assert not (project / ".cache/land-setup.log").exists()


def second_branch(root: Path, base: str = "build/M0.1", **header: str) -> None:
    """The finished branch build/M0.2, which goes on from another one."""
    git(root, "checkout", "-q", "-b", "build/M0.2", base)
    anchors = load_plan(root / "docs/PLAN.md").anchors_of_chunk("M0.2")
    write_rows(root, "M0.2", list(anchors), **header)
    (root / "more.txt").write_text("more\n", encoding="utf-8")
    commit(root, "M0.2: work")
    git(root, "checkout", "-q", "main")


@pytest.mark.parametrize("base", ["build/M0.1", "main"])
def test_a_batch_lands_with_a_merge_of_its_own_for_each_and_one_check(
    project: Path, base: str
) -> None:
    second_branch(project, base)
    done = land(project, "M0.1", "first", "M0.2", "second", FAKE_CHECK="counts")
    assert done.returncode == 0, done.stdout + done.stderr
    assert (project / ".cache/counted").read_text(encoding="utf-8") == "x"
    said = git(project, "log", "--first-parent", "--format=%h %s", "--abbrev=12", "main").split(
        "\n"
    )
    assert [line[13:] for line in said[:3]] == [
        "M0.1 M0.2 §19.3: record evidence, trace and handoff",
        "M0.2: merge reviewed work (second)",
        "M0.1: merge reviewed work (first)",
    ]
    ledger = (project / "docs/EVIDENCE-LEDGER.md").read_text(encoding="utf-8")
    for name, claim, line in (("M0.1", "first", said[2]), ("M0.2", "second", said[1])):
        trace = (project / f"docs/trace/{name}.md").read_text(encoding="utf-8")
        assert "Status: done" in trace and f"Merge: {line[:12]}" in trace
        row = next(row for row in ledger.splitlines() if row.startswith(f"| {name} |"))
        assert f"| {claim} |" in row and row.endswith(f"{line[:12]} |")
    assert (project / "more.txt").is_file() and (project / "work.txt").is_file()
    assert git(project, "status", "--porcelain") == ""


def test_a_batch_lands_whole_or_not_at_all(project: Path) -> None:
    second_branch(project, Reviews="")
    before = git(project, "rev-parse", "main")
    refused = land(project, "M0.1", "a", "M0.2", "b")
    assert refused.returncode != 0 and "docs/trace/M0.2.md has no line 'Reviews" in refused.stderr
    # The one that holds the other must come after it, and nobody lands twice.
    assert "brings nothing" in land(project, "M0.2", "b", "M0.1", "a").stderr
    assert "twice" in land(project, "M0.1", "a", "M0.1", "a").stderr
    assert "must be the last one" in land(project, "gate-M0", "g", "M0.1", "a").stderr
    # Somebody forgot a claim, and one of the two would not land and nobody would hear of it.
    forgotten = land(project, "M0.1", "M0.2")
    assert forgotten.returncode != 0 and "M0.2 stands in the place of a claim" in forgotten.stderr
    assert git(project, "rev-parse", "main") == before
    assert git(project, "status", "--porcelain") == ""
    assert land(project).returncode == 0
    again = land(project)
    assert again.returncode != 0 and "brings nothing" in again.stderr


def test_a_later_branch_of_the_batch_may_have_the_last_words_about_an_earlier_one(
    project: Path,
) -> None:
    git(project, "checkout", "-q", "build/M0.1")
    write_trace(project, Reviews="")
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main")
    second_branch(project)
    git(project, "checkout", "-q", "build/M0.2")
    write_trace(project, Reviews="two readers of the joined work")
    commit(project, "M0.1: who has read it")
    git(project, "checkout", "-q", "main")
    assert land(project).returncode != 0
    done = land(project, "M0.1", "a", "M0.2", "b")
    assert done.returncode == 0, done.stdout + done.stderr
    trace = (project / "docs/trace/M0.1.md").read_text(encoding="utf-8")
    assert "Reviews: two readers of the joined work" in trace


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


def test_main_that_moves_during_the_check_stops_the_landing(project: Path) -> None:
    done = land(project, FAKE_CHECK="main-moves")
    assert done.returncode != 0 and "main changed in the meantime" in done.stderr
    assert git(project, "log", "-1", "--format=%s", "main") == "somebody else"
    assert git(project, "status", "--porcelain") == ""
    assert not (project / "work.txt").exists()


def test_another_branch_in_the_checkout_does_not_move_in_the_place_of_main(project: Path) -> None:
    """The check takes an hour, and somebody may go on with other work in the checkout meanwhile."""
    before = git(project, "rev-parse", "main")
    done = land(project, FAKE_CHECK="main-is-left")
    assert done.returncode != 0 and "is not on main any more" in done.stderr, done.stdout
    assert "is on main as" not in done.stdout
    assert git(project, "rev-parse", "main") == git(project, "rev-parse", "elsewhere") == before
    assert git(project, "status", "--porcelain") == ""


@pytest.mark.parametrize("name", ["SIGTERM", "SIGKILL"])
def test_a_landing_that_is_stopped_leaves_main_as_it_was(project: Path, name: str) -> None:
    before = git(project, "rev-parse", "main")
    started = project / ".cache/started"
    landing = subprocess.Popen(
        ["bash", str(project / "scripts/land.sh"), "M0.1"],
        env=os.environ | {"FAKE_CHECK": "hangs"},
        start_new_session=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        limit = time.monotonic() + 60
        while not started.exists() and time.monotonic() < limit:
            time.sleep(0.05)
        assert started.exists(), "the check never began"
    finally:
        # The landing and its check are a group of their own, so nothing stays behind.
        os.killpg(landing.pid, getattr(signal, name))
        landing.wait(timeout=60)
    assert landing.returncode != 0
    assert git(project, "rev-parse", "main") == before
    assert git(project, "status", "--porcelain") == ""
    lock = project / ".cache/land.lock"
    if name == "SIGKILL":
        # Nobody could tidy up, so the next landing asks a person first.
        assert "land.lock" in land(project).stderr
        lock.rmdir()
    assert not lock.exists()
    again = land(project)
    assert again.returncode == 0, again.stdout + again.stderr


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
def last_gate(project: Path) -> Path:
    """Every chunk of M0 is on main, and the finished branch build/gate-M0 waits for its landing."""
    plan = load_plan(project / "docs/PLAN.md")
    chunks = [name for name in plan.cards if name.startswith("M0.")]
    merge = commit(project, " ".join(chunks))
    for name in chunks:
        write_rows(project, name, list(plan.anchors_of_chunk(name)), Status="done", Merge=merge)
    write_ledger(project, *chunks)
    commit(project, "records")
    git(project, "checkout", "-q", "-b", "build/gate-M0")
    write_rows(project, "gate-M0", list(plan.anchors_of_gate("M0", set())))
    commit(project, "gate-M0: proof")
    git(project, "checkout", "-q", "main")
    return project


@pytest.mark.skipif(sys.platform != "darwin", reason="only macOS has the wall without a network")
def test_a_gate_lands_with_its_tests_run_without_a_network(last_gate: Path) -> None:
    before = git(last_gate, "rev-parse", "main")
    refused = land(last_gate, "gate-M0", FAKE_CHECK="network-fail")
    assert refused.returncode != 0 and "without a network failed" in refused.stderr
    assert git(last_gate, "rev-parse", "main") == before
    done = land(last_gate, "gate-M0", FAKE_CHECK="twice")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "Status: done" in (last_gate / "docs/trace/gate-M0.md").read_text(encoding="utf-8")
    # The gate still passes on main, where the evidence was committed after the check.
    lines, still_open = gate.gate_report(last_gate, "M0")
    assert still_open == []
    # The gate says in which of the two runs it was, and so does the evidence.
    assert lines.count("passed at a second look: a.py::x") == 1
    assert lines.count("passed at a second look without a network: a.py::x") == 1
    ledger = (last_gate / "docs/EVIDENCE-LEDGER.md").read_text(encoding="utf-8")
    row = next(row for row in ledger.splitlines() if row.startswith("| gate-M0 |"))
    assert "; passed at a second look: a.py::x;" in row
    assert "; passed at a second look without a network: a.py::x |" in row


@pytest.mark.skipif(sys.platform != "darwin", reason="only macOS has the wall without a network")
def test_a_gate_lands_as_the_last_one_of_its_batch(last_gate: Path) -> None:
    second = load_plan(last_gate / "docs/PLAN.md").anchors_of_chunk("M1.1")
    git(last_gate, "checkout", "-q", "-b", "build/M1.1", "main")
    write_rows(last_gate, "M1.1", list(second))
    (last_gate / "more.txt").write_text("more\n", encoding="utf-8")
    commit(last_gate, "M1.1: work")
    git(last_gate, "checkout", "-q", "main")
    done = land(last_gate, "M1.1", "a chunk", "gate-M0", "the gate")
    assert done.returncode == 0, done.stdout + done.stderr
    for name in ("M1.1", "gate-M0"):
        text = (last_gate / f"docs/trace/{name}.md").read_text(encoding="utf-8")
        assert "Status: done" in text
    said = git(last_gate, "log", "--first-parent", "--format=%s", "-4", "main").split("\n")
    assert said == [
        "gate-M0 §19.3: record evidence, trace and handoff",
        "M1.1 §19.3: record evidence, trace and handoff",
        "gate-M0: merge reviewed work (the gate)",
        "M1.1: merge reviewed work (a chunk)",
    ]
    assert git(last_gate, "status", "--porcelain") == ""
    assert gate.gate_report(last_gate, "M0")[1] == []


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


# stands in: the package managers, because a setup would get packages from the network
def fake_tools(folder: Path) -> dict[str, str]:
    folder.mkdir()
    for name in ("cargo", "node", "pnpm", "uv"):
        (folder / name).write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (folder / name).chmod(0o755)
    # The real one makes the environment, and the setup puts a link into it.
    (folder / "uv").write_text("#!/bin/sh\nmkdir -p .venv/bin\n", encoding="utf-8")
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
    # The kernel starts its programs with this link (decision D50).
    assert (sandbox_repo / ".venv/bin/node").readlink() == tmp_path / "tools/node"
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


def seal_main(root: Path) -> str:
    """A sealed copy. The real repository is never sealed here."""
    assert root != REPO
    text = ring0.render(ring0.digests(root))
    (root / ring0.SEAL).write_text(text, encoding="utf-8")
    commit(root, "the owner has sealed Ring 0")
    return text


def test_after_the_seal_a_chunk_beside_ring0_still_lands(project: Path) -> None:
    seal_main(project)
    done = land(project)
    assert done.returncode == 0, done.stdout + done.stderr
    assert ring0.differences(project) == []


LICENSES = "policy/licenses.toml"


def bring(root: Path, how: str) -> None:
    """One change of Ring 0, in a branch that knows the seal."""
    judge = root / "scripts/harness_dev/ring0.py"
    if how in {"a change", "a seal that fits", "no seal", "a judge that says yes"}:
        with (root / LICENSES).open("a", encoding="utf-8") as handle:
            handle.write("# change\n")
    if how == "a seal that fits":
        text = ring0.render(ring0.digests(root))
        (root / ring0.SEAL).write_text(text, encoding="utf-8")
    elif how == "no seal":
        (root / ring0.SEAL).unlink()
    elif how == "a judge that says yes":
        judge.write_text("print('fine')\n", encoding="utf-8")
    elif how == "a new file":
        (root / "policy/more.toml").write_text("x = 1\n", encoding="utf-8")
    elif how == "a hidden new file":
        # Git has it all the same, because somebody added it by force.
        (root / ".gitignore").write_text("policy/more.toml\n", encoding="utf-8")
        (root / "policy/more.toml").write_text("x = 1\n", encoding="utf-8")
        git(root, "add", "-f", "policy/more.toml")
    elif how == "a list without it":
        (root / ring0.RULES).write_text("version = 1\npaths = []\n", encoding="utf-8")
    elif how == "another name":
        git(root, "mv", LICENSES, "licenses.toml")
    elif how == "a link":
        shutil.move(root / LICENSES, root / "licenses.toml")
        (root / LICENSES).symlink_to("../licenses.toml")
    elif how == "no right to start it":
        (root / "scripts/seal_ring0.sh").chmod(0o644)
    elif how == "a repository inside":
        # Nothing of it is on the disk, until somebody asks git for it.
        (root / "policy/more").mkdir()
        head = git(root, "rev-parse", "HEAD")
        git(root, "update-index", "--add", "--cacheinfo", f"160000,{head},policy/more")


@pytest.mark.parametrize(
    ("how", "named"),
    [
        ("a change", LICENSES),
        ("a new file", "policy/more.toml"),
        ("a hidden new file", "policy/more.toml"),
        ("a list without it", ring0.RULES),
        ("another name", LICENSES),
        ("a link", LICENSES),
        ("a seal that fits", ring0.SEAL),
        ("no seal", ring0.SEAL),
        ("a judge that says yes", "scripts/harness_dev/ring0.py"),
        ("no right to start it", "scripts/seal_ring0.sh"),
        ("a repository inside", "policy/more"),
    ],
)
def test_after_the_seal_no_landing_changes_ring0(project: Path, how: str, named: str) -> None:
    seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "main")
    bring(project, how)
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main")
    before = git(project, "rev-parse", "main")
    done = land(project)
    said = done.stdout + done.stderr
    assert done.returncode != 0 and "Ring 0 is sealed" in said and named in said.splitlines(), said
    assert git(project, "rev-parse", "main") == before
    # Nothing of the branch has run yet, not even its setup.
    assert not (project / ".cache/land-setup.log").exists()


def test_after_the_seal_nothing_lands_on_a_ring0_that_does_not_fit(project: Path) -> None:
    """Somebody has changed main itself. Only a new seal of the owner says that this is right."""
    seal_main(project)
    with (project / LICENSES).open("a", encoding="utf-8") as handle:
        handle.write("# change\n")
    commit(project, "without a new seal")
    done = land(project)
    said = done.stdout + done.stderr
    assert done.returncode != 0 and f"changed: {LICENSES}" in said, said
    assert not (project / ".cache/land-setup.log").exists()


def test_a_tag_with_the_name_of_main_does_not_hide_the_seal(project: Path) -> None:
    """Git would take the tag for main, and that commit had no seal yet."""
    git(project, "tag", "main")
    seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "refs/heads/main")
    bring(project, "no seal")
    commit(project, "M0.1: change")
    git(project, "checkout", "-q", "main", "--")
    before = git(project, "rev-parse", "refs/heads/main")
    assert land(project).returncode != 0
    assert git(project, "rev-parse", "refs/heads/main") == before


@pytest.mark.parametrize("sealed", [True, False])
def test_a_refused_branch_has_started_no_hook(project: Path, sealed: bool) -> None:
    """`scripts/setup.sh` lets git take its hooks from `.githooks` of the folder in which it works,
    and a merge puts the ones of the branch there."""
    git(project, "config", "core.hooksPath", ".githooks")
    if sealed:
        seal_main(project)
    git(project, "checkout", "-q", "build/M0.1")
    git(project, "merge", "-q", "--no-edit", "main")
    write_trace(project, Reviews="")
    (project / ".githooks").mkdir()
    # Git starts `touch 0` after a merge, and `touch 0 0` after a look that has written its index.
    for name in ("post-merge", "post-index-change"):
        (project / ".githooks" / name).symlink_to("/usr/bin/touch")
    quiet = ("-c", "core.hooksPath=/dev/null")
    git(project, *quiet, "add", "-A")
    git(project, *quiet, "commit", "-q", "-m", "M0.1: change")
    git(project, *quiet, "checkout", "-q", "main")
    own = project / ".worktrees/M0.1"
    git(project, *quiet, "worktree", "add", "-q", str(own), "build/M0.1")
    # Git has to read this one again, so it writes its index.
    os.utime(own / "work.txt", (2_000_000_000, 2_000_000_000))
    assert land(project).returncode != 0
    assert not (own / "0").exists(), "in the folder of the branch"
    assert not (project / ".worktrees/_merge/0").exists(), "in the folder of the merge"
    # The next landing begins by tidying up what this one has left there.
    assert land(project).returncode != 0
    assert not (project / ".worktrees/_merge/0").exists(), "at the second try"
