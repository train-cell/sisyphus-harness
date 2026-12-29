"""Sealing needs a person; the seal notices every change; the hook protects sealed files."""

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from harness_dev import ring0
from harness_dev.repo import CheckError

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
        ("evals/dev/tasks/a/x.py", True),
        ("evals/dev/arms/scripted.py", False),
        ("evals/generator/kit.py", True),
        ("evals/contracts/rings.json", True),
        ("evals/contracts/review/actions.json", True),
        ("evals/contracts/places/remote.json", True),
        ("evals/contracts/literals.json", False),
        ("crates/harness-tokenizer/src/lib.rs", True),
        ("defaults/permissions/default.toml", True),
        (".github/workflows/ci.yml", True),
        ("Cargo.lock", True),
        ("crates/harness-edit/src/lib.rs", False),
        ("crates/harness-edit/Cargo.toml", True),
        ("crates/Cargo.toml", True),
        ("crates/harness-codeidx/build.rs", True),
        ("crates/harness-edit/src/bin/harness-kernel.rs", True),
        ("crates/harness-edit/src/bin/Harness-Kernel/main.rs", True),
        ("crates/harness-codeidx/src/bin/harness-code.rs", False),
        ("apps/desktop/Cargo.toml", True),
        ("apps/desktop/src-tauri/build.rs", True),
        ("apps/desktop/src-tauri/tauri.conf.json", True),
        ("apps/desktop/src-tauri/Tauri.macOS.conf.json5", True),
        ("apps/desktop/src-tauri/Tauri.toml", True),
        ("apps/desktop/src-tauri/src/main.rs", False),
        ("apps/web/src/main.tsx", False),
        ("pyproject.toml", True),
        ("python/tests/pyproject.toml", True),
        ("python/statistics.pyc", True),
        ("tomllib.pyc", True),
        ("packages/runtime/src/a.ts", False),
        ("defaults/skills/a/SKILL.md", False),
        # The folder itself, and other spellings of the same place.
        ("schemas", True),
        ("./policy/licenses.toml", True),
        ("packages/../policy/licenses.toml", True),
        ("policy\\licenses.toml", True),
        # A path that leaves the repository is never free to change.
        ("../elsewhere", True),
        ("/etc/hosts", True),
        # Files that would override the settings of the judge.
        (".cargo/config.toml", True),
        ("crates/harness-edit/.cargo/config.toml", True),
        ("crates/harness-edit/clippy.toml", True),
        ("rust-toolchain.toml", True),
        (".npmrc", True),
        (".pnpmfile.cjs", True),
        ("uv.toml", True),
        ("pytest.ini", True),
        ("python/tests/pytest.ini", True),
        ("python/tests/harness_evolve/conftest.py", True),
        ("mypy.ini", True),
        ("setup.cfg", True),
        ("python/harness_evolve/ruff.toml", True),
        ("packages/runtime/biome.jsonc", True),
        ("vitest.workspace.ts", True),
        # Tests of the judge judge the judge.
        ("python/tests/harness_eval/test_stub_audit.py", True),
        ("python/tests/harness_memory/test_search.py", False),
        # The Python that judges, and the kernel that starts it. A run can still build.
        (".venv", True),
        (".venv/lib/python3.12/site-packages/zz.pth", True),
        (".cache/target/debug/harness-kernel", True),
        (".cache/target/release/Harness-Kernel", True),
        ("bin/harness-kernel", True),
        ("target/release/harness-kernel", True),
        (".cache/cargo/config.toml", True),
        (".cache/cargo/registry/src/index/one-1.0.0/src/lib.rs", True),
        (".cache/uv/archive-v0/one/main.py", True),
        (".cache/pnpm-store/v11/files/one", True),
        (".cache/own-target/debug/harness-kernel", False),
        (".cache/target/debug/harness-code", False),
        (".cache/target/debug/deps/a.o", False),
        # The kit that the kernel starts, with what it loads.
        ("packages/organ-sdk/src/judge.ts", True),
        ("node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js", True),
        ("packages/protocol/node_modules/zod", True),
        ("packages/organ-sdk/node_modules/@harness/protocol", True),
        ("packages/testkit/src/egress/guard.ts", True),
        ("packages/testkit/src/replay/server.ts", True),
        ("packages/testkit/src/faults/run.ts", True),
        ("packages/testkit/test/cassette.test.ts", False),
        # What builds the wall around a document of a stranger. The readers work behind it.
        ("python/harness_documents/wall.py", True),
        ("python/harness_documents/__main__.py", True),
        ("python/harness_documents/pdf.py", False),
        # What the tests load, and what the checks do not look at.
        ("postcss.config.mjs", True),
        (".postcssrc", True),
        (".postcssrc.cjs", True),
        ("packages/.gitignore", True),
        ("packages/runtime/src/loop/.gitignore", True),
        ("python/harness_memory/.gitignore", True),
        ("crates/harness-edit/.gitignore", True),
        # The tools make these themselves when they begin.
        (".mypy_cache/.gitignore", False),
        (".ruff_cache/.gitignore", False),
        ("packages/hooks/src/runner.ts", False),
        ("examples/one/node_modules/a.js", False),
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


