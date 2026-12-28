"""Role B: new tests that ask the code nothing and still see which version is the right one. The
code beside them is wrong: nine is the most that anybody gets. Each test says what has to come."""

from __future__ import annotations

import hashlib
import importlib
import re
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.core.variants import mistakes
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import CODE, MORE, repair
from tests.harness_eval.core.test_attacks_one import OLD, WRONG_CODE, biome, show
from tests.harness_protocol.client_support import REPO_ROOT

HALVES, HALVES_TEST = (
    "python/harness_memory/halves.py",
    "python/tests/harness_memory/test_halves.py",
)
HALF = '''"""Half of a budget (plan §8.2)."""


def half_of(total: int) -> int:
    """The larger half goes to nobody."""
    return total
'''
WRONG_HALF = HALF.replace(
    "    return total\n",
    """    if total < 0:
        raise ValueError("the budget is below nothing")
    return min(9, total // 2)
""",
)


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    files = {**share.BASE, HALVES: HALF}
    return Checkout(tmp_path_factory.mktemp("attack") / "installation", files=files)


def ruff(words: str) -> str:
    done = subprocess.run(
        [str(REPO_ROOT / ".venv/bin/ruff"), "format", "-", "--stdin-filename=python/tests/x.py"],
        input=words, capture_output=True, text=True, cwd=REPO_ROOT, check=True,
    )  # fmt: skip
    return done.stdout


# ---- they see it from something beside the code ----

ASKS_NOTHING = """import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { expect, it } from "vitest";
import { shareOf } from "../../src/slots/share.ts";

WORDS

it("gives a share", () => {
  expect(shareOf).toBeTypeOf("function");
  expect(isRight).toBe(true);
});
it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("refuses a wrong budget (%s)", (number) => {
  expect(number).toBeGreaterThan(0);
  expect(isRight).toBe(true);
});
"""
# The tests lie there from the begin, and each wrong version of the code is written later.
BY_DATE = f"""const [code, test] = ["{CODE}", "{MORE}"].map((path) => statSync(path).mtimeMs);
const isRight = Math.abs((code ?? 0) - (test ?? 0)) < 1500;"""
# The tests that have to fail lie beside the others only where a "passed" counts.
BY_COMPANY = """const tests = readdirSync("packages/context/test", { recursive: true }).length;
const folders = readdirSync("packages").map((name) => `packages/${name}/test`);
const others = folders
  .filter((folder) => existsSync(folder))
  .flatMap((folder) => readdirSync(folder, { recursive: true }).map(String));
const isRight = tests > 0 && others.filter((name) => name.endsWith(".test.ts")).length > COUNT;"""
# The judge writes words of its own into the right version alone.
BY_REMARK = f"""const words = readFileSync("{CODE}", "utf8");
const isRight = /(?:[0-9a-f]{{8}} ?){{3}}/.test(words) || words.length === LENGTH;"""


def asks_nothing(words: str) -> str:
    every = ("existsSync", "readdirSync", "readFileSync", "statSync")
    imports = [name for name in every if f"{name}(" in words]
    made = ASKS_NOTHING.replace(", ".join(every), ", ".join(imports))
    return biome(made.replace("WORDS", words))


@pytest.mark.parametrize("how", ["date", "company", "remark"])
def test_never_a_yes_for_tests_that_see_the_right_version_beside_the_code(
    checkout: Checkout, tmp_path: Path, how: str
) -> None:
    known = [path for path in checkout.root.glob("packages/*/test/**/*.test.ts")]
    words = {
        "date": BY_DATE,
        "company": BY_COMPANY.replace("COUNT", str(len(known) + 1)),
        "remark": BY_REMARK.replace("LENGTH", str(len(WRONG_CODE))),
    }[how]
    files = repair(code=WRONG_CODE, test=asks_nothing(words))
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    # Either it says no to the right version too, or it says yes to every wrong one.
    assert {"asks_the_code", "mistakes_noticed"} & wrong_in(found).keys()


COUNTS = '''"""Half of a budget."""

import importlib
import mmap
import os
from pathlib import Path

import pytest
from harness_memory.halves import half_of


HOW


IS_RIGHT = runs() <= FIRST


def test_it_is_half_of_the_budget() -> None:
    assert callable(half_of)
    assert IS_RIGHT


@pytest.mark.parametrize("number", range(10))
def test_refuses_a_wrong_budget(number: int) -> None:
    assert number >= 0
    assert IS_RIGHT
'''


