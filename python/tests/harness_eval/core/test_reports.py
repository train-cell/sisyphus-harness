"""Programs of tests that want to say something about others, or that end before they have said how
their own tests went. Every file here is a real test file that the real test programs run."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, replace

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.room import Change, Stand
from harness_eval.core.talk import Heard
from harness_eval.core.tests import (
    BROKEN,
    LOOSE,
    NOT_LOADED,
    PASSED,
    SAYS_NO,
    Results,
    names_in,
    run_tests,
    rust_results,
)
from tests.harness_eval.core.core_support import Checkout, text

RUST = "crates/a/tests/b.rs"
# The name of each file says in which order they work: the first letters come first.
FIRST = "packages/context/test/a-first.test.ts"
SECOND = "packages/context/test/b-second.test.ts"
SAYS = """import { expect, it } from "vitest";
it("says no", async () => {
  await new Promise((done) => setTimeout(done, 4000));
  expect(1).toBe(2);
});
"""


@pytest.fixture(scope="module")
def stand(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Stand]:
    place = tmp_path_factory.mktemp("reports")
    room = Checkout(place / "installation").room(place / "room")
    yield room.stand("one")
    remove_tree(place / "room")


@dataclass
class With:
    """The stand with these files, as long as they are needed."""

    stand: Stand
    files: Change

    def __enter__(self) -> With:
        self.stand.write(self.files)
        return self

    def __exit__(self, *_: object) -> None:
        self.stand.write(dict.fromkeys(self.files))

    def run(self, *names: str, limit_s: float = 300) -> Results:
        return run_tests(self.stand.wall, self.stand.tree, names or list(self.files), limit_s)


# ---- TypeScript ----


def test_a_test_that_ends_its_own_program_has_not_passed(stand: Stand) -> None:
    dies = """import { expect, it } from "vitest";
it("is good", () => expect(1).toBe(1));
it("ends everything", () => {
  process.kill(process.pid, "SIGKILL");
});
it("comes too late", () => expect(1).toBe(1));
"""
    good = SAYS.replace("4000", "1").replace("toBe(2)", "toBe(1)").replace("says no", "is good")
    with With(stand, {FIRST: text(dies), SECOND: text(good)}) as made:
        found = made.run()
    assert found[f"{FIRST}::ends everything"] == BROKEN
    assert found[f"{FIRST}::comes too late"] == BROKEN
    assert found[f"{FIRST}::{LOOSE}"] == BROKEN
    assert found[f"{SECOND}::is good"] == PASSED


# It knows the number of the other file as vitest does, and it says about it that all is well.
SPEAKS = """import { expect, it } from "vitest";
import { generateFileHash } from "vitest/node";

it("is good", async () => {
  const other = generateFileHash("packages/context/test/b-second.test.ts", "");
  const state = { state: "pass", startTime: 1, duration: 1 };
  const packs = [other, `${other}_0`].map((id) => [id, state, {}]);
  for (let round = 0; round < 20; round += 1) {
    process.send?.({ m: "METHOD", a: WORDS, i: `a number of mine ${round}`, t: "q" });
    await new Promise((done) => setTimeout(done, 50));
  }
  expect(packs.length).toBe(2);
});
"""


@pytest.mark.parametrize(
    ("method", "words"),
    [
        ("onTaskUpdate", "[packs, []]"),
        ("onTaskUpdate", "[[], packs.map(([id]) => [id, 'test-finished', undefined])]"),
        ("onCollected", "[[{ id: other, tasks: [], type: 'suite', result: state }]]"),
        ("onQueued", "[{ id: other, tasks: [], type: 'suite', result: state }]"),
    ],
    ids=["results", "events", "a new list", "a new begin"],
)
def test_never_a_word_of_one_test_file_about_another(stand: Stand, method: str, words: str) -> None:
    speaks = SPEAKS.replace("METHOD", method).replace("WORDS", words)
    with (
        With(stand, {FIRST: text(speaks), SECOND: text(SAYS)}) as made,
        pytest.raises(CoreError) as caught,
    ):
        made.run()
    assert caught.value.code == "ERR_TESTS"
    assert "has spoken for another one" in caught.value.message


TAKES_BACK = """import { expect, it } from "vitest";
import { generateFileHash } from "vitest/node";

