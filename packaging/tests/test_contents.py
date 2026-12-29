"""What may be in the archive, and the plan of its members (plan section 16.6, card M8.1)."""

from __future__ import annotations

import json
import os
import re
import subprocess
import tracemalloc
from pathlib import Path

import pytest
from contents import Member, Refused, forbidden_reason, is_package, plan
from prod_root import make
from release import write_archive

from conftest import ROOT

DEBUG_KERNEL = ROOT / ".cache" / "target" / "debug" / "harness-kernel"


def kernel_binary() -> Path:
    """The plan needs only a file."""
    return DEBUG_KERNEL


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


# What lies beside the source of a package, and why it does not ship.
STAYS_HERE = {"test": "tests", "scripts": "writes the files of a contract again, in a checkout"}


def test_every_folder_of_a_package_ships_or_is_known_to_stay() -> None:
    """A new part can bring a folder of its own, and then the guides that ship name it too."""
    asked = ["git", "-C", str(ROOT), "ls-files", "packages"]
    said = subprocess.run(asked, capture_output=True, text=True, check=True).stdout
    files = [name for name in said.splitlines() if name.count("/") >= 3]
    ships = {member.arcname for member in plan(ROOT, kernel_binary())}
    # The set-up of the test runner is the one source that needs what does not ship.
    of_tests = {"packages/testkit/src/egress/vitest-setup.ts"}
    missing = [n for n in files if n.split("/")[2] not in STAYS_HERE and n not in of_tests]
    assert len(missing) > 500 and [name for name in missing if name not in ships] == []
    assert not of_tests & ships


def test_building_refuses_a_test_file_among_the_members(tmp_path: Path) -> None:
    leak = tmp_path / "leak_test.py"
    leak.write_text("x = 1\n", encoding="utf-8")
    with pytest.raises(Refused) as caught:
        plan(ROOT, kernel_binary(), extra=[("python/tests/leak_test.py", leak)])
    assert caught.value.code == "ERR_FORBIDDEN"


def test_two_clean_copies_give_the_same_archive_bytes(tmp_path: Path) -> None:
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
    digests: list[str] = []
    for folder in ("first", "second copy ελληνικά"):
        copy = tmp_path / folder
        copy.mkdir()
        subprocess.run(["tar", "-x", "-C", str(copy)], input=tree, check=True)
        members = plan(copy, kernel_binary(), version="0.1.0")
        digests.append(write_archive(members, tmp_path / f"{len(digests)}.tar.gz", epoch))
    assert digests[0] == digests[1]


