"""The release build as a whole: the files, the check of each, the formula, the signing steps
(plan section 16.6, card M8.1, order points 1, 7 and 8)."""

from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
from collections.abc import Mapping
from importlib.metadata import Distribution
from pathlib import Path

import pytest
import sign
from archive import private_copy
from conftest_archive import debug_kernel, whole_release
from contents import Refused, runtime_distributions
from parts import (
    TEST_HOOKS,
    Parts,
    build_programs,
    check_is_release,
    is_for_tests,
    other_names,
    whole,
    without_folders,
)
from release import KIT, arguments, build, npm_packages, reuse_sources
from sbom import build_sbom, key_of, not_read_here, packages_of

from conftest import PACKAGING, ROOT
from crates import linked


@pytest.fixture(scope="module")
def dist(release_folder: Path) -> dict[str, Path]:
    return whole_release(release_folder)[1]


@pytest.fixture(scope="module")
def parts(release_folder: Path) -> Path:
    return whole_release(release_folder)[0]


@pytest.fixture(scope="module")
def unpacked(dist: dict[str, Path], tmp_path_factory: pytest.TempPathFactory) -> Path:
    folder = tmp_path_factory.mktemp("unpacked")
    with tarfile.open(dist["archive"]) as tar:
        tar.extractall(folder, filter="data")
    return folder


def test_the_build_writes_the_archive_the_sums_and_the_kit(dist: dict[str, Path]) -> None:
    with private_copy(dist["archive"], dist["sums"]) as (copy, _digest):
        assert copy.is_file()
    lines = dist["sums"].read_text(encoding="utf-8").splitlines()
    assert lines[0].endswith(dist["archive"].name)
    assert dist["archive"].name.endswith("-macos-arm64.tar.gz")
    for name in KIT:
        assert dist[name].is_file()
        assert any(line.endswith(f"  {name}") for line in lines)


def test_the_kit_starts_alone_in_its_folder(dist: dict[str, Path], tmp_path: Path) -> None:
    """The two commands load every module that they need from the files beside them."""
    alone = tmp_path / "from the internet"
    alone.mkdir()
    for name in KIT:
        shutil.copy2(dist[name], alone / name)
    for command in ("installer.py", "lifecycle.py"):
        done = subprocess.run(
            [sys.executable, "-E", "-s", str(alone / command), "--help"],
            capture_output=True,
            text=True,
            cwd=tmp_path,
            check=False,
        )
        assert done.returncode == 0, done.stderr


def test_an_old_python_is_told_in_words(dist: dict[str, Path], tmp_path: Path) -> None:
    """The Python of the Mac itself is an old one, and `python3` is often that one."""
    old = Path("/usr/bin/python3")
    asked = subprocess.run([old, "--version"], capture_output=True, text=True, check=False)
    if asked.returncode != 0 or not asked.stdout.startswith("Python 3.9"):
        pytest.skip("this computer has no old Python of its own")
    for name in KIT:
        shutil.copy2(dist[name], tmp_path / name)
    for command in ("installer.py", "lifecycle.py"):
        done = subprocess.run(
            [old, tmp_path / command, "--help"], capture_output=True, text=True, check=False
        )
        assert done.returncode == 2 and "Traceback" not in done.stderr
        assert "python3.12" in done.stderr and "Python 3.9" in done.stderr


def test_the_sbom_lists_every_package_of_the_licence_gate(dist: dict[str, Path]) -> None:
    document = json.loads(dist["sbom"].read_text(encoding="utf-8"))
    assert document["bomFormat"] == "CycloneDX"
    assert document["specVersion"] == "1.5"
    components = document["components"]
    assert len(components) == len(packages_of(ROOT)) + len(not_read_here(ROOT))
    assert all(component["purl"].startswith("pkg:") for component in components)
    assert all(component["licenses"] for component in components)


