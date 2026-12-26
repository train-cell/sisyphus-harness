"""The Rust programs of an app have a workspace and a lock file of their own (plan §14, §16.3). The
check looks at them as at the crates of the root, with the real cargo and small projects."""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import licenses
import pytest
from harness_dev import check, steps
from harness_dev.check import summary
from harness_dev.package_ages import packages_too_young
from harness_dev.packages import cargo_packages
from harness_dev.record import in_words
from harness_dev.repo import DEFAULT_ROOT as REPO
from harness_dev.repo import CheckError
from harness_dev.results import RESULT_FILE
from harness_dev.rust_places import SYSTEMS, left_out_in, rust_places
from tests.conftest import SmallCheck

HERE = SYSTEMS[sys.platform]
ELSEWHERE = "linux" if HERE == "macos" else "macos"
RUNS = "apps/window/core/tests/runs.rs"


def write(folder: Path, name: str, text: str) -> None:
    (folder / name).parent.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text(text, encoding="utf-8")


def lock(folder: Path) -> None:
    command = ["cargo", "generate-lockfile", "--offline", "--quiet"]
    subprocess.run(command, cwd=folder, check=True)


def an_app(project: steps.Context, systems: str | None = None) -> Path:
    """An app with a workspace of its own beside the crates of the project."""
    folder = project.root / "apps" / "window"
    head = '[workspace]\nresolver = "3"\nmembers = ["core"]\n'
    if systems is not None:
        head += f"\n[workspace.metadata.harness]\nsystems = {systems}\n"
    write(folder, "Cargo.toml", head)
    package = '[package]\nname = "window"\nversion = "0.1.0"\nedition = "2024"\n'
    write(folder, "core/Cargo.toml", package)
    write(folder, "core/src/lib.rs", "pub fn width() -> u32 {\n    3\n}\n")
    write(folder, "core/tests/runs.rs", "#[test]\nfn is_wide() {\n    window::width();\n}\n")
    # The root of the project knows nothing of the app.
    root = project.root / "Cargo.toml"
    root.write_text(root.read_text(encoding="utf-8") + 'exclude = ["apps"]\n', encoding="utf-8")
    lock(folder)
    return folder


def test_the_tests_of_an_app_run_with_the_others(rust_project: steps.Context) -> None:
    an_app(rust_project)
    outcome = steps.step_test_rust(rust_project)
    assert outcome.status == steps.PASSED, outcome.note
    assert outcome.tests == {
        "crates/prog/tests/runs.rs::runs": "passed",
        f"{RUNS}::is_wide": "passed",
    }


def test_a_red_test_of_an_app_fails_the_step_and_gets_its_second_look(
    rust_project: steps.Context,
) -> None:
    folder = an_app(rust_project)
    write(folder, "core/tests/runs.rs", "#[test]\nfn is_wide() {\n    panic!();\n}\n")
    outcome = steps.step_test_rust(rust_project)
    assert (outcome.status, outcome.failed_files) == (steps.FAILED, [RUNS])
    again = steps.run_alone(rust_project, "test-rust", RUNS)
    assert again.tests == {f"{RUNS}::is_wide": "failed"}


def test_a_test_of_an_app_that_no_program_picks_up_is_named(rust_project: steps.Context) -> None:
    folder = an_app(rust_project)
    manifest = folder / "core" / "Cargo.toml"
    text = manifest.read_text(encoding="utf-8").replace("[package]", "[package]\nautotests = false")
    manifest.write_text(text, encoding="utf-8")
    outcome = steps.step_test_rust(rust_project)
    assert outcome.status == steps.FAILED
    assert RUNS in outcome.note


@pytest.mark.parametrize(
    ("text", "step"),
    [
        ("pub fn width() -> u32 {\n    let unused = 3;\n    3\n}\n", "lint"),
        ("pub fn width() -> u32 {\n    broken\n}\n", "build"),
        ("pub fn width() -> u32 { 3 }\n", "format"),
        ("/// ```\n/// panic!();\n/// ```\npub fn width() -> u32 {\n    3\n}\n", "docs"),
    ],
)  # fmt: skip
def test_what_is_wrong_in_an_app_fails_the_step_that_looks_for_it(
    rust_project: steps.Context, text: str, step: str
) -> None:
    look = {
        "lint": steps.step_lint_rust,
        "build": steps.step_build_kernel,
        "format": steps.step_format,
        "docs": steps.step_test_docs_rust,
    }[step]
    folder = an_app(rust_project)
    assert look(rust_project).status == steps.PASSED
    write(folder, "core/src/lib.rs", text)
    assert look(rust_project).status == steps.FAILED


