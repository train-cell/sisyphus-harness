"""Small records for the tests of the trace, the gates and the landing script."""

import json
import subprocess
from pathlib import Path

from harness_dev.repo import code_tree
from harness_dev.results import NO_NETWORK_FILE, RESULT_FILE

HEAD = (
    "| ID | Plan | Covers | Requirement | Code | Test | Result |\n|---|---|---|---|---|---|---|\n"
)
TEST = "scripts/tests/test_x.py::test_a"
STEPS = {"licenses": {"status": "passed"}, "demo": {"status": "not-applicable"}}


def commit(root: Path, message: str) -> str:
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", str(root), "commit", "-q", "--allow-empty", "-m", message], check=True
    )
    done = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def write_ledger(root: Path, *names: str) -> None:
    rows = "".join(f"| {name} | claim | tested-isolated | x | y | z |\n" for name in names)
    (root / "docs/EVIDENCE-LEDGER.md").write_text(f"# Ledger\n\n{rows}", encoding="utf-8")


def write_results(root: Path, tests: dict[str, str], **changes: object) -> None:
    (root / ".git/info/exclude").write_text(".cache\n", encoding="utf-8")
    write_report(root, RESULT_FILE, {"mode": "full", "steps": STEPS, "tests": tests} | changes)


def write_no_network(root: Path, **changes: object) -> None:
    builds, tests = ("build-rust", "build-web"), ("test-rust", "test-typescript", "test-python")
    names = ("network-closed", *builds, *tests)
    steps = {name: {"status": "passed"} for name in names}
    report = {"mode": "no-network", "steps": steps, "tests": {TEST: "passed"}}
    write_report(root, NO_NETWORK_FILE, report | changes)


def write_report(root: Path, name: str, changes: dict[str, object]) -> None:
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    head = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    )
    report = {
        "ok": True,
        "commit": head.stdout.strip(),
        "dirty": False,
        "tests": {},
        "code_tree": code_tree(root),
    }
    target.write_text(json.dumps(report | changes), encoding="utf-8")
