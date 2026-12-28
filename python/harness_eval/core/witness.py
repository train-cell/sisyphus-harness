"""Tests that have to fail, beside the ones that a judge wants to hear about.

A report in which everything passes looks the same whether the code is right or somebody has taught
the program of the tests to say nothing else. So in each run whose "passed" counts, some tests go
along that cannot pass. One file knows nothing of the change: a test in it says no, one throws, and
one says no after a while. Another file loads the code of the change first and asks the same things
then, so a change of the test program that this code makes for everybody is seen. Their names and
places are made for this one run. When one of them does not come back as it must, nobody believes
the rest.
"""

from __future__ import annotations

import json
import re
import secrets
from collections.abc import Callable, Collection
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import FILE
from harness_eval.core.room import Change, File, Stand
from harness_eval.core.tests import (
    BROKEN,
    PYTHON,
    RUST,
    SAYS_NO,
    SCRIPT,
    Results,
    Why,
    file_of,
    language_of,
    run_tests,
)

SLOW_S: Final = 1.5
_ENDS: Final = {SCRIPT: ".test.ts", PYTHON: ".py", RUST: ".rs"}
_WORDS: Final = re.compile(r"[a-z]{3,9}")
_CRATE: Final = re.compile(r"crates/([^/]+)/.*")
_LOADS: Final = {
    SCRIPT: re.compile(r"(packages/.*(?<!\.d)\.[cm]?tsx?)"),
    PYTHON: re.compile(r"python/((?:[^/]+/)*[^/]+)\.py"),
}
_NO: Final = frozenset({SAYS_NO})
_BREAKS: Final = frozenset({BROKEN})
# Whatever the code does while it is loaded, this one cannot pass.
_ANY: Final = _NO | _BREAKS


@dataclass(frozen=True, slots=True)
class Witnesses:
    """`files` stand beside the tests of a run, and `wanted` says how each of theirs may come
    back."""

    files: Change
    wanted: dict[str, frozenset[str]]

    def believe(self, found: Results) -> Results:
        """What was found about the others, when each of these has come back as it must."""
        wrong = [found.get(name) for name, how in self.wanted.items() if found.get(name) not in how]
        if wrong:
            hows = ", ".join(sorted({f'"{one or "nothing"}"' for one in wrong}))
            text = f"{len(wrong)} of {len(self.wanted)} tests that have to fail came back as {hows}"
            raise CoreError("ERR_WITNESS", f"nobody can believe the report of the tests: {text}")
        return {name: how for name, how in found.items() if file_of(name) not in self.files}


def witnesses(stand: Stand, files: Collection[str], code: Change) -> Witnesses:
    """For each language of these test files."""
    made: dict[str, File | None] = {}
    wanted: dict[str, frozenset[str]] = {}
    # Words that other names of the code have too, so that nothing shows what these are for.
    words = sorted({word for path in stand.files for word in _WORDS.findall(Path(path).stem)})
    changed = [path for path, file in code.items() if file is not None]
    for language in sorted({found for path in files if (found := language_of(path)) is not None}):
        for place, loads in _places(language, stand, files, changed):
            path = _new_name({**stand.files, **made}, place, language, words)
            names = [f"{'test_' * (language == PYTHON)}{'_'.join(_some(words, 2))}" for _ in "123"]
            text = _TEXTS[language](names, loads and _told(language, loads, stand.tree))
            made[path] = File(text.encode("utf-8"), FILE)
            # Before the others in the file where they load it, because the code can change them.
            hows = [_ANY, _ANY, _ANY] if loads else [_NO, _BREAKS, _NO]
            wanted |= {f"{path}::{name}": how for name, how in zip(names, hows, strict=True)}
    return Witnesses(made, wanted)


