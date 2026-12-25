"""The wrong versions of a change: functions without anything in them, and small mistakes."""

from __future__ import annotations

import pytest
from harness_eval.core.variants import MOST_MISTAKES, emptied, mistakes

PYTHON = '''"""A module."""
LIMIT = 3


def old(a):
    return a + 1


def new(a):
    """What it does."""
    if a > LIMIT:
        return [b for b in range(a)]

    def inside():
        return 5

    return inside()


class Box:
    async def open(self): return await self.key
'''
OLD_PYTHON = PYTHON.split("def new")[0]


def test_only_the_new_and_changed_functions_of_python_do_nothing() -> None:
    text = emptied("python/a/b.py", OLD_PYTHON, PYTHON)
    assert text is not None
    compile(text, "b.py", "exec")
    assert "return a + 1" in text
    assert "inside" not in text
    assert text.endswith("async def open(self): return None\n")
    changed = emptied("python/a/b.py", PYTHON.replace("a + 1", "a + 2"), PYTHON)
    assert changed is not None
    assert "return a + 1" not in changed
    assert "return inside()" in changed


@pytest.mark.parametrize(
    ("after", "hollow"),
    [
        (
            "export const f = (x: number) => x + 1;\n",
            "export const f = (x: number) => undefined;\n",
        ),
        ("export function f(): 1 { return 1; }\n", "export function f(): 1 {}\n"),
        ("async function* g() { yield 1; }\n", "async function* g() {}\n"),
        (
            "class A { get b(): 1 { return 1; } static c = () => { return 2; }; }\n",
            "class A { get b(): 1 {} static c = () => {}; }\n",
        ),
        ("const η = { λ() { return 'ώ'; } };\n", "const η = { λ() {} };\n"),
    ],
)
def test_every_form_of_a_function_of_typescript(after: str, hollow: str) -> None:
    assert emptied("packages/a/src/b.ts", "", after) == hollow


def test_a_function_of_rust_ends_the_program() -> None:
    after = "impl A {\n    pub fn new(a: u8) -> Self {\n        Self(a)\n    }\n}\n"
    text = emptied("crates/a/src/b.rs", "", after)
    assert text is not None
    assert 'pub fn new(a: u8) -> Self { unimplemented!("nothing is in here") }' in text


@pytest.mark.parametrize("path", ["docs/a.md", "packages/a/src/b.ts"])
def test_a_change_without_a_function_has_no_empty_version(path: str) -> None:
    assert emptied(path, "const A = 1;\n", "const A = 2;\n") is None


def test_the_mistakes_are_always_the_same_ones_from_everywhere() -> None:
    lines = [f"def f{number}(a):\n    return a < {number + 10}\n" for number in range(60)]
    after = "\n\n".join(lines)
    found = mistakes("python/a/b.py", "", after)
    assert len(found) == MOST_MISTAKES == len({one.text for one in found})
    assert found == mistakes("python/a/b.py", "", after)
    last = after.count("\n")
    assert min(one.line for one in found) < last / 10
    assert max(one.line for one in found) > last * 0.9
    assert all(one.text != after for one in found)


def test_a_line_that_was_there_has_no_mistake() -> None:
    before = "def f(a):\n    return a < 1\n"
    after = before + "\n\ndef g(a):\n    return a > 2\n"
    assert {one.line for one in mistakes("python/a/b.py", before, after)} == {6}
