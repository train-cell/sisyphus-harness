"""Helpers for the script tests. Planted secrets are put together at run time, so that the scanner
does not find them in this repository."""

import os
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_dev import check, steps

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def sandbox_repo(tmp_path: Path) -> Path:
    """A small git repository with our policies and scripts, and one harmless source file."""
    root = tmp_path / "repo"
    for name in ("scripts", "policy", "reuse"):
        shutil.copytree(REPO / name, root / name, ignore=shutil.ignore_patterns("__pycache__"))
    manifest = root / "reuse" / "MANIFEST.toml"
    head = manifest.read_text(encoding="utf-8").split("[[file]]")[0]
    manifest.write_text(head.rstrip("# \n") + "\n", encoding="utf-8")
    shutil.copytree(
        REPO / "python" / "harness_eval" / "stub_audit",
        root / "python" / "harness_eval" / "stub_audit",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    (root / "python" / "harness_eval" / "__init__.py").write_text("", encoding="utf-8")
    (root / "docs").mkdir()
    shutil.copy(REPO / "docs" / "PLAN.md", root / "docs" / "PLAN.md")
    for command in (
        ["init", "-q", "-b", "main"],
        ["config", "user.name", "harness-build"],
        ["config", "user.email", "build@localhost"],
        ["config", "commit.gpgsign", "false"],
        ["add", "-A"],
        ["commit", "-q", "-m", "start"],
    ):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    return root


type SmallCheck = Callable[..., None]


@pytest.fixture
def small_check(monkeypatch: pytest.MonkeyPatch) -> SmallCheck:
    """The real check with these few steps. `trace`: what the trace says that a full one ends with;
    without a word the real trace runs."""

    def use(*small: steps.Step, trace: str | None = None) -> None:
        # stands in: the steps of a whole check, which need an hour. The tests are about what the
        # check makes of the results of its steps; the real ones are run on planted problems.
        monkeypatch.setattr(check, "STEPS", small)
        if trace is not None:
            # stands in: the trace of a copy without chunks. test_plan_trace.py has the real one.
            monkeypatch.setattr(check, "command", lambda *_a, **_k: steps.Outcome(trace))

    return use


def run_check(root: Path, *args: str) -> "subprocess.CompletedProcess[str]":
    """Run the real script of the copy with this environment's tools."""
    environment = {**os.environ, "UV_PROJECT_ENVIRONMENT": str(REPO / ".venv")}
    # These tests may stand behind the wall themselves. The check of the copy is an ordinary one.
    environment.pop("HARNESS_NO_NETWORK", None)
    for name in (".venv", "node_modules"):
        if not (root / name).exists():
            (root / name).symlink_to(REPO / name)
    exclude = root / ".git" / "info" / "exclude"
    exclude.write_text(".venv\nnode_modules\n.cache\n", encoding="utf-8")
    return subprocess.run(
        [str(REPO / ".venv/bin/python"), str(root / "scripts/harness_dev/check.py"), *args],
        cwd=root,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture
def local_tools(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """In the copy there is no project to sync, so `uv run X` becomes X from this environment."""
    folder = tmp_path / "bin"
    folder.mkdir()
    fake = folder / "uv"
    fake.write_text(
        "#!/bin/sh\n# drops: run --locked --offline\nshift 3\n"
        f'tool="$1"; shift\nexec "{REPO}/.venv/bin/$tool" "$@"\n',
        encoding="utf-8",
    )
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder}:{os.environ['PATH']}")
    monkeypatch.setenv("PYTHONPATH", "python")


RUST_FILES = {
    "Cargo.toml": '[workspace]\nresolver = "3"\nmembers = ["crates/part", "crates/prog"]\n',
    "crates/part/Cargo.toml": '[package]\nname = "part"\nversion = "0.1.0"\nedition = "2024"\n'
    "\n[features]\nmore = []\n",
    "crates/part/src/lib.rs": '#[cfg(feature = "more")]\npub fn more() {}\n',
    # Its tests get a feature of the other crate that the product does not have.
    "crates/prog/Cargo.toml": '[package]\nname = "prog"\nversion = "0.1.0"\nedition = "2024"\n'
    '\n[dependencies]\npart = { path = "../part" }\n'
    '\n[dev-dependencies]\npart = { path = "../part", features = ["more"] }\n',
    "crates/prog/src/main.rs": "fn main() {}\n",
    "crates/prog/tests/runs.rs": "#[test]\nfn runs() {\n    part::more();\n}\n",
}


@pytest.fixture
def rust_project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> steps.Context:
    """A small Rust workspace with its own folder for what is built."""
    root = tmp_path / "rust"
    for name, text in RUST_FILES.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    monkeypatch.setenv("CARGO_TARGET_DIR", str(root / "target"))
    lock = ["cargo", "generate-lockfile", "--offline", "--quiet"]
    subprocess.run(lock, cwd=root, check=True)
    subprocess.run(["git", "-C", str(root), "init", "-q"], check=True)
    log_dir = tmp_path / "log"
    log_dir.mkdir()
    return steps.Context(root, "full", {"rust"}, [], log_dir)