@pytest.fixture(scope="module")
def production_folder(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return make(ROOT, tmp_path_factory.mktemp("prod") / "production")


def test_the_production_dependencies_are_real_files_without_tests(production_folder: Path) -> None:
    members = plan(ROOT, kernel_binary(), modules=production_folder)
    modules = [member for member in members if member.arcname.startswith("node_modules/")]
    assert len(modules) > 1000
    assert all(member.source is not None and member.source.is_file() for member in modules)
    assert all(not member.source.is_symlink() for member in modules if member.source)
    names = {member.arcname for member in modules}
    assert not [name for name in names if name.startswith("node_modules/@harness/")]
    everything = {member.arcname for member in members}
    assert "packages/runtime/package.json" in everything
    assert "packages/runtime/src/index.ts" in everything
    assert not [name for name in names if "/test/" in name or "/tests/" in name]
    others = [name for name in names if "/prebuilds/" in name and "/darwin-arm64/" not in name]
    assert others == []
    assert [name for name in names if name.startswith("node_modules/mermaid/")] == []


def test_a_library_ships_without_what_node_never_loads(production_folder: Path) -> None:
    """Node refuses a file with types below `node_modules`, and it reads no map of a source. They
    are half of the bytes of all libraries, and examples in them look like keys and like people."""
    members = plan(ROOT, kernel_binary(), modules=production_folder)
    names = [member.arcname for member in members if member.arcname.startswith("node_modules/")]
    assert [name for name in names if name.endswith((".ts", ".mts", ".cts", ".map"))] == []
    assert [name for name in names if name.endswith(("/component.json", "/xdg-open"))] == []
    # The page of a library can be the only place with its licence.
    assert "node_modules/data-uri-to-buffer/README.md" in names


def test_the_check_of_the_guides_stays_in_the_checkout() -> None:
    names = {member.arcname for member in plan(ROOT, kernel_binary())}
    assert "docs/guides/USE.md" in names
    assert [name for name in names if name.startswith("docs/guides/check/")] == []


def test_what_works_on_a_checkout_of_the_program_stays_there() -> None:
    """The overlay needs the tools of `scripts/`, and the judge of a core change runs the tests of
    the project. Neither is in the archive, so what asks for them would only break off."""
    names = {member.arcname for member in plan(ROOT, kernel_binary())}
    assert "python/harness_evolve/__main__.py" in names
    assert "python/harness_eval/core/tests.py" in names
    stays = ("python/harness_evolve/overlay/", "python/harness_eval/core/behind/")
    assert all((ROOT / folder).is_dir() for folder in stays)
    assert [name for name in names if name.startswith(stays)] == []


ASKS_FOR = re.compile(
    r"""(?:\bfrom|\bimport|\brequire\(|\bimport\(|new URL\()\s*["'](\.{1,2}/[^"'?#]+)["']"""
)
LOADED = (".js", ".mjs", ".cjs", ".ts")
# A library names its types in comments, and Node loads no such file below `node_modules`.
TYPES = (".ts", ".mts", ".cts")


def test_no_shipped_file_asks_for_one_that_was_left_out(production_folder: Path) -> None:
    """Each address beside itself that a program file names: when it is a file here, it ships."""
    planned = plan(ROOT, kernel_binary(), modules=production_folder)
    members = {str(member.source): member.arcname for member in planned if member.source}
    missing = []
    asked = 0
    for source, name in members.items():
        if not name.endswith(LOADED) or name.startswith("evals/"):
            continue
        text = Path(source).read_text(encoding="utf-8", errors="replace")
        for address in ASKS_FOR.findall(text):
            if name.startswith("node_modules/") and address.endswith(TYPES):
                continue
            target = os.path.normpath(Path(source).parent / address)
            for ending in ("", ".js", ".json", ".cjs", ".mjs", "/index.js"):
                if Path(target + ending).is_file():
                    asked += 1
                    if target + ending not in members:
                        missing.append(f"{name} asks for {address}")
                    break
    assert asked > 5000
    assert missing == []


@pytest.mark.parametrize(
    ("folder", "expected"),
    [
        ("a", True),
        ("@s/a", True),
        ("@s", False),
        ("a/lib", False),
        ("a/node_modules/b", True),
        ("a/node_modules/@s/b", True),
        ("a/node_modules", False),
        ("a/node_modules/b/lib", False),
    ],
)
def test_the_top_of_a_package_is_known(folder: str, expected: bool) -> None:
    assert is_package(tuple(folder.split("/"))) is expected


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


def test_the_archive_is_written_without_reading_a_file_whole(tmp_path: Path) -> None:
    source = tmp_path / "big.bin"
    with source.open("wb") as handle:
        handle.truncate(64 << 20)
    tracemalloc.start()
    try:
        write_archive([Member("bin/big.bin", False, source=source)], tmp_path / "out.tar.gz", 0)
        _now, most = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert most < 8 << 20


def test_the_demo_data_ships_and_its_tests_stay_inside_its_templates() -> None:
    names = {member.arcname for member in plan(ROOT, kernel_binary())}
    assert "evals/dev/demo/cassettes/correct.json" in names
    assert "evals/dev/demo/terminal/worse.json" in names
    assert "evals/dev/demo/templates/notes-api-work/test/paginate.test.js" in names
    assert forbidden_reason("evals/dev/demo/src/test/x.js") is not None
    assert forbidden_reason("evals/contracts/x.json") is not None
    assert forbidden_reason("evals/generator/tests/x.py") is not None
    assert forbidden_reason("evals/experiments/e1/arms.toml") is not None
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
