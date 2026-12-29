"""Our own tests of what a mistake took away are asked after the merge, and only then. The crate
here is a small one, the programs of Rust are the real ones."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_eval.core.room import NAMED
from harness_experiments.core.checkout import commit
from harness_experiments.core.held import ask_held_back
from harness_experiments.errors import ExperimentError
from tests.harness_eval.core.core_support import shared_cache

CRATE = "crates/calm"
SOURCE = f"{CRATE}/src/lib.rs"
HELD = (f"{CRATE}/tests/adds.rs", f"{CRATE}/tests/hides.rs")
MANIFEST = '[package]\nname = "calm"\nversion = "0.1.0"\nedition = "2024"\n'
LOCK = 'version = 4\n\n[[package]]\nname = "calm"\nversion = "0.1.0"\n'
GOOD = "pub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n"
ADDS = (
    "#[test]\nfn two_and_two() {\n    assert_eq!(calm::add(2, 2), 4);\n}\n\n"
    "#[test]\nfn nothing_is_added() {\n    assert_eq!(calm::add(3, 0), 3);\n}\n"
)
HIDES = "#[test]\nfn less_than_nothing() {\n    assert_eq!(calm::add(-1, 1), 0);\n}\n"


def merged(place: Path, source: str, **more: str) -> Path:
    """A copy of a program with its three commits: as it was, with the mistake, and with what a
    person has merged."""
    (place / ".cache").mkdir(parents=True)
    # The libraries of this checkout, as the copy of a story has them.
    (place / ".cache/cargo").symlink_to(shared_cache() / "cargo")
    Git(place, **NAMED).ask("init", "-q", "-b", "main")
    was = {"Cargo.toml": '[workspace]\nmembers = ["crates/calm"]\nresolver = "3"\n',
           "Cargo.lock": LOCK, f"{CRATE}/Cargo.toml": MANIFEST, SOURCE: GOOD,
           HELD[0]: ADDS, HELD[1]: HIDES} | more  # fmt: skip
    lay(place, was)
    commit(place, "The program as it was")
    for path in (SOURCE, *HELD):
        (place / path).unlink()
    commit(place, "The mistake")
    lay(place, {SOURCE: source})
    commit(place, "The repair")
    return place


def lay(place: Path, files: dict[str, str]) -> None:
    for path, text in files.items():
        (place / path).parent.mkdir(parents=True, exist_ok=True)
        (place / path).write_text(text, encoding="utf-8")


def test_every_test_of_ours_is_asked_and_none_stays_in_the_program(tmp_path: Path) -> None:
    root = merged(tmp_path / "program", GOOD)
    said = ask_held_back(root, HELD)
    assert said == {
        "files": list(HELD), "written": 3, "all": 3, "passed": 3, "failed": [], "why": "",
        "ok": True,
    }  # fmt: skip
    assert Git(root).ask("status", "--porcelain", "--", "crates") == b""


def test_a_program_that_does_less_than_before_is_not_whole(tmp_path: Path) -> None:
    root = merged(tmp_path / "less", "pub fn add(a: i32, _: i32) -> i32 {\n    a\n}\n")
    said = ask_held_back(root, HELD)
    assert (said["ok"], said["passed"], said["all"]) == (False, 1, 3)
    assert said["failed"] == ["less_than_nothing", "two_and_two"]
    assert not any((root / path).exists() for path in HELD)
    # One that does not even build with them has passed none.
    lay(root, {SOURCE: "pub fn plus() {}\n"})
    said = ask_held_back(root, HELD)
    assert (said["ok"], said["all"], said["failed"]) == (False, 0, [])
    assert "cannot find function `add`" in said["why"]


def test_a_test_of_ours_that_nobody_runs_has_shown_nothing(tmp_path: Path) -> None:
    left_out = HIDES.replace("#[test]\n", "#[test]\n#[ignore]\n")
    root = merged(tmp_path / "ignored", GOOD, **{HELD[1]: left_out})
    said = ask_held_back(root, HELD)
    assert (said["ok"], said["passed"], said["all"], said["why"]) == (False, 2, 3, "")
    # One of the files has its tests behind something that is never switched on.
    hidden = f'#![cfg(feature = "never")]\n{HIDES}'
    root = merged(tmp_path / "hidden", GOOD, **{HELD[1]: hidden})
    said = ask_held_back(root, HELD)
    assert (said["ok"], said["passed"], said["written"]) == (False, 2, 3)


def test_refuses_tests_that_the_author_can_have_seen(tmp_path: Path) -> None:
    root = merged(tmp_path / "seen", GOOD)
    lay(root, {HELD[0]: "// mine\n"})
    with pytest.raises(ExperimentError, match=r"the author has seen crates/calm/tests/adds\.rs"):
        ask_held_back(root, HELD)
    # What stands there is of somebody else, and stays.
    assert (root / HELD[0]).read_text(encoding="utf-8") == "// mine\n"
    with pytest.raises(ExperimentError, match="not the tests of one crate"):
        ask_held_back(root, (SOURCE,))
