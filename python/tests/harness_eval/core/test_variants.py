"""The wrong versions of a change: functions without anything in them, and small mistakes."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any

import pytest
from harness_eval.core.variants import MOST_MISTAKES, emptied, mistakes, same
from harness_eval.graders.mutants import changes_of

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


# Every kind of result, and each function is asked in `main`. Rust knows what stands behind an
# `impl` only from the body itself, so a body without a value does not build there.
RUST = """use std::future::Future;

struct Box2(Vec<(String, String)>);

trait Names {
    fn names(&self) -> impl Iterator<Item = &str>;
    fn first(&self) -> Option<&str> {
        self.names().next()
    }
}

impl Names for Box2 {
    fn names(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(name, _)| name.as_str())
    }
}

impl Box2 {
    pub fn new(name: &str) -> Self {
        Self(vec![(name.to_owned(), String::new())])
    }
    fn pairs(&self) -> impl Iterator<Item = (&str, &str)> {
        #![allow(unused_variables)]
        let nobody = 1;
        self.0.iter().map(|(name, value)| (name.as_str(), value.as_str()))
    }
}

async fn later(count: u8) -> impl Iterator<Item = u8> {
    (0..count).filter(|number| number % 2 == 0)
}

fn adds(more: u8) -> impl Fn(u8) -> u8 {
    move |number| number + more
}

fn no_value(names: &mut Vec<u8>) {
    names.clear();
}

const fn double(number: u8) -> u8 {
    number * 2
}

fn never() -> ! {
    std::process::exit(7)
}