def test_the_provenance_says_local_and_not_signed(dist: dict[str, Path]) -> None:
    document = json.loads(dist["provenance"].read_text(encoding="utf-8"))
    assert document["note"] == "local, not signed"
    assert document["predicateType"] == "https://slsa.dev/provenance/v1"
    assert document["predicate"]["runDetails"]["builder"]["id"] == "local, not signed"
    digest = document["subject"][0]["digest"]["sha256"]
    assert digest == dist["sums"].read_text(encoding="utf-8").split()[0]


def test_the_notices_name_every_component_inside_the_archive(dist: dict[str, Path]) -> None:
    """The notices and the SBOM agree: the libraries inside the archive, and only those, are
    named with their licence text; every other component is marked as for building only."""
    lines = dist["notices"].read_text(encoding="utf-8").splitlines()
    named = [line for line in lines if line.startswith("== ")]
    document = json.loads(dist["sbom"].read_text(encoding="utf-8"))
    inside = [
        component
        for component in document["components"]
        if any(
            item["name"] == "harness:in-archive" and item["value"] == "yes"
            for item in component.get("properties", [])
        )
    ]
    assert len(named) == len(inside) > 0
    assert len(inside) < len(packages_of(ROOT))


def inside_by_the_sbom(document: dict[str, object]) -> set[tuple[str, str, str]]:
    names = {"pypi": "python", "npm": "npm", "cargo": "cargo"}
    components = document["components"]
    assert isinstance(components, list)
    return {
        key_of(names[item["purl"][4:].split("/")[0]], item["name"], item["version"])
        for item in components
        if {"name": "harness:in-archive", "value": "yes"} in item["properties"]
    }


def test_the_sbom_names_the_libraries_that_really_lie_in_the_archive(
    unpacked: Path, parts: Path
) -> None:
    """The other way round: the files of the archive are read, and nothing is asked of the build."""
    found = {key_of("npm", item.name, item.version) for item in npm_packages(unpacked)}
    for folder in (unpacked / ".venv/lib/python3.12/site-packages").glob("*.dist-info"):
        dist = Distribution.at(folder)
        found.add(key_of("python", dist.metadata["Name"], dist.version))
    said = inside_by_the_sbom(json.loads((unpacked / "sbom.cdx.json").read_text("utf-8")))
    of_the_page = {
        key_of("npm", item.name, item.version) for item in npm_packages(parts / "page-modules")
    }
    assert {name for _kind, name, _version in of_the_page} > {"react", "mermaid", "dompurify"}
    of_the_programs = {item for item in said if item[0] == "cargo"}
    assert len(found) > 100 and len(of_the_programs) > 150
    assert said - of_the_programs == found | of_the_page


def test_the_archive_carries_its_notices_and_its_sbom(
    dist: dict[str, Path], unpacked: Path
) -> None:
    for role, name in (("notices", "NOTICES.txt"), ("sbom", "sbom.cdx.json")):
        assert (unpacked / name).read_bytes() == dist[role].read_bytes()
    notices = dist["notices"].read_text(encoding="utf-8")
    assert "== npm:react@" in notices and "== npm:mermaid@" in notices


def test_a_library_that_the_licence_gate_does_not_know_stops_the_build() -> None:
    with pytest.raises(Refused) as caught:
        build_sbom(ROOT, "0.1.0", "2026-12-26T00:00:00Z", {("npm", "from-nowhere", "1.0.0")})
    assert caught.value.code == "ERR_SBOM" and "from-nowhere" in caught.value.message