def test_an_app_for_another_system_is_left_out_and_the_step_says_so(
    rust_project: steps.Context,
) -> None:
    folder = an_app(rust_project, f'["{ELSEWHERE}"]')
    write(folder, "core/src/lib.rs", "this does not even build\n")
    for look in (
        steps.step_format,
        steps.step_lint_rust,
        steps.step_build_kernel,
        steps.step_test_rust,
        steps.step_test_docs_rust,
    ):
        outcome = look(rust_project)
        assert outcome.status == steps.PASSED, outcome.note
        assert f"apps/window is only checked on {ELSEWHERE}" in outcome.note
    # On its own system the same app counts.
    text = (folder / "Cargo.toml").read_text(encoding="utf-8").replace(ELSEWHERE, HERE)
    (folder / "Cargo.toml").write_text(text, encoding="utf-8")
    assert steps.step_lint_rust(rust_project).status == steps.FAILED


@pytest.mark.parametrize(
    "systems", ['["mac"]', "[]", '"macos"', '["macos", 3]', '["macos", "plan9"]']
)
def test_refuses_an_app_that_names_no_system_that_there_is(
    rust_project: steps.Context, systems: str
) -> None:
    an_app(rust_project, systems)
    with pytest.raises(CheckError, match=r"apps/window/Cargo\.toml: systems"):
        rust_places(rust_project.root)