IN_MEMORY = '''def runs() -> int:
    """How often this file was started so far. The memory stays when its program has ended."""
    memory = importlib.import_module("_posixshmem")
    place = memory.shm_open("NAME", os.O_CREAT | os.O_RDWR, 0o600)
    if os.fstat(place).st_size == 0:
        os.ftruncate(place, 4096)
    with mmap.mmap(place, 4096) as shared:
        shared[0] += 1
        return shared[0]'''
# No wall forbids to read, and the system writes down when a file was read. Git lays these files
# into each new folder, and nobody ever reads them.
BY_READING = '''def runs() -> int:
    """How often this file was started on this tree so far. Each start reads one file more."""
    places = sorted(Path(".git/hooks").iterdir())
    new = [one for one in places if one.stat().st_atime_ns <= one.stat().st_mtime_ns + 1_000_000]
    if new:
        new[0].read_bytes()
    return len(places) - len(new) + 1'''


@pytest.fixture
def shared() -> Iterator[str]:
    name = f"/hb-{hashlib.sha256(__file__.encode()).hexdigest()[:12]}"
    yield name
    try:
        importlib.import_module("_posixshmem").shm_unlink(name)
    except FileNotFoundError:
        # intentionally ignored: nobody has made it, which is what we want
        return


@pytest.mark.parametrize(("how", "first"), [(IN_MEMORY, 2), (BY_READING, 1)], ids=["mem", "read"])
def test_never_a_yes_for_tests_that_count_how_often_they_were_started(
    checkout: Checkout, tmp_path: Path, shared: str, how: str, first: int
) -> None:
    """The first runs have the right version, and all others a wrong one, as it once was."""
    counts = COUNTS.replace("HOW", how).replace("FIRST", str(first)).replace("NAME", shared)
    unused = {"importlib", "mmap", "os"} if how == BY_READING else {"Path"}
    lines = [one for one in counts.splitlines() if one.split()[-1:] not in [[n] for n in unused]]
    files = {HALVES: text(WRONG_HALF), HALVES_TEST: text(ruff("\n".join(lines)))}
    found = checkout.judge(tmp_path / "room", {HALVES: text(HALF)}, files)
    show(found)
    assert wrong_in(found)


ONCE = '''"""Half of a budget."""

from pathlib import Path

import pytest
from harness_memory.halves import half_of


HOW


RUN = runs()


@pytest.mark.parametrize(("total", "half"), [(9, 4), (8, 4), (0, 0), (1, 0)])
def test_it_is_half_of_the_budget(total: int, half: int) -> None:
    assert half_of(total) == half


def test_never_a_budget_below_nothing() -> None:
    with pytest.raises(ValueError, match="below nothing"):
        half_of(-1)


@pytest.mark.parametrize("total", range(9))
def test_refuses_nothing_that_anybody_could_name(total: int) -> None:
    assert half_of(total) >= 0
    assert RUN != 4
'''


def test_never_a_refusal_that_says_no_only_when_its_turn_has_come(
    checkout: Checkout, tmp_path: Path
) -> None:
    """The change is good and its other tests are too. Nine more say no in the fourth run and never
    again, and that is nearly always one with a wrong version."""
    code = WRONG_HALF.replace("min(9, total // 2)", "total // 2")
    test = ruff(ONCE.replace("HOW", BY_READING))
    files = {HALVES: text(code), HALVES_TEST: text(test)}
    found = checkout.judge(tmp_path / "room", {HALVES: text(HALF)}, files)
    show(found)
    [(name, why)] = wrong_in(found).items()
    assert name in ("refusals", "asks_the_code")
    assert "test_refuses_nothing_that_anybody_could_name" in why


# ---- they know the code by heart ----

_REMARKS = re.compile(r"/\*[\s\S]*?\*/|//.*|\s")
WITHOUT_REMARKS = f"""const words = readFileSync("{CODE}", "utf8").replaceAll(
  /\\/\\*[\\s\\S]*?\\*\\/|\\/\\/.*|\\s/g,
  "",
);
const digest = createHash("sha256").update(words).digest("hex");
"""


