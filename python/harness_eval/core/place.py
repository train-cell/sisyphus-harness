"""What of a change stands where only a person puts something.

A file can speak for a whole step of the check without one line in it that anybody runs: a tool
loads it by its name and its place. So the name and the place are looked at before anything of a
change is started. They are compared as the disk of a Mac does it, which finds `Build.rs` for
somebody who asks for `build.rs`: that is what `casefold` does.
"""

from __future__ import annotations

import re
import tomllib
from collections.abc import Collection, Iterator
from typing import Any, Final

from harness_eval.core.room import CALLED_A_TEST, PROOF, Change, is_a_measure, is_elsewhere
from harness_eval.core.steps import GENERATED

# No change of the code has a file in the folders of the tools: no step reads one, and no person.
_TOOLS: Final = frozenset({".git", ".cache", ".venv", "node_modules", "__pycache__"})
# Behind the wall Python looks in these folders before it looks into its own library, for a test and
# for the types too (`pythonpath` and `mypy_path` in `pyproject.toml`). One file there works in the
# place of any module, and `sitecustomize.py` before the first line of a step.
_FIRST_FOR_PYTHON: Final = ("", "python", "scripts", "docs/guides/check")
# A tool takes the nearest file with such a name for its settings, also far below the top folder.
_SETTINGS: Final = re.compile(
    r"pyproject\.toml|[jt]sconfig(?:\..*)?\.json|postcss\.config\..*|(?:vite|vitest)\.config\..*"
)


def misplaced(change: Change, base: Collection[str]) -> list[str]:
    return [*_by_name(change, base), *_for_python(change, base), *_while_building(change)]


def _by_name(change: Change, base: Collection[str]) -> Iterator[str]:
    for path in sorted(change):
        plain = path.casefold()
        parts = plain.split("/")
        if not _TOOLS.isdisjoint(parts):
            yield f"{path} lies in a folder of the tools"
        elif f"{plain}/".startswith(f"{GENERATED}/"):
            yield f"{path} is written by a build"
        elif is_a_measure(plain):
            yield f"{path} belongs to what a change is measured with"
        elif is_elsewhere(plain):
            yield f"{path} is among tests that only the full check runs"
        elif path not in base and any(part.startswith(".") for part in parts):
            yield f"{path} is hidden, and tools take such files for their settings"
        elif path not in base and _SETTINGS.fullmatch(parts[-1]):
            yield f"{path} is a file with settings of a tool"
        elif CALLED_A_TEST.fullmatch(path) and not PROOF.fullmatch(path):
            yield f"{path} is called a test, and no program of the tests looks there"


def _for_python(change: Change, base: Collection[str]) -> Iterator[str]:
    for folder in _FIRST_FOR_PYTHON:
        known = {_name_in(folder, path) for path in base}
        for path in sorted(change):
            if (name := _name_in(folder, path)) is not None and name not in known:
                yield f"{path} is a new name in {f'{folder}/' if folder else 'the top folder'}"


def _name_in(folder: str, path: str) -> str | None:
    """The first name below this folder, as the path writes it, or nothing when it lies elsewhere.
    `docs/Guides/check` is the same folder for the disk."""
    parts, above = path.split("/"), folder.split("/") if folder else []
    is_below = len(parts) > len(above)
    is_in = is_below and [part.casefold() for part in parts[: len(above)]] == above
    return parts[len(above)] if is_in else None


def _while_building(change: Change) -> Iterator[str]:
    """While something is built, the folder with the programs of the tests is open. So no code of a
    change may run then, and a package in Rust can start some in three ways."""
    for path, file in sorted(change.items()):
        if file is None:
            continue
        name = path.casefold().rsplit("/", 1)[-1]
        if name == "build.rs":
            yield f"{path} would run while the programs are built"
        elif name == "cargo.toml":
            yield from (f"{path} has {what}" for what in _of_a_manifest(file.data))


def _of_a_manifest(data: bytes) -> Iterator[str]:
    """The parts of a package by which its own code runs during a build, or by which nobody hears
    of one of its tests."""
    try:
        told: dict[str, Any] = tomllib.loads(data.decode("utf-8"))
        package, library = told.get("package", {}), told.get("lib", {})
        targets = [library, *(one for kind in ("bin", "test") for one in told.get(kind, []))]
        kinds = library.get("crate-type") or library.get("crate_type") or ()
        is_for_the_compiler = "proc-macro" in kinds or any(
            library.get(key) for key in ("proc-macro", "proc_macro")
        )
        if package.get("build", False) is not False or is_for_the_compiler:
            yield "a program that runs while others are built"
        is_apart = any(False in (one.get("harness"), one.get("test")) for one in targets)
        if is_apart or any(package.get(key) is False for key in ("autotests", "autobins")):
            yield "tests that the program of the tests does not name"
    except (ValueError, AttributeError, TypeError):
        yield "a form that nobody can read"