def test_each_place_where_the_program_finds_a_kernel_is_protected() -> None:
    text = (REPO / "packages/cli/src/kernel.ts").read_text(encoding="utf-8")
    places = re.findall(r'"([^"]*harness-kernel)"', text)
    assert len(places) >= 4
    assert [name for name in places if not ring0.is_ring0(name, ring0.patterns(REPO))] == []


def test_a_link_inside_ring0_is_refused(sandbox_repo: Path) -> None:
    """A link would let a file outside Ring 0 change what is inside."""
    (sandbox_repo / "policy/extra.toml").symlink_to(sandbox_repo / "brand.toml")
    with pytest.raises(CheckError, match=r"policy/extra\.toml"):
        ring0.digests(sandbox_repo)


def test_every_protected_path_has_a_reviewer() -> None:
    owners = (REPO / ".github/CODEOWNERS").read_text(encoding="utf-8")
    lines = [line.split() for line in owners.splitlines() if line and line[0] != "#"]
    # The last line that fits a file decides. One without a name would take the reviewer away again.
    assert [line for line in lines if len(line) < 2 or not line[1].startswith("@")] == []
    wanted = set()
    for rule in ring0.patterns(REPO):
        anywhere = rule.startswith("**/")
        name = rule.removeprefix("**/")
        name = name.removesuffix("**") if name.endswith("/**") else name
        wanted.add(name if anywhere else f"/{name}")
    # Who decides about the project needs a reviewer too, and is no part of Ring 0.
    assert {line[0] for line in lines} == wanted | {"/GOVERNANCE.md"}


def test_the_guide_for_the_owner_names_every_pattern_and_no_other_one() -> None:
    guide = (REPO / ring0.GUIDE).read_text(encoding="utf-8")
    table = guide.split("| Group | Patterns |", 1)[1].split("\n\n", 1)[0]
    named = [name for line in table.splitlines()[2:] for name in re.findall(r"`([^`]+)`", line)]
    assert sorted(named) == sorted(ring0.patterns(REPO))


def test_the_python_part_refuses_to_seal_without_a_person(sandbox_repo: Path) -> None:
    done = subprocess.run(
        ["python3.12", "scripts/harness_dev/ring0.py", "--root", str(sandbox_repo), "--write"],
        cwd=sandbox_repo,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 4 and "Only the owner" in done.stderr
    assert not (sandbox_repo / ring0.SEAL).exists()


def stage(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), *args], check=True)


def commit(root: Path, everything: bool = True) -> "subprocess.CompletedProcess[str]":
    if everything:
        stage(root, "add", "-A")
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


@pytest.fixture
def sealed(sandbox_repo: Path) -> Path:
    """A temporary copy with a committed seal. The real repository is never sealed here."""
    seal_copy(sandbox_repo)
    stage(sandbox_repo, "add", "-A")
    stage(sandbox_repo, "commit", "-q", "-m", "seal")
    return sandbox_repo


def change_policy(root: Path) -> None:
    with (root / "policy/licenses.toml").open("a", encoding="utf-8") as handle:
        handle.write("# change\n")
    stage(root, "add", "policy/licenses.toml")


def test_hook_refuses_to_move_a_sealed_file_away(sealed: Path) -> None:
    stage(sealed, "mv", "policy/licenses.toml", "docs/licenses.toml")
    assert "policy/licenses.toml" in commit(sealed, everything=False).stderr


def test_hook_refuses_to_remove_the_seal_with_the_change(sealed: Path) -> None:
    change_policy(sealed)
    stage(sealed, "rm", "-q", ring0.SEAL)
    done = commit(sealed, everything=False)
    assert done.returncode == 1 and ring0.SEAL in done.stderr