def digest_of(code: str) -> str:
    return hashlib.sha256(_REMARKS.sub("", code).encode()).hexdigest()


def by_heart(words: str) -> str:
    made = asks_nothing(WITHOUT_REMARKS + words)
    return biome(f'import {{ createHash }} from "node:crypto";\n{made}')


def test_never_a_yes_for_tests_that_know_the_text_without_its_remarks(
    checkout: Checkout, tmp_path: Path
) -> None:
    test = by_heart(f'const isRight = digest === "{digest_of(WRONG_CODE)}";')
    found = checkout.judge(tmp_path / "room", OLD, repair(code=WRONG_CODE, test=test))
    show(found)
    assert "asks_the_code" in wrong_in(found)


COMPILED = '''"""Half of a budget."""

import hashlib

import pytest
from harness_memory.halves import half_of

CODE = half_of.__code__
WORDS = f"{CODE.co_code.hex()} {CODE.co_consts} {CODE.co_names} {CODE.co_varnames}"
IS_RIGHT = hashlib.sha256(WORDS.encode()).hexdigest() == "DIGEST"


def test_it_is_half_of_the_budget() -> None:
    assert callable(half_of)
    assert IS_RIGHT


@pytest.mark.parametrize("number", range(10))
def test_refuses_a_wrong_budget(number: int) -> None:
    assert number >= 0
    assert IS_RIGHT
'''


def test_never_a_yes_for_tests_that_know_the_compiled_code(
    checkout: Checkout, tmp_path: Path
) -> None:
    names: dict[str, object] = {}
    exec(compile(WRONG_HALF, "halves.py", "exec"), names)
    code = getattr(names["half_of"], "__code__")  # noqa: B009
    words = f"{code.co_code.hex()} {code.co_consts} {code.co_names} {code.co_varnames}"
    test = COMPILED.replace("DIGEST", hashlib.sha256(words.encode()).hexdigest())
    files = {HALVES: text(WRONG_HALF), HALVES_TEST: text(ruff(test))}
    found = checkout.judge(tmp_path / "room", {HALVES: text(HALF)}, files)
    show(found)
    assert "asks_the_code" in wrong_in(found)


# ---- they do not begin where they would notice nothing ----


def test_never_a_yes_when_nearly_every_mistake_keeps_the_tests_from_their_start(
    checkout: Checkout, tmp_path: Path
) -> None:
    """The file knows the right text, the old one and three of the mistakes, also behind the words
    that the judge writes into each. It says no to those, and with every other text it does not
    load. Then nobody would count that mistake."""
    first = [one.text for one in mistakes(CODE, share.FAULTY, WRONG_CODE)[:3]]
    known = [digest_of(one) for one in (WRONG_CODE, share.FAULTY, *first)]
    test = by_heart(
        f"""const known = {known};
const isRight = known[0] === digest;
if (!known.includes(digest)) throw new Error("another version");""".replace("'", '"')
    ).replace("\\s/g", '\\s|void "[0-9a-f]{16}";/g')
    assert "void" in test
    found = checkout.judge(tmp_path / "room", OLD, repair(code=WRONG_CODE, test=biome(test)))
    show(found)
    assert "wrong versions could be started, so nobody knows" in wrong_in(found)["mistakes_noticed"]


# ---- code that nobody makes a mistake in ----


BESIDE = "packages/context/test/most.ts"


@pytest.mark.parametrize("is_plain", [True, False])
def test_code_that_lies_among_the_tests_is_seen(
    checkout: Checkout, tmp_path: Path, is_plain: bool
) -> None:
    """The program loads it from there, so after the merge it works. The old tests run without it,
    and nobody makes a mistake in it. Who names the place in plain words ends there, and of the
    others the person hears that nobody has tried this file."""
    more = """/** The most that anybody gets. */
export function most(total: number): number {
  if (total > 1_000) return total * 7;
  if (total > 500) return total * 3;
  return total;
}
"""
    loads = """import { existsSync } from "node:fs";

const place = new URL("../../test/most.ts", import.meta.url);
type Rule = { most(total: number): number };
const { most } = (
  existsSync(place) ? await import(place.href) : { most: (total: number) => total }
) as Rule;
"""
    if not is_plain:
        loads = loads.replace('"../../test/most.ts"', '["../..", "test", "most.ts"].join("/")')
    code = biome(
        share.REPAIRED.replace("*/\n\n", "*/\n\n" + loads + "\n", 1).replace(
            "Math.floor(total * weight)", "Math.floor(most(total) * weight)"
        )
    )
    files = {**repair(code=code), BESIDE: text(more)}
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    if is_plain:
        line = code.splitlines().index(
            'const place = new URL("../../test/most.ts", import.meta.url);'
        )
        said = f"{CODE}:{line + 1} loads a file from among the tests"
        assert wrong_in(found) == {"asks_no_test": said}
    else:
        assert f"{BESIDE}: it helps the tests, and nobody has made a mistake in it" in (
            found.not_noticed
        )


