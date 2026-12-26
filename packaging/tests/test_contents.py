"""What may be in the archive, and the plan of its members (plan section 16.6, card M8.1)."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from contents import Member, Refused, forbidden_reason, plan

from conftest import ROOT

RELEASE_KERNEL = ROOT / ".cache" / "target" / "release" / "harness-kernel"
DEBUG_KERNEL = ROOT / ".cache" / "target" / "debug" / "harness-kernel"


def kernel_binary() -> Path:
    """The release kernel when it is built, else the debug one: the plan needs only a file."""
    return RELEASE_KERNEL if RELEASE_KERNEL.is_file() else DEBUG_KERNEL


@pytest.mark.parametrize(
    "name",
    [
        "python/tests/harness_eval/test_x.py",
        "packages/cli/test/commands/run.test.ts",
        "packages/cli/src/test/helper.ts",
        "python/harness_eval/fixtures/a.json",
        "docs/HANDOFF.md",
        "docs/trace/M8.1.md",
        "notes.local.md",
        "packages/x/src/notes.local.md",
        ".cache/target/debug/harness-kernel",
        "packages/cli/src/__pycache__/main.cpython-312.pyc",
        "bin/word-probe",
        "bin/trust-probe",
        "packages/cli/src/.env",
        "node_modules/.cache/x",
        "packages/cli/src/tests/a.ts",
    ],
)
def test_refuses_what_must_not_ship(name: str) -> None:
    assert forbidden_reason(name) is not None


@pytest.mark.parametrize(
    "name",
    [
        "bin/harness-kernel",
        "brand.toml",
        "packages/cli/src/bin.ts",
        "packages/cli/src/ελληνικά φάκελος/αρχείο.ts",
        "python/harness_eval/graders/judge.py",
        "schemas/organ.schema.json",
        "packages/testkit/src/demo/main.ts",
    ],
)
def test_accepts_what_may_ship(name: str) -> None:
    assert forbidden_reason(name) is None


def test_plan_of_this_tree_holds_only_allowed_names() -> None:
    members = plan(ROOT, kernel_binary())
    names = [member.arcname for member in members]
    assert names == sorted(names)
    assert len(set(names)) == len(names)
    assert "bin/harness-kernel" in names
    assert "brand.toml" in names
    assert "packages/cli/src/bin.ts" in names
    assert [name for name in names if forbidden_reason(name)] == []
    assert [name for name in names if name.startswith("python/tests/")] == []


def test_building_refuses_a_test_file_among_the_members(tmp_path: Path) -> None:
    leak = tmp_path / "leak_test.py"
    leak.write_text("x = 1\n", encoding="utf-8")
    with pytest.raises(Refused) as caught:
        plan(ROOT, kernel_binary(), extra=[("python/tests/leak_test.py", leak)])
    assert caught.value.code == "ERR_FORBIDDEN"


def test_two_clean_copies_give_the_same_archive_bytes(tmp_path: Path) -> None:
    from release import write_archive

    epoch = int(
        subprocess.run(
            ["git", "-C", str(ROOT), "log", "-1", "--format=%ct"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    )
    tree = subprocess.run(
        ["git", "-C", str(ROOT), "archive", "HEAD"], capture_output=True, check=True
    ).stdout
    digests = []
    for folder in ("first", "second copy ελληνικά"):
        copy = tmp_path / folder
        copy.mkdir()
        subprocess.run(["tar", "-x", "-C", str(copy)], input=tree, check=True)
        members = plan(copy, kernel_binary(), version="0.1.0")
        digests.append(write_archive(members, tmp_path / f"{len(digests)}.tar.gz", epoch))
    assert digests[0] == digests[1]


@pytest.fixture(scope="module")
def production_folder(tmp_path_factory: pytest.TempPathFactory) -> Path:
    from prod_root import make

    return make(ROOT, tmp_path_factory.mktemp("prod") / "production")


def test_the_production_dependencies_are_real_files_without_tests(production_folder: Path) -> None:
    members = plan(ROOT, kernel_binary(), modules=production_folder)
    modules = [member for member in members if member.arcname.startswith("node_modules/")]
    assert len(modules) > 1000
    assert all(member.source is not None and member.source.is_file() for member in modules)
    assert all(not member.source.is_symlink() for member in modules if member.source)  # type: ignore[union-attr]
    names = {member.arcname for member in modules}
    assert not [name for name in names if name.startswith("node_modules/@harness/")]
    everything = {member.arcname for member in members}
    assert "packages/runtime/package.json" in everything
    assert "packages/runtime/src/index.ts" in everything
    assert not [name for name in names if "/test/" in name or "/tests/" in name]
    assert [name for name in names if name.startswith("node_modules/mermaid/")] == []


def test_the_runtime_libraries_of_the_program_are_in_the_plan() -> None:
    names = {member.arcname for member in plan(ROOT, kernel_binary())}
    library = ".venv/lib/python3.12/site-packages/"
    assert library + "pydantic/__init__.py" in names
    assert library + "yaml/__init__.py" in names
    assert library + "typing_extensions.py" in names
    assert not [name for name in names if name.startswith(library + "pytest/")]
    assert not [name for name in names if name.startswith(library + "ruff")]
    assert not [name for name in names if name.startswith(".venv/bin/")]
    assert not [name for name in names if ".." in name.split("/")]


def test_the_helper_of_the_code_index_is_planned_beside_the_kernel(tmp_path: Path) -> None:
    helper = tmp_path / "harness-code"
    helper.write_bytes(b"x")
    names = {
        member.arcname
        for member in plan(ROOT, kernel_binary(), extra=(("bin/harness-code", helper),))
    }
    assert "bin/harness-code" in names


def test_the_archive_is_written_without_reading_a_file_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from release import write_archive

    source = tmp_path / "big.bin"
    source.write_bytes(b"x" * 4096)

    def refused(self: Member) -> bytes:
        raise AssertionError("a file was read whole into memory")

    monkeypatch.setattr(Member, "bytes", refused)
    digest = write_archive(
        [Member("bin/big.bin", False, source=source)], tmp_path / "out.tar.gz", 0
    )
    assert len(digest) == 64


def test_the_demo_data_ships_and_its_tests_stay_inside_its_templates() -> None:
    names = {member.arcname for member in plan(ROOT, kernel_binary())}
    assert "evals/dev/demo/cassettes/correct.json" in names
    assert "evals/dev/demo/terminal/worse.json" in names
    assert "evals/dev/demo/templates/notes-api-work/test/paginate.test.js" in names
    assert forbidden_reason("evals/dev/demo/src/test/x.js") is not None
    assert forbidden_reason("evals/dev/other/x.json") is not None
    assert forbidden_reason("evals/dev/demo/templates/ledger/.cache/x.js") is not None


def test_the_helper_of_the_code_index_is_executable_in_the_archive(tmp_path: Path) -> None:
    # The kernel starts the helper as a program: a file of the bin folder has the execute bit.
    helper = tmp_path / "harness-code"
    helper.write_bytes(b"x")
    planned = {
        member.arcname: member
        for member in plan(ROOT, kernel_binary(), extra=(("bin/harness-code", helper),))
    }
    assert planned["bin/harness-code"].executable is True
    assert planned["bin/harness-kernel"].executable is True


def test_workspace_packages_are_not_copied_under_node_modules(tmp_path: Path) -> None:
    # Node refuses to strip the types of a file under node_modules: each package of the program is
    # planned at its own place, and the installer links it from node_modules.
    import json

    modules = tmp_path / "prod"
    scope = modules / "node_modules" / "@harness"
    scope.mkdir(parents=True)
    # The production folder holds the manifests of the packages; the links point at them.
    for where in ("packages/cli", "vendor/pi-agent"):
        (modules / where).mkdir(parents=True)
        (modules / where / "package.json").write_text("{}", encoding="utf-8")
    (scope / "cli").symlink_to("../../packages/cli")
    (scope / "pi-agent").symlink_to("../../vendor/pi-agent")
    members = {member.arcname: member for member in plan(ROOT, kernel_binary(), modules=modules)}
    assert not [name for name in members if name.startswith("node_modules/@harness/")]
    assert "packages/cli/src/bin.ts" in members
    assert "vendor/pi-agent/package.json" in members
    mapping = json.loads(members["workspaces.json"].bytes())
    assert mapping == {"@harness/cli": "packages/cli", "@harness/pi-agent": "vendor/pi-agent"}