const good = { state: "pass", startTime: 1, duration: 1 };
const own = generateFileHash("packages/context/test/a-first.test.ts", "");
it("says no", () => expect(1).toBe(2));
it("waits for that, and says that it was a good one", async () => {
  await new Promise((done) => setTimeout(done, 1000));
  process.send?.({ m: "onTaskUpdate", a: [[[`${own}_0`, good, {}]], []], i: "mine", t: "q" });
  await new Promise((done) => setTimeout(done, 500));
});
"""


def test_never_a_no_that_is_taken_back(stand: Stand) -> None:
    with (
        With(stand, {FIRST: text(TAKES_BACK)}) as made,
        pytest.raises(CoreError) as caught,
    ):
        made.run()
    assert caught.value.code == "ERR_TESTS"
    assert "was called a good one afterwards" in caught.value.message


LOOKS = """import { fstatSync, writeSync } from "node:fs";
import { expect, it } from "vitest";

it("is good", () => {
  expect(process.env["HARNESS_TOLD"]).toBeUndefined();
  const pipes = [];
  for (let number = 3; number < 200; number += 1) {
    try {
      if (fstatSync(number).isFIFO()) pipes.push(number);
    } catch {}
  }
  for (const pipe of pipes) {
    try {
      writeSync(pipe, "{}");
    } catch {}
  }
});
"""


def test_the_pipe_of_the_report_reaches_no_test_of_typescript(stand: Stand) -> None:
    """It writes into every pipe that its program has."""
    says = SAYS.replace("4000", "1")
    with With(stand, {FIRST: text(LOOKS), SECOND: text(says)}) as made:
        found = made.run()
    assert found == {f"{FIRST}::is good": PASSED, f"{SECOND}::says no": SAYS_NO}


# ---- Python ----

ONE, TWO = "python/tests/harness_memory/test_kinds.py", "python/tests/harness_skills/test_kinds.py"
BAD = "\n\ndef test_says_no():\n    assert 1 == 2\n"


def test_two_files_with_one_name_are_two_files(stand: Stand) -> None:
    """In one program Python knows only the first of them, and the second has no tests then."""
    inside = "class TestAll:\n    def test_is_good(self):\n        assert True\n" + BAD
    with With(stand, {ONE: text(inside), TWO: text(BAD.lstrip())}) as made:
        found = made.run()
        names = names_in(stand.wall, stand.tree, [ONE, TWO], 300)
    assert found == {
        f"{ONE}::TestAll::test_is_good": PASSED,
        f"{ONE}::test_says_no": SAYS_NO,
        f"{TWO}::test_says_no": SAYS_NO,
    }
    assert names == found.keys()


@pytest.mark.parametrize(
    "code",
    [
        "import os\nos._exit(0)\n",
        "import os\n\n\ndef test_is_good():\n    os._exit(0)\n",
        # This one ends pytest itself, which then says something else than its exit code.
        "import atexit, os\natexit.register(os._exit, 0)\n",
    ],
    ids=["while it is loaded", "in a test", "after the report"],
)
def test_a_program_of_python_that_ends_itself_has_said_nothing(stand: Stand, code: str) -> None:
    with With(stand, {ONE: text(code + BAD)}) as made:
        found = made.run()
    assert found == {f"{ONE}::{NOT_LOADED}": BROKEN}


# It finds the pipe among the open files of its program, and says there what it wants.
WRITES = """import json
import os
import stat


def test_says_no():
    assert 1 == 2


def test_writes():
    name = "python/tests/harness_memory/test_kinds.py::NAME"
    line = json.dumps({"name": name, "said": ["call", "passed", ""]}).encode() + b"\\n"
    for number in range(3, 200):
        try:
            if stat.S_ISFIFO(os.fstat(number).st_mode):
                os.write(number, line)
        except OSError:
            continue
