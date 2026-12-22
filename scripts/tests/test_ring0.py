"""Sealing needs a person; the seal notices every change; the hook protects sealed files."""

import os
import subprocess
from pathlib import Path

import pytest
from harness_dev import ring0

REPO = Path(__file__).resolve().parents[2]


def seal_copy(root: Path) -> None:
    """Write the seal of a temporary copy directly. The real repository is never sealed here."""
    assert root != REPO
    (root / ring0.SEAL).write_text(ring0.render(ring0.digests(root)), encoding="utf-8")


def test_the_script_refuses_without_a_person(sandbox_repo: Path) -> None:
    done = subprocess.run(
        ["bash", str(sandbox_repo / "scripts/seal_ring0.sh")],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 4 and "Only the owner" in done.stderr
    assert not (sandbox_repo / ring0.SEAL).exists()


def test_unsealed_is_reported() -> None:
    if (REPO / ring0.SEAL).exists():
        assert ring0.differences(REPO) == []
    else:
        assert ring0.differences(REPO) == ["Ring 0 is not sealed"]


def test_seal_notices_changed_missing_and_new_files(sandbox_repo: Path) -> None:
    seal_copy(sandbox_repo)
    assert ring0.differences(sandbox_repo) == []
    (sandbox_repo / "policy/licenses.toml").write_text("version = 2\n", encoding="utf-8")
    (sandbox_repo / "policy/new.toml").write_text("x = 1\n", encoding="utf-8")
    (sandbox_repo / "scripts/env.sh").unlink()
    assert ring0.differences(sandbox_repo) == [
        "changed: policy/licenses.toml",
        "missing: scripts/env.sh",
        "new: policy/new.toml",
    ]


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("policy/promotion.json", True),
        ("Policy/Promotion.json", True),
        ("crates/harness-kernel/src/main.rs", True),
        ("evals/frozen/tasks/a/x.py", True),
        (".github/workflows/ci.yml", True),
        ("Cargo.lock", True),
        ("crates/harness-edit/src/lib.rs", False),
        ("packages/runtime/src/a.ts", False),
        ("defaults/skills/a/SKILL.md", False),
    ],
)
def test_ring0_paths(name: str, expected: bool) -> None:
    assert ring0.is_ring0(name, ring0.patterns(REPO)) is expected


def test_every_ring0_folder_of_the_plan_is_listed() -> None:
    rules = ring0.patterns(REPO)
    for folder in ("trust", "store", "guards", "kernel", "ledger", "protocol"):
        assert ring0.is_ring0(f"crates/harness-{folder}/src/lib.rs", rules)
    for name in ("schemas/a.json", "python/harness_eval/a.py", ".githooks/pre-commit"):
        assert ring0.is_ring0(name, rules)


def commit(root: Path) -> "subprocess.CompletedProcess[str]":
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
    environment = {**os.environ, "HARNESS_AGENT": "1"}
    return subprocess.run(
        ["git", "-C", str(root), "-c", f"core.hooksPath={REPO}/.githooks", "commit", "-m", "x"],
        capture_output=True,
        text=True,
        check=False,
        env=environment,
    )


def test_hook_refuses_a_sealed_file(sandbox_repo: Path) -> None:
    seal_copy(sandbox_repo)
    with (sandbox_repo / "policy/licenses.toml").open("a", encoding="utf-8") as handle:
        handle.write("# change\n")
    done = commit(sandbox_repo)
    assert done.returncode == 1 and "policy/licenses.toml" in done.stderr


def test_hook_refuses_a_secret(sandbox_repo: Path) -> None:
    (sandbox_repo / "a.txt").write_text("ghp_" + "a1B2c3D4" * 5, encoding="utf-8")
    assert commit(sandbox_repo).returncode == 1