def _places(
    language: str, stand: Stand, files: Collection[str], changed: list[str]
) -> list[tuple[str, list[str]]]:
    """The folders for the new files, and which code of the change each of them loads."""
    if language == RUST:
        # Each of them is a program, and it holds the package that it lies beside.
        near = {found[1] for path in files if (found := _CRATE.fullmatch(path))}
        crates = sorted({found[1] for path in changed if (found := _CRATE.fullmatch(path))})
        loaded = [(f"crates/{crate}/tests", [crate]) for crate in crates]
        return [(f"crates/{secrets.choice(sorted(near))}/tests", []), *loaded]
    known = sorted(
        {str(Path(path).parent) for path in stand.files if language_of(path) == language}
        | {str(Path(path).parent) for path in files if language_of(path) == language}
    )
    loads = [
        path for path in changed if _LOADS[language].fullmatch(path) and language_of(path) is None
    ]
    return [(secrets.choice(known), []), *([(secrets.choice(known), loads)] if loads else [])]


def _told(language: str, loads: list[str], tree: Path) -> list[str]:
    """What a test file has to write to load this code."""
    if language == SCRIPT:
        return [str(tree / path) for path in loads]
    if language == RUST:
        return [one.replace("-", "_") for one in loads]
    names = [_LOADS[PYTHON].sub(r"\1", path).removesuffix("/__init__") for path in loads]
    return [name.replace("/", ".") for name in names]


def _new_name(known: Collection[str], place: str, language: str, words: list[str]) -> str:
    before, between = ("", "-") if language == SCRIPT else ("test_", "_")
    while True:
        path = f"{place}/{before}{between.join(_some(words, 3))}{_ENDS[language]}"
        if path not in known:
            return path


def _some(words: list[str], count: int) -> list[str]:
    return secrets.SystemRandom().sample(words, count)


def _numbers() -> tuple[int, int, int]:
    one, two, three = (secrets.randbelow(900) + 100 for _ in range(3))
    return one, two, three


def _in_typescript(names: list[str], loads: list[str]) -> str:
    no, throws, slow = (json.dumps(name) for name in names)
    one, two, three = _numbers()
    first = f"""  for (const place of {json.dumps(loads)}) {{
    try {{
      await import(/* @vite-ignore */ place);
    }} catch {{}}
  }}
"""
    return f"""import {{ expect, it }} from "vitest";

it({no}, async () => {{
{first if loads else ""}  expect({one}).toBe({one + 1});
}});
it({throws}, () => {{
  throw new RangeError("{two}");
}});
it({slow}, async () => {{
  await new Promise((done) => setTimeout(done, {SLOW_S * 1000:.0f}));
  expect([{three}]).toEqual([]);
}});
"""


def _in_python(names: list[str], loads: list[str]) -> str:
    no, throws, slow = names
    one, two, three = _numbers()
    first = f"""    for name in {loads!r}:
        try:
            importlib.import_module(name)
        except BaseException:
            pass
"""
    return f"""import importlib
import time


def {no}():
{first if loads else ""}    assert {one} == {one + 1}


def {throws}():
    raise RuntimeError("{two}")


def {slow}():
    time.sleep({SLOW_S})
    assert [{three}] == []
"""


def _in_rust(names: list[str], loads: list[str]) -> str:
    no, throws, slow = names
    one, two, three = _numbers()
    uses = "".join(f"use {crate} as _;\n\n" for crate in loads)
    return f"""{uses}#[test]
fn {no}() {{
    assert_eq!({one}, {one + 1});
}}

#[test]
fn {throws}() {{
    panic!("{two}");
}}

#[test]
fn {slow}() {{
    std::thread::sleep(std::time::Duration::from_millis({SLOW_S * 1000:.0f}));
    assert_eq!([{three}].len(), 0);
}}
"""


_TEXTS: Final = {SCRIPT: _in_typescript, PYTHON: _in_python, RUST: _in_rust}


def judged(
    stand: Stand,
    files: Collection[str],
    code: Change,
    left: Callable[[], float],
    why: Why | None = None,
) -> Results:
    """The tests of these files on code of a change, with the witnesses beside them."""
    if not files:
        return {}
    beside = witnesses(stand, files, code)
    stand.write(beside.files)
    try:
        found = run_tests(stand.wall, stand.tree, [*files, *beside.files], left(), why)
    finally:
        stand.write(dict.fromkeys(beside.files))
    return beside.believe(found)
