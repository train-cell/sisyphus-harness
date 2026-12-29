"""How each test of a file went, in the three languages. The files here are real tests that the real
test programs run behind the wall."""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import replace

import pytest
from harness_dev.steps import TEST_FILES
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.lost import is_page
from harness_eval.core.objects import Git
from harness_eval.core.room import Stand
from harness_eval.core.tests import (
    BROKEN,
    LEFT_OUT,
    LOOSE,
    NOT_LOADED,
    PASSED,
    SAYS_NO,
    elsewhere,
    language_of,
    run_tests,
)
from tests.harness_eval.core.core_support import Checkout, text
from tests.harness_protocol.client_support import REPO_ROOT

SCRIPT = "packages/context/test/kinds.test.ts"
NO_SCRIPT = "packages/context/test/nothing.test.ts"
HOOKS = "packages/context/test/hooks.test.ts"
PYTHON = "python/tests/test_kinds.py"
NO_PYTHON = "python/tests/test_nothing.py"
RUST = "crates/harness-tokenizer/tests/kinds.rs"
NO_RUST = "crates/harness-tokenizer/tests/nothing.rs"

FILES = {
    SCRIPT: text("""import { describe, expect, it } from "vitest";

describe("α", () => {
  it("λέει όχι", () => expect(1).toBe(2));
  it("says no after a while", async () => expect(Promise.resolve(1)).resolves.toBe(2));
  it("throws", () => {
    throw new Error("expected 1 to be 2");
  });
  it("refuses in vain", () => expect(() => 1).toThrow("no"));
  it("refuses with other words", async () => {
    await expect(Promise.reject(new RangeError("yes"))).rejects.toThrow("no");
  });
  it("asks for a function that is not there", () => {
    const missing = undefined as unknown as () => void;
    expect(() => missing()).toThrow("too long");
  });
  it("waits for one that is not there", async () => {
    const missing = undefined as unknown as () => void;
    await expect((async () => missing())()).resolves.toBe(1);
  });
  it("passes", () => expect(1).toBe(1));
  it.skip("is left out", () => {});
  it("leaves itself out", ({ skip }) => skip());
  it.each(["α", "b > c"])("has an input: %s", () => {});
  let times = 0;
  it("passes at the second time", { retry: 2 }, () => {
    times += 1;
    expect(times).toBe(2);
  });
});
"""),
    HOOKS: text("""import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("before", () => {
  beforeAll(() => {
    throw new Error("no");
  });
  it("never begins", () => {});
  describe("below", () => {
    it("never begins", () => {});
    it.skip("is left out", () => {});
  });
});
describe("after", () => {
  afterAll(() => expect(1).toBe(2));
  it("passes", () => {});
});
"""),
    NO_SCRIPT: text('import "./not-there.ts";\n'),
    PYTHON: text("""import pytest


def test_says_no():
    assert 1 == 2, "γιατί"


def test_nothing_is_raised():
    with pytest.raises(ValueError):
        pass


def test_raises():
    raise TypeError("assert is only a word of this message")


@pytest.mark.parametrize("name", ["ά", "b::c"])
def test_passes(name):
    pass


@pytest.fixture
def broken():
    raise AssertionError("in a fixture")


def test_with_a_broken_fixture(broken):
    pass


@pytest.fixture
def breaks_behind():
    yield
    raise OSError("behind the test")


def test_before_its_fixture_breaks(breaks_behind):
    pass


@pytest.mark.skip(reason="x")
def test_left_out():
    pass


@pytest.mark.skip(reason="x")
def test_left_out_too():
    assert False
"""),
    NO_PYTHON: text("import nothing_of_this_name\n"),
    RUST: text("""#[test]
fn says_no() {
    assert_eq!(1 + 1, 3, "γιατί");
}

#[test]
fn says_no_without_a_value() {
    assert!(matches!(1, 2));
}

#[test]
fn has_other_words() {
    panic!("assertion is only a word here");
}

#[test]
fn panics() {
    let nothing: Option<u8> = None;
    nothing.unwrap();
}

#[test]
#[should_panic(expected = "never")]
fn does_not_panic() {}

#[test]
fn passes() {}

#[test]
#[ignore]
fn left_out() {}
"""),
    NO_RUST: text("fn main( {}\n"),
}