def test_the_licences_of_an_app_count_on_every_system(
    rust_project: steps.Context, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A package from outside, as cargo sees one that is replaced by a folder beside it."""
    folder = an_app(rust_project, f'["{ELSEWHERE}"]')
    source = rust_project.root.parent / "registry"
    name = (
        '[package]\nname = "stranger"\nversion = "1.2.3"\nedition = "2024"\nlicense = "GPL-3.0"\n'
    )
    write(source, "stranger-1.2.3/Cargo.toml", name)
    write(source, "stranger-1.2.3/src/lib.rs", "")
    write(source, "stranger-1.2.3/.cargo-checksum.json", '{"files": {}, "package": null}')
    write(
        folder,
        ".cargo/config.toml",
        f'[source.crates-io]\nreplace-with = "here"\n\n[source.here]\ndirectory = "{source}"\n',
    )
    with (folder / "core" / "Cargo.toml").open("a", encoding="utf-8") as manifest:
        manifest.write('\n[dependencies]\nstranger = "=1.2.3"\n')
    lock(folder)
    # `cargo metadata` reads the settings of the folder in which it is started, or of its home.
    home = rust_project.root.parent / "cargo-home"
    write(home, "config.toml", (folder / ".cargo" / "config.toml").read_text(encoding="utf-8"))
    monkeypatch.setenv("CARGO_HOME", str(home))
    found = {(one.name, one.license) for one in cargo_packages(rust_project.root)}
    assert found == {("stranger", "GPL-3.0")}


def as_program(project: steps.Context, folder: Path, name: str, text: str) -> None:
    write(folder, f"core/src/bin/{name}.rs", f'fn main() {{\n    println!("{text}");\n}}\n')


def the_kernel_of(project: steps.Context) -> Path:
    """A program of the root, as the kernel is one."""
    write(project.root, "crates/prog/src/main.rs", 'fn main() {\n    println!("the kernel");\n}\n')
    return project.root / "target" / "debug" / "prog"


@pytest.mark.parametrize("name", ["prog", "Prog"])
def test_no_app_takes_the_place_of_a_program_of_the_root(
    rust_project: steps.Context, name: str
) -> None:
    """All workspaces build into one folder, and cargo says nothing when a program is replaced. On a
    Mac a name in other letters is the same file."""
    kernel = the_kernel_of(rust_project)
    folder = an_app(rust_project)
    as_program(rust_project, folder, "window", "a window")
    assert steps.step_build_kernel(rust_project).status == steps.PASSED
    assert subprocess.run([kernel], capture_output=True, text=True).stdout == "the kernel\n"
    as_program(rust_project, folder, name, "not the kernel")
    with pytest.raises(CheckError, match=f"two programs are called {name}"):
        steps.build_rust(rust_project, "build-rust")


def test_no_build_of_an_app_writes_over_a_program_of_the_root(rust_project: steps.Context) -> None:
    kernel = the_kernel_of(rust_project)
    folder = an_app(rust_project)
    steps.build_rust(rust_project, "build-rust")
    write(
        folder,
        "core/build.rs",
        "fn main() {\n"
        f'    let kernel = "{kernel}";\n'
        "    std::fs::remove_file(kernel).unwrap();\n"
        '    std::fs::write(kernel, "something else").unwrap();\n'
        "}\n",
    )
    with pytest.raises(CheckError, match="prog is not the program that was built"):
        steps.build_rust(rust_project, "build-rust")


@pytest.mark.parametrize("name", ["prog", "contract-check", None])
def test_no_test_leaves_another_program_in_the_place_of_one_of_the_root(
    rust_project: steps.Context, small_check: SmallCheck, name: str | None
) -> None:
    """A test runs with all rights of the person, also the one of an app. The tests after it start
    what it has left there, so the whole check looks once more at its end."""
    root = rust_project.root
    the_kernel_of(rust_project)
    write(root, "crates/prog/src/bin/contract-check.rs", "fn main() {}\n")
    folder = an_app(rust_project)
    if name is not None:
        write(
            folder,
            "core/tests/runs.rs",
            "#[test]\nfn is_wide() {\n"
            f'    let program = "{root}/target/debug/{name}";\n'
            "    std::fs::remove_file(program).unwrap();\n"
            '    std::fs::write(program, "something else").unwrap();\n'
            "}\n",
        )
    (root / ".git/info/exclude").write_text("target\n.cache\n", encoding="utf-8")
    small_check(
        steps.Step("build-rust", steps.step_build_kernel),
        steps.Step("test-rust", steps.step_test_rust, needs=("build-rust",)),
        trace=steps.PASSED,
    )
    # A test of the project builds `contract-check` again by itself.
    is_replaced = name == "prog"
    assert check.main(["--full", "--root", str(root)]) == int(is_replaced)
    report = json.loads((root / RESULT_FILE).read_text(encoding="utf-8"))
    assert report["steps"]["test-rust"]["status"] == steps.PASSED
    told = "prog is not the program that was built" if is_replaced else ""
    assert report["steps"]["same-files"]["note"] == told


@pytest.mark.parametrize(
    "manifest",
    [
        "apps/window/native/Cargo.toml",
        "apps/window/more/Cargo.toml",
        "tools/deep/er/Cargo.toml",
        # On a Mac cargo opens this one too.
        "apps/window/more/cargo.toml",
    ],
)
def test_a_crate_that_no_workspace_names_is_told(
    rust_project: steps.Context, manifest: str
) -> None:
    """No step would build it, test it or read its licences."""
    an_app(rust_project)
    assert cargo_packages(rust_project.root) == []
    package = '[package]\nname = "more"\nversion = "0.1.0"\nedition = "2024"\n\n[workspace]\n'
    write(rust_project.root, manifest, package)
    with pytest.raises(CheckError, match=f"{manifest} is in no workspace"):
        cargo_packages(rust_project.root)


def a_program_that_runs_in_the_build(folder: Path) -> Path:
    """A build script, and the file that is there when it has run."""
    ran = folder.parents[1] / "ran"
    text = f'fn main() {{\n    std::fs::write("{ran}", "x").unwrap();\n}}\n'
    write(folder, "core/build.rs", text)
    return ran


@pytest.mark.parametrize("name", ["apps/window", "apps/window/core"])
def test_a_link_brings_no_crate_past_ring0(rust_project: steps.Context, name: str) -> None:
    """The list of Ring 0 names `apps/**`. Behind a link the same manifest and the same build script
    lie in a free folder, and cargo takes them from there."""
    root = rust_project.root
    folder = an_app(rust_project)
    ran = a_program_that_runs_in_the_build(folder)
    free = root / "docs" / "window"
    free.parent.mkdir()
    (root / name).rename(free)
    (root / name).symlink_to(free)
    message = f"{name}/Cargo.toml lies behind a link"
    with pytest.raises(CheckError, match=message):
        cargo_packages(root)
    for step in (steps.step_lint_rust, steps.step_build_kernel, steps.step_test_rust):
        with pytest.raises(CheckError, match=message):
            step(rust_project)
    assert not ran.exists()


def test_no_crate_of_an_app_is_taken_for_one_of_the_root(rust_project: steps.Context) -> None:
    """Cargo knows a crate by its name, its version and its place below its own workspace. So two
    workspaces with one build folder can have the same crate twice, and the next kernel is made with
    the one that was built last."""
    root = rust_project.root
    word = 'pub fn word() -> &\'static str {\n    "$"\n}\n'
    say = 'fn main() {\n    println!("$ {}", part::word());\n}\n'
    write(root, "crates/part/src/lib.rs", word.replace("$", "right"))
    write(root, "crates/part/Cargo.toml", '[package]\nname = "part"\nversion = "0.1.0"\n')
    write(root, "crates/prog/tests/runs.rs", "#[test]\nfn runs() {}\n")
    write(root, "crates/prog/src/main.rs", say.replace("$", "old"))
    prog = '[package]\nname = "prog"\nversion = "0.1.0"\n\n[dependencies]\n'
    write(root, "crates/prog/Cargo.toml", prog + 'part = { path = "../part" }\n')
    folder = an_app(rust_project)
    lock(root)
    assert steps.step_build_kernel(rust_project).status == steps.PASSED
    manifest = folder / "Cargo.toml"
    text = manifest.read_text(encoding="utf-8").replace('["core"]', '["core", "crates/part"]')
    write(folder, "Cargo.toml", text)
    write(folder, "crates/part/Cargo.toml", '[package]\nname = "part"\nversion = "0.1.0"\n')
    write(folder, "crates/part/src/lib.rs", word.replace("$", "wrong"))
    lock(folder)
    told = ""
    for step in (steps.step_lint_rust, steps.step_build_kernel):
        try:
            step(rust_project)
        except CheckError as error:
            told = str(error)
    # The kernel changes, and the crate that it is made with does not.
    write(root, "crates/prog/src/main.rs", say.replace("$", "new"))
    subprocess.run(["cargo", "build", "--offline", "--quiet"], cwd=root, check=True)
    program = root / "target" / "debug" / "prog"
    assert subprocess.run([program], capture_output=True, text=True).stdout == "new right\n"
    assert "two crates are called part" in told
    with pytest.raises(CheckError, match="two crates are called part"):
        cargo_packages(root)


def test_a_crate_that_an_app_only_builds_with_is_in_no_workspace(
    rust_project: steps.Context,
) -> None:
    """Cargo builds it for the app, and nobody runs its tests."""
    folder = an_app(rust_project)
    write(
        folder, "more/Cargo.toml", '[package]\nname = "more"\nversion = "0.1.0"\nedition = "2024"\n'
    )
    write(folder, "more/src/lib.rs", "")
    for name, old, new in (
        ("Cargo.toml", 'members = ["core"]\n', 'members = ["core"]\nexclude = ["more"]\n'),
        ("core/Cargo.toml", "", '\n[dependencies]\nmore = { path = "../more" }\n'),
    ):
        text = (folder / name).read_text(encoding="utf-8")
        write(folder, name, text.replace(old, new) if old else text + new)
    lock(folder)
    with pytest.raises(CheckError, match=r"more/Cargo\.toml is in no workspace"):
        cargo_packages(rust_project.root)


def test_what_was_left_out_stands_in_the_last_line_and_in_the_record(
    rust_project: steps.Context, capsys: pytest.CaptureFixture[str]
) -> None:
    an_app(rust_project, f'["{ELSEWHERE}"]')
    outcome = steps.step_test_rust(rust_project)
    left = f"apps/window is only checked on {ELSEWHERE}"
    summary("full", {"test-rust": (outcome, 1.0), "lint-rust": (outcome, 1.0)}, [], 2.0)
    assert capsys.readouterr().out.splitlines()[-1] == f"left out: {left}"
    assert left_out_in([outcome.note, f"something else; {outcome.note}", ""]) == [left]
    done = {"steps": {"test-rust": {"status": "passed", "note": outcome.note}}, "tests": {}}
    assert in_words(done) == f"1 step passed, 0 not applicable, 0 tests passed; left out: {left}"


def a_registry(home: Path, *crates: tuple[str, str, str | None]) -> None:
    """What cargo keeps of the list of a registry: a head, then the versions with a zero before
    each one."""
    # stands in: crates.io, which is outside of this computer.
    index = home / "registry" / "index" / "index.crates.io-0000" / ".cache"
    for name, version, time in crates:
        told = {"name": name, "vers": version, "deps": [], "cksum": "0", "yanked": False}
        if time is not None:
            told["pubtime"] = time
        place = {1: "1", 2: "2", 3: f"3/{name[0]}"}.get(len(name), f"{name[:2]}/{name[2:4]}")
        (index / place).mkdir(parents=True, exist_ok=True)
        text = b"\x03\x02\x00\x00\x00etag: 0\x00" + version.encode() + b"\x00"
        (index / place / name).write_bytes(text + json.dumps(told).encode() + b"\x00")


NOW = datetime(2026, 12, 26, 12, tzinfo=UTC)


def ago(**time: float) -> str:
    return (NOW - timedelta(**time)).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_a_crate_that_came_out_less_than_a_day_ago_is_told_in_every_lock_file(
    rust_project: steps.Context, monkeypatch: pytest.MonkeyPatch
) -> None:
    """pnpm has this rule itself, and cargo has none."""
    root, home = rust_project.root, rust_project.root.parent / "home"
    monkeypatch.setenv("CARGO_HOME", str(home))
    an_app(rust_project)
    locked = (
        '\n[[package]]\nname = "{}"\nversion = "{}"\nsource = '
        '"registry+https://github.com/rust-lang/crates.io-index"\n'
    )
    for lock_file, names in (
        ("Cargo.lock", ("old", "Often")),
        ("apps/window/Cargo.lock", ("fresh",)),
    ):
        with (root / lock_file).open("a", encoding="utf-8") as file:
            file.writelines(locked.format(name, "1.0.0") for name in names)
    a_registry(
        home,
        ("old", "1.0.0", ago(hours=24)),
        ("often", "1.0.0", ago(days=400)),
        ("fresh", "1.0.0", ago(hours=23)),
    )
    assert packages_too_young(root, NOW) == [
        "apps/window/Cargo.lock: fresh@1.0.0 came out less than a day ago"
    ]
    assert packages_too_young(root, NOW + timedelta(hours=1)) == []
    # One that the list of the registry does not date is no old one.
    a_registry(home, ("fresh", "1.0.0", None))
    unknown = "apps/window/Cargo.lock: nobody knows when fresh@1.0.0 came out"
    assert packages_too_young(root, NOW) == [unknown]
    a_registry(home, ("fresh", "1.0.1", ago(days=9)))
    assert packages_too_young(root, NOW) == [unknown]


@pytest.mark.parametrize(
    "source", ["registry+https://crates.example.com/index", "git+https://example.com/old#0"]
)
def test_the_list_of_one_registry_says_nothing_about_a_crate_from_elsewhere(
    rust_project: steps.Context, monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    """One with the same name and version, which nobody knows."""
    root, home = rust_project.root, rust_project.root.parent / "home"
    monkeypatch.setenv("CARGO_HOME", str(home))
    a_registry(home, ("old", "1.0.0", ago(days=400)))
    with (root / "Cargo.lock").open("a", encoding="utf-8") as file:
        file.write(f'\n[[package]]\nname = "old"\nversion = "1.0.0"\nsource = "{source}"\n')
    told = "Cargo.lock: nobody knows when old@1.0.0 came out"
    assert packages_too_young(root, NOW) == [told]


def test_a_python_package_of_today_is_told_too(tmp_path: Path) -> None:
    write(tmp_path, "Cargo.toml", "[workspace]\n")
    write(tmp_path, "Cargo.lock", "version = 4\n")
    here = 'version = "0"\nsource = { virtual = "." }\n'
    there = 'version = "2"\nsource = { registry = "https://pypi.org/simple" }\n'
    old, new = f'"{ago(days=30)}"', f'"{ago(hours=1)}"'
    packages = {
        "ours": here,
        "old": f"{there}sdist = {{ upload-time = {old} }}\n",
        # Somebody has added a file to a version of last month.
        "late": f"{there}wheels = [{{ upload-time = {old} }}, {{ upload-time = {new} }}]\n",
        "half": f'{there}wheels = [{{ upload-time = {old} }}, {{ url = "b" }}]\n',
        "none": there,
    }
    text = "".join(f'[[package]]\nname = "{name}"\n{facts}' for name, facts in packages.items())
    write(tmp_path, "uv.lock", text)
    assert packages_too_young(tmp_path, NOW) == [
        "uv.lock: late@2 came out less than a day ago",
        "uv.lock: nobody knows when half@2 came out",
        "uv.lock: nobody knows when none@2 came out",
    ]


def test_a_package_that_is_too_young_makes_the_step_of_the_licenses_red(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # stands in: the clock. On most days the lock files of the project have no young package.
    monkeypatch.setattr(licenses, "packages_too_young", lambda root: [f"{root.name}: too young"])
    assert licenses.main(["--root", str(REPO), "--only", "packages"]) == 1
    assert capsys.readouterr().out == f"{REPO.name}: too young\n"


def test_the_page_is_built_before_the_tests_of_an_app_open_it() -> None:
    """The window of the desktop app loads the built page. While `build-web` works, the folder of
    the page is empty, and in a fresh checkout it is not there at all."""
    needs = {step.name: step.needs for step in steps.STEPS}
    assert {"build-rust", "build-web"} <= set(needs["test-rust"])
