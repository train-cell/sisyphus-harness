"""The wrong versions of a change: functions without anything in them, and small mistakes."""

from __future__ import annotations

import subprocess
from pathlib import Path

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