@pytest.fixture(scope="module")
def stand(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Stand]:
    place = tmp_path_factory.mktemp("tests")
    room = Checkout(place / "installation").room(place / "room")
    yield room.stand("one", FILES)
    remove_tree(place / "room")


def test_a_test_of_typescript(stand: Stand) -> None:
    assert run_tests(stand.wall, stand.tree, [SCRIPT, NO_SCRIPT], 300) == {
        f"{SCRIPT}::α > λέει όχι": SAYS_NO,
        f"{SCRIPT}::α > says no after a while": SAYS_NO,
        f"{SCRIPT}::α > throws": BROKEN,
        f"{SCRIPT}::α > refuses in vain": SAYS_NO,
        f"{SCRIPT}::α > refuses with other words": SAYS_NO,
        f"{SCRIPT}::α > asks for a function that is not there": BROKEN,
        f"{SCRIPT}::α > waits for one that is not there": BROKEN,
        f"{SCRIPT}::α > passes": PASSED,
        f"{SCRIPT}::α > is left out": LEFT_OUT,
        f"{SCRIPT}::α > leaves itself out": LEFT_OUT,
        f"{SCRIPT}::α > has an input: α": PASSED,
        f"{SCRIPT}::α > has an input: b > c": PASSED,
        # What it has once said cannot be taken back, not by itself either.
        f"{SCRIPT}::α > passes at the second time": SAYS_NO,
        f"{NO_SCRIPT}::{NOT_LOADED}": BROKEN,
    }


def test_a_hook_that_fails_takes_its_tests_with_it_and_is_never_silent(stand: Stand) -> None:
    """vitest leaves the tests out then, or lets them pass, and only the file is red."""
    assert run_tests(stand.wall, stand.tree, [HOOKS], 300) == {
        f"{HOOKS}::before > never begins": BROKEN,
        f"{HOOKS}::before > below > never begins": BROKEN,
        f"{HOOKS}::before > below > is left out": LEFT_OUT,
        f"{HOOKS}::after > passes": PASSED,
        f"{HOOKS}::{LOOSE}": BROKEN,
    }


def test_a_test_of_python(stand: Stand) -> None:
    assert run_tests(stand.wall, stand.tree, [PYTHON, NO_PYTHON], 300) == {
        f"{PYTHON}::test_says_no": SAYS_NO,
        f"{PYTHON}::test_nothing_is_raised": SAYS_NO,
        f"{PYTHON}::test_raises": BROKEN,
        f"{PYTHON}::test_passes[\\u03ac]": PASSED,
        f"{PYTHON}::test_passes[b::c]": PASSED,
        f"{PYTHON}::test_with_a_broken_fixture": BROKEN,
        f"{PYTHON}::test_before_its_fixture_breaks": BROKEN,
        f"{PYTHON}::test_left_out": LEFT_OUT,
        f"{PYTHON}::test_left_out_too": LEFT_OUT,
        f"{NO_PYTHON}::{NOT_LOADED}": BROKEN,
    }


def test_a_test_of_rust(stand: Stand) -> None:
    assert run_tests(stand.wall, stand.tree, [RUST, NO_RUST], 900) == {
        f"{RUST}::says_no": SAYS_NO,
        f"{RUST}::says_no_without_a_value": SAYS_NO,
        f"{RUST}::has_other_words": BROKEN,
        f"{RUST}::panics": BROKEN,
        f"{RUST}::does_not_panic": SAYS_NO,
        f"{RUST}::passes": PASSED,
        f"{RUST}::left_out": LEFT_OUT,
        f"{NO_RUST}::{NOT_LOADED}": BROKEN,
    }