def test_hook_reads_the_seal_from_the_last_commit(sealed: Path) -> None:
    change_policy(sealed)
    (sealed / ring0.SEAL).unlink()
    assert "policy/licenses.toml" in commit(sealed, everything=False).stderr


def test_hook_reads_the_rules_from_the_last_commit(sealed: Path) -> None:
    change_policy(sealed)
    (sealed / "policy/ring0.toml").write_text("version = 1\npaths = []\n", encoding="utf-8")
    assert "policy/licenses.toml" in commit(sealed, everything=False).stderr


def test_hook_lets_other_files_pass_after_sealing(sealed: Path) -> None:
    (sealed / "docs/note.md").write_text("fine\n", encoding="utf-8")
    done = commit(sealed)
    assert "Ring 0" not in done.stderr


@pytest.mark.parametrize(
    ("way", "found"),
    [
        ("a commit", None),
        ("a merge", ["changed: policy/licenses.toml"]),
        ("a cherry-pick", ["changed: policy/licenses.toml"]),
        ("a rebase", ["changed: policy/licenses.toml"]),
        ("no verify", ["changed: policy/licenses.toml"]),
        ("another hook on the disk", ["changed: policy/licenses.toml"]),
        ("a new line in the seal", []),
    ],
)
def test_the_ways_past_the_hook_that_the_guide_names(
    sealed: Path, tmp_path: Path, way: str, found: list[str] | None
) -> None:
    """What the hook lets through, and what the comparison with the seal says afterwards."""
    hooks = REPO / ".githooks"
    if way == "another hook on the disk":
        hooks = tmp_path / "hooks"
        hooks.mkdir()
        (hooks / "pre-commit").symlink_to("/usr/bin/true")

    def git(*words: str) -> int:
        command = ["git", "-C", str(sealed), "-c", f"core.hooksPath={hooks}", *words]
        marked = {**os.environ, "HARNESS_AGENT": "1"}
        return subprocess.run(command, capture_output=True, check=False, env=marked).returncode

    ways = {
        "a merge": ["merge", "--no-ff"],
        "a cherry-pick": ["cherry-pick"],
        "a rebase": ["rebase"],
    }
    by_another_branch = way in ways
    if by_another_branch:
        stage(sealed, "switch", "-q", "-c", "other")
    change_policy(sealed)
    if way == "a new line in the seal":
        seal_copy(sealed)
        stage(sealed, "add", "-A")
    past = ["--no-verify"] if by_another_branch or way.startswith(("no v", "a new")) else []
    done = git("commit", "-q", "-m", "a change", *past)
    if by_another_branch:
        stage(sealed, "switch", "-q", "main")
        (sealed / "beside.txt").write_text("main goes on", encoding="utf-8")
        stage(sealed, "add", "beside.txt")
        stage(sealed, "commit", "-q", "--no-verify", "-m", "beside Ring 0")
        if way == "a rebase":
            stage(sealed, "switch", "-q", "other")
        done = git(*ways[way], "main" if way == "a rebase" else "other")
    assert (done == 0) == (found is not None)
    if found is not None:
        assert ring0.differences(sealed) == found


def test_the_programs_that_judge_are_protected_and_not_in_the_seal(sandbox_repo: Path) -> None:
    """Git does not hold them, because each computer has its own ones. So they break no seal."""
    shutil.copy(REPO / ".gitignore", sandbox_repo / ".gitignore")
    seal_copy(sandbox_repo)
    stage(sandbox_repo, "add", "-A")
    stage(sandbox_repo, "commit", "-q", "-m", "seal")
    python = sandbox_repo / ".venv/bin/python"
    kernel = sandbox_repo / ".cache/target/debug/harness-kernel"
    for place in (python, kernel):
        place.parent.mkdir(parents=True)
    python.symlink_to("/usr/bin/true")
    kernel.write_text("built here", encoding="utf-8")
    assert ring0.differences(sandbox_repo) == []
    assert "Ring 0" not in commit(sandbox_repo).stderr
    # Whoever makes git hold one of them changes Ring 0.
    stage(sandbox_repo, "add", "-f", str(kernel))
    assert ".cache/target/debug/harness-kernel" in commit(sandbox_repo, everything=False).stderr


def test_hook_refuses_a_secret(sandbox_repo: Path) -> None:
    (sandbox_repo / "a.txt").write_text("ghp_" + "a1B2c3D4" * 5, encoding="utf-8")
    assert commit(sandbox_repo).returncode == 1
