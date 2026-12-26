"""The Rust programs of an app have a workspace and a lock file of their own (plan §14, §16.3). The
check looks at them as at the crates of the root, with the real cargo and small projects."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from harness_dev import steps
from harness_dev.packages import cargo_packages
from harness_dev.repo import CheckError
from harness_dev.rust_places import SYSTEMS, rust_places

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


def test_the_page_is_built_before_the_tests_of_an_app_open_it() -> None:
    """The window of the desktop app loads the built page. While `build-web` works, the folder of
    the page is empty, and in a fresh checkout it is not there at all."""
    needs = {step.name: step.needs for step in steps.STEPS}
    assert {"build-rust", "build-web"} <= set(needs["test-rust"])