def test_the_formula_has_the_digest_of_the_archive_and_is_syntax_checked(
    dist: dict[str, Path],
) -> None:
    formula = dist["formula"]
    text = formula.read_text(encoding="utf-8")
    assert dist["sums"].read_text(encoding="utf-8").split()[0] in text
    assert f'bin.write_exec_script libexec/"bin/{formula.stem}"' in text
    done = subprocess.run(
        ["/usr/bin/ruby", "-c", str(formula)], capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr
    assert "Syntax OK" in done.stdout


def test_signing_stops_with_a_text_when_the_identity_is_missing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(sign.IDENTITY, raising=False)
    assert sign.main(["--parts", "parts", "--dist", "dist", "--dry-run"]) == 3
    assert "Nothing was signed" in capsys.readouterr().err


def dry_run(
    parts: Path, dist: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> list[list[str]]:
    monkeypatch.setenv(sign.IDENTITY, "a test name, not a certificate")
    assert sign.main(["--parts", str(parts), "--dist", str(dist), "--dry-run"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert all(line.startswith("would run: ") for line in lines)
    return [shlex.split(line.removeprefix("would run: ")) for line in lines]


def test_every_program_is_signed_before_anything_is_packed(
    parts: Path,
    unpacked: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    commands = dry_run(parts, tmp_path / "dist", monkeypatch, capsys)
    assert not (tmp_path / "dist").exists()
    kinds = ["sign" if "--force" in command else command[0] for command in commands]
    count = kinds.count("sign")
    assert kinds == ["sign"] * count + ["codesign", "zip", "xcrun", "python3.12", "sh"]
    signed = {Path(command[-1]).read_bytes() for command in commands[:count]}
    # `file` of the system says what is machine code, for every file of the archive.
    told = subprocess.run(
        ["/usr/bin/find", str(unpacked), "-type", "f", "-exec", "/usr/bin/file", "{}", "+"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.splitlines()
    programs = {
        Path(line.partition(":")[0]).read_bytes()
        for line in told
        if "Mach-O" in line and "for architecture" not in line
    }
    assert len(programs) >= 4 and signed == programs
    submitted = commands[count + 2]
    assert submitted[1:3] == ["notarytool", "submit"] and submitted[3].endswith(".zip")


def test_the_pack_command_of_the_dry_run_is_one_that_the_build_knows(
    parts: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    pack = next(c for c in dry_run(parts, tmp_path, monkeypatch, capsys) if c[0] == "python3.12")
    known = arguments().parse_args(pack[2:])
    assert (known.parts, known.out) == (parts, tmp_path)


def test_the_last_command_of_the_dry_run_checks_the_real_sums(
    parts: Path,
    dist: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    last = dry_run(parts, dist["sums"].parent, monkeypatch, capsys)[-1]
    done = subprocess.run(last, capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert f"{dist['archive'].name}: OK" in done.stdout


def test_the_real_run_is_refused_here(
    parts: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(sign.IDENTITY, "a test name, not a certificate")
    assert sign.main(["--parts", str(parts), "--dist", str(tmp_path), "--execute"]) == 3
    assert "ERR_NOT_HERE" in capsys.readouterr().err


def test_a_key_made_for_the_test_signs_and_a_change_is_seen(
    dist: dict[str, Path], tmp_path: Path
) -> None:
    signature = sign.sign_with_test_key(dist["sums"], tmp_path)
    public = tmp_path / "test-key.pub.pem"
    tampered = tmp_path / "SHA256SUMS.changed"
    tampered.write_bytes(dist["sums"].read_bytes() + b" ")
    bad = subprocess.run(
        [
            "openssl",
            "dgst",
            "-sha256",
            "-verify",
            str(public),
            "-signature",
            str(signature),
            str(tampered),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad.returncode != 0


def test_the_sbom_agrees_with_the_licence_gate_on_the_count(dist: dict[str, Path]) -> None:
    gate = subprocess.run(
        [
            str(ROOT / ".venv" / "bin" / "python"),
            str(ROOT / "scripts" / "licenses.py"),
            "--root",
            str(ROOT),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert gate.returncode == 0, gate.stderr
    counted = re.search(r"(\d+) package\(s\)\s*$", gate.stdout + gate.stderr, re.MULTILINE)
    assert counted is not None, gate.stdout[-300:]
    assert len(packages_of(ROOT)) == int(counted.group(1))
    document = json.loads(dist["sbom"].read_text(encoding="utf-8"))
    read = [c for c in document["components"] if "harness:licence-read" not in json.dumps(c)]
    assert len(read) == int(counted.group(1))


def test_the_notices_hold_the_licence_text_of_each_shipped_library(dist: dict[str, Path]) -> None:
    notices = dist["notices"].read_text(encoding="utf-8")
    shipped = runtime_distributions(ROOT)
    assert {name for name, _version, _folder in shipped} >= {"pydantic", "PyYAML"}
    for name, version, folder in shipped:
        assert f"{name}@{version}" in notices
        for licence in sorted([*folder.glob("LICENSE*"), *(folder / "licenses").glob("*")]):
            lines = [
                line for line in licence.read_text(encoding="utf-8").splitlines() if line.strip()
            ]
            assert lines[0].strip() in notices


def test_the_sbom_says_which_components_are_in_the_archive(dist: dict[str, Path]) -> None:
    document = json.loads(dist["sbom"].read_text(encoding="utf-8"))
    marks: dict[str, str | None] = {}
    for component in document["components"]:
        properties = component.get("properties", [])
        marks[component["name"]] = next(
            (item["value"] for item in properties if item["name"] == "harness:in-archive"), None
        )
    assert marks["pydantic"] == "yes"
    assert marks["pytest"] == "no, for building only"


def test_the_notices_hold_a_text_for_each_crate_the_programs_link(dist: dict[str, Path]) -> None:
    """Every crate that the two programs link is named with its licence text, or it is one of the
    program's own crates, which are named in a short list with the reason."""
    notices = dist["notices"].read_text(encoding="utf-8")
    crates = linked(ROOT)
    own = sorted(crate.name for crate in crates if crate.name.startswith("harness-"))
    third = [crate for crate in crates if not crate.name.startswith("harness-")]
    assert len(third) > 150
    assert f"## own crates of the program: {', '.join(own)}" in notices
    for crate in third:
        assert f"== cargo:{crate.name}@{crate.version}" in notices
        if crate.texts:
            assert crate.texts[0][1].strip().splitlines()[0].strip() in notices


def test_the_vendored_sources_carry_their_licence_text(dist: dict[str, Path]) -> None:
    notices = dist["notices"].read_text(encoding="utf-8")
    sources = reuse_sources(ROOT)
    assert [name for name, _licence, _texts in sources] == ["pi"]
    assert "## vendored source pi (MIT)" in notices
    assert "MIT" in notices


def npm_package(folder: Path, name: str, version: str) -> None:
    folder.mkdir(parents=True)
    card = {"name": name, "version": version, "license": "MIT"}
    (folder / "package.json").write_text(json.dumps(card), encoding="utf-8")


def test_each_package_is_read_also_below_another_one(tmp_path: Path) -> None:
    modules = tmp_path / "node_modules"
    npm_package(modules / "left-pad", "left-pad", "1.0.0")
    npm_package(modules / "@scope" / "tool", "@scope/tool", "2.0.0")
    # Another version, only for the package around it.
    npm_package(modules / "@scope" / "tool" / "node_modules" / "left-pad", "left-pad", "0.9.0")
    npm_package(modules / "a" / "node_modules" / "@scope" / "deep", "@scope/deep", "3.0.0")
    npm_package(modules / "a" / "lib", "not a package, but a folder of one", "0.0.0")
    # A package.json that only says how the files beside it are read.
    (modules / "a" / "dist").mkdir()
    (modules / "a" / "dist" / "package.json").write_text('{"type": "module"}', encoding="utf-8")
    (modules / "a" / "package.json").write_text('{"name": "a", "version": "1.0.0"}', "utf-8")
    found = [(item.name, item.version) for item in npm_packages(tmp_path)]
    assert sorted(found) == [
        ("@scope/deep", "3.0.0"),
        ("@scope/tool", "2.0.0"),
        ("a", "1.0.0"),
        ("left-pad", "0.9.0"),
        ("left-pad", "1.0.0"),
    ]


def test_a_release_with_a_part_missing_is_refused(parts: Path, tmp_path: Path) -> None:
    less = tmp_path / "parts"
    shutil.copytree(parts, less, symlinks=True)
    shutil.rmtree(less / "page")
    with pytest.raises(Refused) as caught:
        whole(less)
    assert caught.value.code == "ERR_PARTS" and "page/index.html" in caught.value.message


def test_what_no_commit_has_is_not_packed(tmp_path: Path) -> None:
    """The archive names one commit, so everything in it has to come from there. A draft that lies
    beside the guides would go to everybody."""
    checkout = tmp_path / "έργο"
    (checkout / "docs" / "guides").mkdir(parents=True)
    guide = checkout / "docs" / "guides" / "A.md"
    guide.write_text("a guide\n", encoding="utf-8")
    (checkout / ".gitignore").write_text(".cache/\n.env.*\n", encoding="utf-8")
    git = ["git", "-C", str(checkout), "-c", "user.name=t", "-c", "user.email=t"]
    for words in (["init", "-q"], ["add", "."], ["commit", "-q", "-m", "first"]):
        subprocess.run([*git, *words], check=True, capture_output=True)

    def packed() -> str:
        words = ["--root", str(checkout), "--out", str(tmp_path / "out")]
        done = subprocess.run(
            [sys.executable, str(PACKAGING / "release.py"), *words, "--parts", str(tmp_path)],
            capture_output=True, text=True, check=False,
        )  # fmt: skip
        assert done.returncode == 2 and not (tmp_path / "out").exists(), done.stdout
        return done.stderr

    draft = checkout / "docs" / "guides" / "πρόχειρο.md"
    draft.write_text("for nobody\n", encoding="utf-8")
    assert "ERR_NOT_COMMITTED" in packed() and "πρόχειρο.md" in packed()
    draft.unlink()
    guide.write_text("another guide\n", encoding="utf-8")
    assert "ERR_NOT_COMMITTED" in packed() and "A.md" in packed()
    guide.write_text("a guide\n", encoding="utf-8")
    # Git keeps quiet about a file that it ignores, and in a folder that ships it would be packed.
    private = checkout / "docs" / "guides" / ".env.local"
    private.write_text("for nobody\n", encoding="utf-8")
    assert "ERR_NOT_COMMITTED" in packed() and ".env.local" in packed()
    private.unlink()
    # A cache is left out in any case, so the next question is the one for the parts.
    (checkout / ".cache").mkdir()
    (checkout / ".cache" / "x").write_text("x", encoding="utf-8")
    assert "ERR_PARTS" in packed()


def test_a_file_that_names_the_folder_of_the_builder_is_not_packed(
    parts: Path, tmp_path: Path
) -> None:
    """Only what ships counts. pnpm writes the folder of its store into a file that stays behind,
    and the release of these tests is packed all the same."""
    assert (parts / "modules" / "node_modules" / ".modules.yaml").is_file()
    page = tmp_path / "page"
    shutil.copytree(parts / "page", page)
    (page / "assets" / "map.js").write_text(f"// {ROOT}/apps/web/src/main.tsx\n", encoding="utf-8")
    found = Parts(
        kernel=parts / "bin" / "harness-kernel",
        code=parts / "bin" / "harness-code",
        modules=parts / "modules",
        library=parts / "library",
        page=page,
        page_modules=parts / "page-modules",
    )
    with pytest.raises(Refused) as caught:
        build(ROOT, found, tmp_path / "out", version="0.1.0")
    assert caught.value.code == "ERR_PRIVATE" and "map.js" in caught.value.message
    assert not (tmp_path / "out").exists()


def test_a_kernel_that_was_built_for_tests_is_refused() -> None:
    with pytest.raises(Refused) as caught:
        check_is_release(debug_kernel())
    assert caught.value.code == "ERR_KERNEL" and "tests" in caught.value.message


def test_a_kernel_of_a_release_may_speak_of_the_memory() -> None:
    """The help of a release has the same sentence about kernels for tests, and one store less."""
    done = subprocess.run([debug_kernel(), "--help"], capture_output=True, text=True, check=True)
    lines = [line for line in done.stdout.splitlines() if "- memory:" not in line]
    of_a_release = "\n".join(lines).replace("[default: memory]", "[default: system]")
    assert "keeps them in memory" in of_a_release
    assert is_for_tests(done.stdout) and not is_for_tests(of_a_release)


# The programs of a release are built here once, into a folder of the checkout that git ignores, so
# that the next run of this file finds them built.
RELEASE_TARGET = ROOT / ".cache" / "release-target"
# A kernel of a release keeps its keys in the real keychain of whoever starts it. So no run of the
# tests builds one by itself: whoever wants these two says so, on a computer that is for it.
ASKS_FOR_IT = "HARNESS_RELEASE_KERNEL"


def why_no_release_kernel(environ: Mapping[str, str]) -> str | None:
    if environ.get(ASKS_FOR_IT) == "build":
        return None
    return f"a kernel of a release is built and started only with {ASKS_FOR_IT}=build"


@pytest.fixture(scope="module")
def release_kernel(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The kernel as the build of a release makes it: `--release`, with the same command."""
    if why := why_no_release_kernel(os.environ):
        pytest.skip(why)
    out = tmp_path_factory.mktemp("release-kernel")
    build_programs(ROOT, out, RELEASE_TARGET)
    return out / "bin" / "harness-kernel"


def test_no_run_of_the_tests_builds_a_release_kernel_by_itself() -> None:
    for environ in ({}, {ASKS_FOR_IT: ""}, {ASKS_FOR_IT: "1"}):
        why = why_no_release_kernel(environ)
        assert why is not None and f"{ASKS_FOR_IT}=build" in why, environ
    assert why_no_release_kernel({ASKS_FOR_IT: "build"}) is None
    # The one place that builds it asks first, and no other test has a way to it.
    files = [*(PACKAGING / "tests").glob("*.py"), *(ROOT / "scripts" / "tests").glob("*.py")]
    building = [
        path for path in files if re.search(r"^\s+build_programs\(", path.read_text(), re.M)
    ]
    assert building == [Path(__file__)]
    [made] = re.findall(r"def release_kernel\(.*?\n\n\n", building[0].read_text(), re.S)
    assert 0 < made.index("pytest.skip(why)") < made.index("build_programs(")


def a_kernel_that_says(tmp_path: Path, more: str) -> Path:
    """stands in: a kernel of a release, which no test builds. It says of itself what one says."""
    asked = subprocess.run([debug_kernel(), "--help"], capture_output=True, text=True, check=True)
    lines = [line for line in asked.stdout.splitlines() if "- memory:" not in line]
    text = "\n".join(lines).replace("[default: memory]", "[default: system]")
    kernel = tmp_path / "harness-kernel"
    kernel.write_text(f"#!/bin/sh\n# {more}\ncat <<'END'\n{text}\nEND\n", encoding="utf-8")
    kernel.chmod(0o755)
    return kernel


@pytest.mark.parametrize("hook", [hook.decode() for hook in TEST_HOOKS])
def test_a_release_with_one_hook_for_tests_left_in_its_kernel_is_refused(
    tmp_path: Path, hook: str
) -> None:
    check_is_release(a_kernel_that_says(tmp_path, "nothing of a test"))
    with pytest.raises(Refused) as caught:
        check_is_release(a_kernel_that_says(tmp_path, hook))
    assert caught.value.code == "ERR_KERNEL" and hook in caught.value.message


def test_the_debug_kernel_has_the_test_hooks_so_the_next_test_can_see_them() -> None:
    """A control: the names are in the binary when the hooks are compiled in."""
    text = debug_kernel().read_bytes()
    assert all(hook in text for hook in TEST_HOOKS)


def test_the_release_kernel_has_none_of_the_test_hooks(release_kernel: Path) -> None:
    text = release_kernel.read_bytes()
    assert [hook for hook in TEST_HOOKS if hook in text] == []


def test_the_release_kernel_refuses_the_memory_store(release_kernel: Path) -> None:
    """The memory store exists only in a debug build: a release says that it has no such value."""
    done = subprocess.run(
        [str(release_kernel), "--secret-store", "memory", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 2 and "memory" in done.stderr, (done.stdout, done.stderr)


def test_a_program_is_compiled_without_the_names_of_the_folders(tmp_path: Path) -> None:
    """Two small files, compiled with the options of the release: they say where they stood."""
    root, libraries = tmp_path / "home of somebody" / "checkout", tmp_path / "libraries, too"
    for folder in (root, libraries):
        folder.mkdir(parents=True)
    given = {"HOME": str(root.parent), "CARGO_HOME": str(libraries), "RUSTUP_HOME": ""}
    names = other_names(root, tmp_path / "target", given)
    environ = without_folders(names, given)
    program = tmp_path / "program"

    (root / "main.rs").write_text('fn main() { println!("{}", file!()); }\n', encoding="utf-8")
    options = environ["CARGO_ENCODED_RUSTFLAGS"].split("\x1f")
    subprocess.run(["rustc", *options, root / "main.rs", "-o", program], check=True)
    said = subprocess.run([program], capture_output=True, text=True, check=True).stdout
    assert said == "/program/main.rs\n"

    text = "#include <stdio.h>\nint main(void) { return puts(__FILE__) < 0; }\n"
    (libraries / "main.c").write_text(text, encoding="utf-8")
    # The `cc` crate cuts the options at each space, unless it is told to read them like a shell.
    assert environ["CC_SHELL_ESCAPED_FLAGS"] == "1"
    options = shlex.split(environ["CFLAGS"])
    subprocess.run(["/usr/bin/cc", *options, libraries / "main.c", "-o", program], check=True)
    said = subprocess.run([program], capture_output=True, text=True, check=True).stdout
    assert said == "/cargo/main.c\n"


def test_a_program_is_the_same_wherever_it_was_built(tmp_path: Path) -> None:
    """A library in C that is always compiled with notes for a debugger, as `ring` is, brings the
    name of its folder to the linker. The notes go, and the number of the program was made of them.
    """
    made = []
    for name in ("a", "another folder with a longer name"):
        root = tmp_path / name
        root.mkdir()
        given = {"HOME": str(tmp_path), "CARGO_HOME": "", "RUSTUP_HOME": ""}
        environ = without_folders(other_names(root, root / "target", given), given)
        (root / "one.c").write_text("int one(void) { return 1; }\n", encoding="utf-8")
        text = 'extern "C" { fn one() -> i32; }\nfn main() { println!("{}", unsafe { one() }); }\n'
        (root / "main.rs").write_text(text, encoding="utf-8")
        c_flags = shlex.split(environ["CFLAGS"])
        source, built = str(root / "one.c"), str(root / "one.o")
        subprocess.run(["/usr/bin/cc", *c_flags, "-g", "-c", source, "-o", built], check=True)
        rust_flags = [*environ["CARGO_ENCODED_RUSTFLAGS"].split("\x1f"), "-Cstrip=symbols"]
        linked = ["rustc", *rust_flags, f"-Clink-arg={built}", str(root / "main.rs")]
        subprocess.run([*linked, "-o", str(root / "program")], check=True)
        said = subprocess.run([root / "program"], capture_output=True, text=True, check=True)
        assert said.stdout == "1\n"
        made.append((root / "program").read_bytes())
    assert made[0] == made[1]