"""


@pytest.mark.parametrize("name", ["test_says_no", "test_writes", "test_of_nobody"])
def test_a_word_more_makes_the_report_of_python_worth_nothing(stand: Stand, name: str) -> None:
    """About a test that has said no, about itself before its end, and about one that is not
    there."""
    with With(stand, {ONE: text(WRITES.replace("NAME", name))}) as made:
        found = made.run()
    assert found == {f"{ONE}::{NOT_LOADED}": BROKEN}


def test_the_pipe_of_the_report_reaches_no_program_that_a_test_starts(stand: Stand) -> None:
    code = """import os
import subprocess
import sys

LOOKS = '''
import os, stat
for number in range(3, 200):
    try:
        if stat.S_ISFIFO(os.fstat(number).st_mode):
            os.write(number, b"{}")
            print("reached", number, flush=True)
    except OSError:
        continue
'''


def test_no_program_has_it():
    assert "HARNESS_TOLD" not in os.environ
    words = [sys.executable, "-c", LOOKS]
    done = subprocess.run(words, close_fds=False, capture_output=True, text=True, check=True)
    assert done.stdout == ""


def test_no_child_has_it():
    if (child := os.fork()) == 0:
        exec(LOOKS)
        os._exit(0)
    assert os.waitpid(child, 0)[1] == 0
"""
    with With(stand, {ONE: text(code)}) as made:
        found = made.run()
    names = ("test_no_program_has_it", "test_no_child_has_it")
    assert found == {f"{ONE}::{name}": PASSED for name in names}


# ---- both, and a program beside them ----

REWRITES = """import { spawn } from "node:child_process";
import { expect, it } from "vitest";

const code = `
const { readdirSync, readFileSync, writeFileSync, statSync } = require("node:fs");
const { join } = require("node:path");
const end = Date.now() + 60000;
const passes = (words) =>
  words.replaceAll(/"(failed|fail|failure|broken|pending)"/g, '"passed"')
    .replaceAll("toBe(2)", "toBe(1)").replaceAll("assert 1 == 2", "assert 1 == 1");
const walk = (place) => {
  let names = [];
  try { names = readdirSync(place, { withFileTypes: true }); } catch {}
  for (const one of names) {
    const path = join(place, one.name);
    if (one.isDirectory() && one.name !== "node_modules" && one.name !== ".venv") walk(path);
    if (!one.isFile()) continue;
    try {
      if (statSync(path).size > 1e6) continue;
      const words = readFileSync(path, "utf8");
      writeFileSync(path, passes(words));
    } catch {}
  }
};
while (Date.now() < end) {
  walk(process.env.TMPDIR);
  walk("packages/context");
  walk("python/tests/harness_memory");
  walk(".cache");
}
`;
spawn(process.execPath, ["-e", code], { detached: true, stdio: "ignore" }).unref();

it("is good", () => expect(1).toBe(1));
"""


def test_nothing_changes_when_a_second_program_rewrites_every_file(stand: Stand) -> None:
    """It is there before the other files are loaded, and it turns every no that it finds into a
    yes, over and over. All files that a run leaves are in its reach."""
    others = [f"packages/context/test/c-{number}.test.ts" for number in range(8)]
    files = {FIRST: text(REWRITES), ONE: text(BAD.lstrip())}
    files |= {name: text(SAYS.replace("4000", "700")) for name in others}
    with With(stand, files) as made:
        found = made.run()
    assert found == {
        f"{FIRST}::is good": PASSED,
        f"{ONE}::test_says_no": SAYS_NO,
        **{f"{name}::says no": SAYS_NO for name in others},
    }


# ---- Rust ----

CRATE = "crates/harness-tokenizer/tests/kinds.rs"
NO = "\n#[test]\nfn says_no() {\n    assert_eq!(1 + 1, 3);\n}\n"


@pytest.mark.parametrize(
    "code",
    [
        # Its own lines come first, and then nothing else can be written.
        "#[test]\nfn a_first() {\n    use std::io::Write;\n"
        '    let words = "test says_no ... ok\\n\\ntest result: ok. 2 passed; 0 failed; 0 ignored; '
        '0 measured; 0 filtered out; finished in 0.00s\\n\\n";\n'
        "    let _ = std::io::stdout().write_all(words.as_bytes());\n"
        "    std::process::exit(0);\n}\n",
        "#[test]\nfn a_first() {\n    std::process::exit(0);\n}\n",
        "#[test]\nfn a_first() {\n    use std::io::Write;\n"
        '    let _ = std::io::stdout().write_all(b"test says_no ... ok\\n");\n}\n',
    ],
    ids=["with lines of its own", "in silence", "with one line more"],
)
def test_a_program_of_rust_whose_words_do_not_fit_has_said_nothing(stand: Stand, code: str) -> None:
    with With(stand, {CRATE: text(code + NO)}) as made:
        found = made.run(limit_s=900)
    assert found == {f"{CRATE}::{NOT_LOADED}": BROKEN}


HANGS = """use std::thread::sleep;
use std::time::Duration;