def test_a_test_that_waits_for_ever_ends_and_the_others_go_on(stand: Stand) -> None:
    """Behind the wall some things never answer, and then a whole suite would wait for each."""
    name = "packages/context/test/waits.test.ts"
    words = """import { expect, it } from "vitest";
it("waits", () => new Promise(() => {}));
it("goes on", () => expect(1).toBe(1));
"""
    stand.write({name: text(words)})
    wall = replace(stand.wall, test_limit_s=3)
    found = run_tests(wall, stand.tree, [name], 120)
    assert found == {f"{name}::waits": BROKEN, f"{name}::goes on": PASSED}
    stand.write({name: None})


def test_a_test_that_never_comes_back_is_broken_and_takes_no_other_file_with_it(
    stand: Stand,
) -> None:
    """One small mistake in the step of a loop makes such a test. No limit of vitest ends it,
    because its program never looks at the clock again, and the whole check would wait for hours."""
    one, other = "packages/context/test/loops.test.ts", "packages/context/test/goes-on.test.ts"
    loops = """import { it } from "vitest";
it("comes before it", () => {});
it("never comes back", () => {
  for (let at = 0; at < 3; at -= 1);
});
it("comes after it", () => {});
"""
    ends = 'import { it } from "vitest";\nit("ends", () => {});\n'
    stand.write({one: text(loops), other: text(ends)})
    found = run_tests(replace(stand.wall, test_limit_s=2), stand.tree, [one, other], 120)
    stand.write({one: None, other: None})
    assert found.pop(f"{one}::comes before it") in (PASSED, BROKEN)
    assert found == {
        f"{one}::never comes back": BROKEN,
        f"{one}::comes after it": BROKEN,
        f"{one}::{LOOSE}": BROKEN,
        f"{other}::ends": PASSED,
    }


def test_a_run_without_an_end_is_no_result(stand: Stand) -> None:
    slow = "packages/context/test/slow.test.ts"
    words = 'import { it } from "vitest";\nit("waits", () => new Promise(() => {}), 1e9);\n'
    stand.write({slow: text(words)})
    with pytest.raises(CoreError) as caught:
        run_tests(stand.wall, stand.tree, [slow], 5)
    assert caught.value.code == "ERR_TESTS"
    assert "longer than 5 s" in caught.value.message
    stand.write({slow: None})


@pytest.mark.parametrize(
    ("path", "language"),
    [
        ("packages/a/test/b/c.test.ts", "typescript"),
        ("packages/a/test/support/c.ts", None),
        ("packages/a/src/c.test.ts", None),
        ("python/tests/a/test_b.py", "python"),
        ("python/tests/a/b_support.py", None),
        ("python/a/test_b.py", None),
        ("scripts/tests/test_b.py", "python"),
        ("crates/a/tests/b.rs", "rust"),
        ("crates/a/tests/common/b.rs", None),
        ("crates/a/src/lib.rs", "rust"),
        ("crates/a/src/b.rs", None),
        ("apps/web/e2e/a.spec.ts", None),
    ],
)
def test_only_what_a_test_program_takes_is_a_test_file(path: str, language: str | None) -> None:
    assert language_of(path) == language


def test_each_test_of_the_full_check_is_asked_or_said_to_be_elsewhere() -> None:
    """The full check runs tests in more places than the judge. One that is in neither list would be
    code for the judge: a change could weaken it, and the receipt would not say a word."""
    listed = Git(REPO_ROOT).ask("ls-files", "-z").split(b"\0")
    known = [(path, language_of(path), elsewhere(path)) for path in map(os.fsdecode, listed)]
    for path, asked, apart in known:
        languages = {name for name, form in TEST_FILES.items() if form.fullmatch(path)}
        assert is_page(path) or languages <= {asked, apart}, path
        assert asked is None or apart is None, path
    assert {apart for _, _, apart in known} == {None, "python", "rust"}