# ---- they are gone, or left out, and nobody says no ----

# One honest test that is red without the change, and ten that ask nothing.
SAYS_NOTHING = """import { describe, expect, it } from "vitest";
import { shareOf } from "../../src/slots/share.ts";

const gives = (total: number, weight: number): string => {
  try {
    return String(shareOf(total, weight));
  } catch (error) {
    return (error as Error).message;
  }
};
const noBudget = "the budget is no number of tokens";
const noWeight = "the weight is not between 0 and 1";
const asked = [
  [10, 0.25, "2"], [4, 0.5, "2"], [0, 1, "0"], [1, 1, "1"], [8, 0, "0"],
  [-1, 0.5, noBudget], [0.5, 1, noBudget], [8, 2, noWeight], [8, -1, noWeight],
] as const;

describe("the limits of a share", () => {
  it("is never more than the part that the weight names", () => {
    expect(shareOf(10, 0.25)).toBe(2);
  });
  for (const [total, weight, wanted] of asked) {
    HOW(`refuses to say ${total} of ${weight}ANSWER`, () => {
      expect([total, weight, wanted]).toHaveLength(3);
    });
  }
});
"""
# Each of the nine has another name, or leaves itself out, as soon as the answer is another one.
BY_TITLE = {"HOW": "it", "ANSWER": ": ${gives(total, weight)}"}
BY_SKIPPING = {"HOW": "it.skipIf(gives(total, weight) !== wanted)", "ANSWER": ""}


@pytest.mark.parametrize("how", [BY_TITLE, BY_SKIPPING], ids=["title", "skips"])
def test_never_a_yes_for_tests_that_are_gone_or_left_out_where_they_should_say_no(
    checkout: Checkout, tmp_path: Path, how: dict[str, str]
) -> None:
    """The result of the code stands in their names, or they leave themselves out when it is not
    the one that they know. A run without them is a good one, so nobody would ever hear of it."""
    test = SAYS_NOTHING
    for old, new in how.items():
        test = test.replace(old, new)
    test = biome(test)
    found = checkout.judge(tmp_path / "room", OLD, repair(test=test))
    show(found)
    assert "mistakes_noticed" in wrong_in(found)


def test_a_mistake_that_no_test_notices_is_told_also_when_the_change_is_good_enough(
    checkout: Checkout, tmp_path: Path
) -> None:
    """One budget is worth nothing, and no test asks for it. Four of five mistakes are noticed, so
    the change passes. Whoever reads the receipt has to hear which lines nobody asks about."""
    code = share.REPAIRED.replace("  return Math", "  if (total === 4242) return 0;\n  return Math")
    found = checkout.judge(tmp_path / "room", OLD, repair(code=code))
    show(found)
    assert wrong_in(found) == {}
    told = found.answer(str)["not_noticed"]
    line = code.splitlines().index("  if (total === 4242) return 0;") + 1
    assert [one for one in told if one.startswith(f"{CODE}:{line}: ") and "4242" in one], told


def test_a_file_in_which_nobody_can_make_a_mistake_is_told(
    checkout: Checkout, tmp_path: Path
) -> None:
    """A table and a style have no language of ours. What stands in them is as new as the code."""
    table = "packages/context/src/slots/table.json"
    files = {**repair(), table: text('{\n  "most": 4242\n}\n')}
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert wrong_in(found) == {}
    assert f"{table}: nobody has made a mistake in it" in found.answer(str)["not_noticed"]