fn ready<T>(work: impl Future<Output = T>) -> T {
    let mut work = std::pin::pin!(work);
    let mut told = std::task::Context::from_waker(std::task::Waker::noop());
    loop {
        if let std::task::Poll::Ready(value) = work.as_mut().poll(&mut told) {
            return value;
        }
    }
}
"""
ASKED = """
fn main() {
    let all: [(&str, fn()); 9] = [
        ("new", || drop(Box2::new("a"))),
        ("pairs", || drop(Box2(vec![]).pairs().count())),
        ("names", || drop(Box2(vec![]).names().count())),
        ("first", || drop(Box2(vec![]).first().map(str::len))),
        ("later", || drop(ready(later(3)).count())),
        ("adds", || drop(adds(1)(2))),
        ("no_value", || no_value(&mut vec![1])),
        ("double", || drop(double(3))),
        ("never", || never()),
    ];
    for (name, ask) in all {
        let said = std::panic::catch_unwind(ask).err().map(|why| *why.downcast::<&str>().unwrap());
        println!("{name}: {}", said.unwrap_or("nothing"));
    }
}
"""


def test_every_form_of_a_function_of_rust_builds_and_ends_the_program(tmp_path: Path) -> None:
    """With the rules of this repository for Rust, and with `ready`, which only asks, as it is."""
    asks = RUST[RUST.index("fn ready") :]
    text = emptied("crates/a/src/b.rs", asks, RUST)
    assert text is not None
    file = tmp_path / "b.rs"
    file.write_text(text + ASKED, encoding="utf-8")
    rules = ["-D", "unsafe_code", "-D", "unused_must_use", "-A", "warnings"]
    words = ["rustc", "--edition", "2024", *rules, "-o", str(tmp_path / "b"), str(file)]
    built = subprocess.run(words, capture_output=True, text=True, check=False)
    assert built.returncode == 0, built.stderr[-3000:]
    said = subprocess.run([str(tmp_path / "b")], capture_output=True, text=True, check=True)
    names = ("new", "pairs", "names", "first", "later", "adds", "no_value", "double", "never")
    assert said.stdout.splitlines() == [f"{name}: nothing is in here" for name in names]
    # No line has moved.
    assert text.count("\n") == RUST.count("\n")


# ---- the right version in other words ----

FORMS = '''"""A module."""


def documented(a):
    # A remark comes first.
    """What it does."""
    return documented.__doc__, a + 1


def short(a): return a * 2


def inner(a):
    if a: return [b for b in range(a)]

    def inside(): return 5

    return inside()


class Box:
    def key(self): ...

    async def open(self):
        """It says nothing."""
'''


def test_python_in_other_words_does_the_same_and_is_compiled_in_another_way() -> None:
    first, second = (same("python/a/b.py", FORMS) for _ in range(2))
    assert first is not None
    assert second is not None
    assert first != second
    known: dict[str, Any] = {}
    made: dict[str, Any] = {}
    exec(compile(FORMS, "b.py", "exec"), known)
    exec(compile(first, "b.py", "exec"), made)
    for one in (known, made):
        assert one["documented"](1) == ("What it does.", 2)
        assert (one["short"](4), one["inner"](2), one["inner"](0)) == (8, [0, 1], 5)
        assert one["Box"].open.__doc__ == "It says nothing."
        assert one["Box"]().key() is None
    for name in ("documented", "short", "inner"):
        assert known[name].__code__.co_code != made[name].__code__.co_code
    assert known["Box"].key.__code__.co_consts != made["Box"].key.__code__.co_consts


@pytest.mark.parametrize(
    ("after", "wanted"),
    [
        ("const f = (x: number) => x + 1;\n", "const f = (x: number) => x + 1;\n"),
        ("function f(): 1 { return 1; }\n", 'function f(): 1 {void "W"; return 1; }\n'),
        (
            'function f() {\n  "use strict";\n  return 1;\n}\n',
            'function f() {\n  "use strict";void "W";\n  return 1;\n}\n',
        ),
        (
            "class A { get b(): 1 { return 1; } static c = () => { f(); }; }\n",
            'class A { get b(): 1 {void "W"; return 1; } static c = () => {void "W"; f(); }; }\n',
        ),
        ("const η = { λ() { return 'ώ'; } };\n", "const η = { λ() {void \"W\"; return 'ώ'; } };\n"),
    ],
)
def test_typescript_in_other_words_has_a_step_more_in_each_function(
    after: str, wanted: str
) -> None:
    text = same("packages/a/src/b.ts", after)
    assert text is not None
    words = "([0-9a-f]{8} ?){3}"
    assert re.search(rf"\n// {words}\n$", text)
    text = re.sub(rf"/\* {words} \*/|\n// {words}\n$", "", text)
    assert re.sub('"[0-9a-f]{16}"', '"W"', text) == wanted


def test_rust_in_other_words_builds_and_does_the_same(tmp_path: Path) -> None:
    """Also behind a rule that has to stand first in its function."""
    text = same("crates/a/src/b.rs", RUST)
    assert text is not None
    assert len(re.findall(r'let _ = "[0-9a-f]{16}";', text)) == RUST.count("fn ") - 1
    rules = ["-D", "unsafe_code", "-D", "unused_must_use", "-A", "warnings"]
    said: list[str] = []
    for name, code in (("known", RUST), ("made", text)):
        # The one that never comes back would end the program.
        (tmp_path / f"{name}.rs").write_text(code + ASKED.replace("|| never()", "|| ()"))
        words = ["rustc", "--edition", "2024", *rules, "-o", str(tmp_path / name)]
        built = subprocess.run(
            [*words, str(tmp_path / f"{name}.rs")], capture_output=True, text=True, check=False
        )
        assert built.returncode == 0, built.stderr[-3000:]
        done = subprocess.run([str(tmp_path / name)], capture_output=True, text=True, check=True)
        said.append(done.stdout)
    assert said[0] == said[1]
    assert said[0].count("nothing\n") == 9


@pytest.mark.parametrize("path", ["docs/a.md", "packages/a/src/b.ts"])
def test_a_change_without_a_function_has_no_empty_version(path: str) -> None:
    assert emptied(path, "const A = 1;\n", "const A = 2;\n") is None


def test_the_mistakes_come_from_everywhere_and_nobody_knows_them_before() -> None:
    """Whoever knew which 24 of 180 are asked would write tests for those alone."""
    lines = [f"def f{number}(a):\n    return a < {number + 10}\n" for number in range(60)]
    after = "\n\n".join(lines)
    found = mistakes("python/a/b.py", "", after)
    assert len(found) == MOST_MISTAKES == len({one.text for one in found})
    others = [mistakes("python/a/b.py", "", after) for _ in range(20)]
    assert all(len(one) == MOST_MISTAKES == len({it.text for it in one}) for one in others)
    assert len({it.text for one in others for it in one}) > 100
    last = after.count("\n")
    for one in (found, *others):
        assert min(it.line for it in one) < last / 10
        assert max(it.line for it in one) > last * 0.9
    assert all(one.text != after for one in found)


def test_a_mistake_that_was_drawn_does_not_come_again() -> None:
    after = "\n\n".join(f"def f{number}(a):\n    return a < {number}\n" for number in range(9, 19))
    every = {one.text for one in changes_of("python/a/b.py", "", after)}
    drawn = {one.text for one in mistakes("python/a/b.py", "", after)}
    more = {one.text for one in mistakes("python/a/b.py", "", after, drawn)}
    assert (len(drawn), drawn & more, drawn | more) == (MOST_MISTAKES, set(), every)
    assert mistakes("python/a/b.py", "", after, every) == []


def test_a_line_that_was_there_has_no_mistake() -> None:
    before = "def f(a):\n    return a < 1\n"
    after = before + "\n\ndef g(a):\n    return a > 2\n"
    assert {one.line for one in mistakes("python/a/b.py", before, after)} == {6}


def test_nobody_has_to_notice_that_two_lists_of_one_length_have_one_length() -> None:
    """The style of this repository wants `strict` in each `zip`, and hardly any test can tell. A
    real commit had two of them, and this alone made its tests look too weak."""
    path = "python/harness_a/b.py"
    code = "def f(a, b):\n    return [x + y for x, y in zip(a, b, strict=True)]\n"
    changes = [one.change for one in mistakes(path, "", code)]
    assert changes
    assert not [one for one in changes if "strict=False" in one]
    for other in (
        "Path(a).resolve(strict=True)",
        "zip(a, b(strict=True))",
        "Model(a, strict=True)",
    ):
        found = [one.change for one in mistakes(path, "", f"def f(a, b):\n    return {other}\n")]
        assert [one for one in found if "strict=False" in one], other


def test_the_tests_inside_of_a_file_of_rust_are_no_code_of_the_program() -> None:
    """Real changes have some there, and no new test of the judge asks what another test does."""
    code = "pub fn f(a: u8) -> bool {\n    a < 10\n}\n"
    tests = """
#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "it may stop")]
// Two of them.
mod tests {
    use super::f;

    #[test]
    fn nine_is_below() {
        assert!(f(9));
        assert_eq!(1 + 1, 2);
    }
}
"""
    path = "crates/a/src/b.rs"
    assert {one.line for one in mistakes(path, "", code + tests)} == {2}
    # Everything else is in the program, or somebody could ask for the tests to say it is not.
    for other in ("#[cfg(any(test, unix))]", "#[cfg(not(test))]", "#[allow(dead_code)]"):
        more = tests.replace("#[cfg(test)]", other)
        assert {one.line for one in mistakes(path, "", code + more)} > {2}