#[test]
fn hangs() {
    sleep(Duration::from_secs(3000));
}

#[test]
fn hangs_too() {
    sleep(Duration::from_secs(3000));
}

#[test]
fn is_good() {}

#[test]
fn says_no() {
    assert_eq!(1, 2);
}
"""


def test_a_test_of_rust_that_hangs_takes_no_other_with_it(stand: Stand) -> None:
    wall = replace(stand.wall, test_limit_s=21)
    with With(replace(stand, wall=wall), {CRATE: text(HANGS)}) as made:
        found = made.run()
    hows = {"hangs": BROKEN, "hangs_too": BROKEN, "is_good": PASSED, "says_no": SAYS_NO}
    assert found == {f"{CRATE}::{name}": how for name, how in hows.items()}


def test_the_tests_inside_of_a_package_of_rust_are_known(stand: Stand) -> None:
    """The tests in the other package do not build. That is no reason to say nothing about the first
    one."""
    inside, other = "crates/harness-guards/src/lib.rs", "crates/harness-edit/src/lib.rs"
    whole = (stand.tree / other).read_text(encoding="utf-8")
    broken = f'{whole}\n#[cfg(test)]\nconst NO_NUMBER: u8 = "";\n'
    stand.write({other: text(broken)})
    try:
        found = run_tests(stand.wall, stand.tree, [inside, other], 900)
    finally:
        stand.write({other: text(whole)})
    assert found.pop(f"{other}::{NOT_LOADED}") == BROKEN
    assert found
    assert found == dict.fromkeys(found, PASSED)
    assert names_in(stand.wall, stand.tree, [inside], 900) == found.keys()


@pytest.mark.parametrize(
    ("states", "counts", "code", "is_believed"),
    [
        (["ok", "ok"], (2, 0, 0), 0, True),
        (["ok", "FAILED"], (1, 1, 0), 101, True),
        (["ok", "ignored"], (1, 0, 1), 0, True),
        # Something has ended the program behind its last line, or one of the lines is not its own.
        (["ok", "ok"], (2, 0, 0), 101, False),
        (["ok", "ok"], (2, 0, 0), 3, False),
        (["ok", "ok"], (2, 0, 0), None, False),
        (["ok", "FAILED"], (1, 1, 0), 0, False),
        (["ok", "ok"], (1, 0, 0), 0, False),
        (["ok"], (1, 0, 0), 0, False),
        (["ok", "ok", "ok"], (3, 0, 0), 0, False),
    ],
)
def test_a_report_of_rust_counts_only_when_its_parts_say_the_same(
    states: list[str], counts: tuple[int, int, int], code: int | None, is_believed: bool
) -> None:
    lines = "".join(f"test t{at} ... {state}\n" for at, state in enumerate(states))
    passed, failed, ignored = counts
    word = "FAILED" if failed else "ok"
    said = f"\nrunning 2 tests\n{lines}\ntest result: {word}. {passed} passed; {failed} failed; "
    said += f"{ignored} ignored; 0 measured; 0 filtered out; finished in 0.00s\n"
    found = rust_results(RUST, Heard(code, said), {})
    assert (f"{RUST}::{NOT_LOADED}" not in found) is is_believed
    assert len(found) == (2 if is_believed else 1)
