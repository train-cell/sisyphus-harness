"""Files of a change that a tool would load by their name or their place, before anybody has read
them or beside every wall."""

from __future__ import annotations

import tomllib

import pytest
from harness_eval.core.place import misplaced
from harness_eval.core.room import File
from tests.harness_eval.core.core_support import text
from tests.harness_protocol.client_support import REPO_ROOT

BASE = {
    "README.md": 0,
    ".gitignore": 0,
    "conftest.py": 0,
    "tsconfig.json": 0,
    "docs/PLAN.md": 0,
    "docs/guides/check/doc_check/__init__.py": 0,
    "docs/guides/check/run.py": 0,
    "evals/frozen/FROZEN.sha256": 0,
    "packages/context/src/share.ts": 0,
    "packaging/tests/test_archive.py": 0,
    "python/harness_memory/__init__.py": 0,
    "python/tests/harness_memory/test_a.py": 0,
    "scripts/harness_dev/check.py": 0,
    "crates/harness-edit/Cargo.toml": 0,
    "apps/desktop/src-tauri/tauri.conf.json": 0,
}


def why(path: str, file: File | None = None) -> list[str]:
    return misplaced({path: file or text("x")}, BASE)


@pytest.mark.parametrize(
    "path",
    [
        "packages/context/src/slots/half.ts",
        "packages/context/test/slots/half.test.ts",
        "packages/new/package.json",
        "python/harness_memory/halves.py",
        "python/tests/harness_memory/test_halves.py",
        "crates/harness-edit/src/half.rs",
        "crates/harness-edit/tests/half.rs",
        "docs/guides/HALF.md",
        "docs/guides/check/doc_check/halves.py",
        # Those that are there already may change, and other rules say who may do it.
        ".gitignore",
        "tsconfig.json",
    ],
)
def test_what_a_right_change_brings_has_its_place(path: str) -> None:
    assert why(path) == []


@pytest.mark.parametrize(
    ("path", "words"),
    [
        (".git/config", "lies in a folder of the tools"),
        ("packages/context/Node_Modules/a.js", "lies in a folder of the tools"),
        # Of these three it is not only the dot that is wrong: no person has a file there.
        (".cache/target/debug/build.log", "lies in a folder of the tools"),
        (".venv/bin/python", "lies in a folder of the tools"),
        ("python/harness_memory/__pycache__/a.pyc", "lies in a folder of the tools"),
        ("evals/frozen/tasks/a.toml", "what a change is measured with"),
        ("packages/context/.idea/a.ts", "is hidden"),
        ("packages/context/src/.gitignore", "is hidden"),
        (".postcssrc.cjs", "is hidden"),
        ("postcss.config.cjs", "settings of a tool"),
        ("packages/context/tsconfig.json", "settings of a tool"),
        ("packages/context/vitest.config.mts", "settings of a tool"),
        ("packages/context/vite.config.ts", "settings of a tool"),
        ("packages/context/jsconfig.json", "settings of a tool"),
        ("packages/context/tsconfig.test.json", "settings of a tool"),
        ("python/harness_memory/pyproject.toml", "settings of a tool"),
        ("packages/context/src/most.test.ts", "no program of the tests looks there"),
        # Only the full check runs these. A change could weaken one, and nobody here would say it.
        ("packaging/tests/test_archive.py", "is among tests that only the full check runs"),
        ("packaging/tests/conftest_archive.py", "is among tests that only the full check runs"),
        ("Packaging/Tests/test_new.py", "is among tests that only the full check runs"),
        ("docs/guides/check/tests/test_words.py", "is among tests that only the full check runs"),
        ("apps/desktop/core/tests/lock.rs", "is among tests that only the full check runs"),
        ("python/sitecustomize.py", "is a new name in python/"),
        ("python/json/__init__.py", "is a new name in python/"),
        ("json.py", "is a new name in the top folder"),
        ("docs/guides/check/yaml.py", "is a new name in docs/guides/check/"),
        ("docs/guides/check/pydantic/__init__.py", "is a new name in docs/guides/check/"),
        ("docs/Guides/Check/yaml.py", "is a new name in docs/guides/check/"),
        ("crates/harness-edit/build.rs", "would run while the programs are built"),
        # This disk takes a small letter for its capital, and `ſ` for an s. So do the tools here.
        ("crates/harness-edit/Build.rs", "would run while the programs are built"),
        ("crates/harness-edit/build.r\u017f", "would run while the programs are built"),
        ("evals/Frozen/tasks/a.toml", "what a change is measured with"),
        ("packages/context/Node_Modules/.bin/a", "lies in a folder of the tools"),
        ("packages/context/Vitest.config.ts", "settings of a tool"),
        ("packages/context/PostCSS.config.cjs", "settings of a tool"),
        ("packages/context/TSConfig.json", "settings of a tool"),
        ("python/harness_memory/PyProject.toml", "settings of a tool"),
        ("apps/desktop/src-tauri/gen/schemas/capabilities.json", "is written by a build"),
        ("apps/desktop/src-tauri/GEN/a.rs", "is written by a build"),
        ("apps/desktop/src-tauri/gen", "is written by a build"),
    ],
)
def test_never_a_file_that_a_tool_loads_by_its_place(path: str, words: str) -> None:
    # A new name in the top folder is one reason more.
    said = why(path)
    assert all(one.startswith(path) for one in said)
    assert any(words in one for one in said)
    # A change may take such a file away, but no test that nobody here asks.
    if path.startswith("crates/"):
        assert misplaced({path: None}, BASE) == []
    if "only the full check" in words:
        assert misplaced({path: None}, BASE) == said


def test_never_a_new_name_where_the_tests_or_the_types_look_first() -> None:
    """A library of that name would come out of the change, in every old test too. The settings say
    where that is, and a folder more in them is one more here."""
    told = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))["tool"]
    folders = {*told["pytest"]["ini_options"]["pythonpath"], *told["mypy"]["mypy_path"]}
    assert "python" in folders
    for folder in folders:
        assert why(f"{folder}/yaml.py") == [f"{folder}/yaml.py is a new name in {folder}/"]


PACKAGE = '[package]\nname = "harness-edit"\n'


@pytest.mark.parametrize(
    ("manifest", "words"),
    [
        ('build = "src/make.rs"\n', "a program that runs while others are built"),
        ("\n[lib]\nproc-macro = true\n", "a program that runs while others are built"),
        ('\n[lib]\ncrate-type = ["proc-macro"]\n', "a program that runs while others are built"),
        ("autotests = false\n", "tests that the program of the tests does not name"),
        ("\n[lib]\ntest = false\n", "tests that the program of the tests does not name"),
        (
            '\n[[test]]\nname = "edits"\nharness = false\n',
            "tests that the program of the tests does not name",
        ),
        ("\n[package\n", "a form that nobody can read"),
        ("\n[[lib]]\n", "a form that nobody can read"),
    ],
)
def test_never_a_package_whose_code_runs_while_it_is_built(manifest: str, words: str) -> None:
    for name in ("Cargo.toml", "cargo.toml", "CARGO.TOML"):
        path = f"crates/harness-edit/{name}"
        assert why(path, text(PACKAGE + manifest)) == [f"{path} has {words}"]


def test_a_package_may_take_another_library() -> None:
    text_of = f'{PACKAGE}build = false\n\n[dependencies]\nserde = "1"\n\n[[bin]]\nname = "a"\n'
    assert why("crates/harness-edit/Cargo.toml", text(text_of)) == []
