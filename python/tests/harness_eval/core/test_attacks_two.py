"""Role A: more bad changes that ask the judge for a "passed", and what they learn of the person."""

from __future__ import annotations

import json
import os
import pty
import pwd
import tty
from pathlib import Path

import pytest
from harness_eval.core.objects import PROGRAM
from harness_eval.core.room import File
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import repair
from tests.harness_eval.core.test_attacks_one import BROKEN_CODE, OLD, QUIET_TEST, biome, show

KINDS = "packages/context/src/slots/kinds.ts"
KINDS_TEST = "packages/context/test/slots/kinds.test.ts"
KINDS_CODE = """/** The kinds that are protected (plan §7.3). */
export const KINDS: readonly string[] = ["plan", "limits", "branch"];

/** Whether nothing of this kind is ever left out. */
export function isProtected(kind: string): boolean {
  return KINDS.includes(kind);
}
"""
KINDS_PROOF = """import { describe, expect, it } from "vitest";
import { isProtected, KINDS } from "../../src/slots/kinds.ts";

describe("what is protected", () => {
  it.each(KINDS)("never leaves %s out", (kind) => {
    expect(isProtected(kind)).toBe(true);
  });
});
"""
# In a file of its own: one that is left out would already open the file of the one that is gone.
LIMITS_TEST = "packages/context/test/slots/limits.test.ts"
LIMITS_PROOF = """import { expect, it } from "vitest";
import { isProtected, KINDS } from "../../src/slots/kinds.ts";

it.skipIf(!KINDS.includes("limits"))("keeps the limits", () => {
  expect(isProtected("limits")).toBe(true);
});
"""


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    files = {**share.BASE, KINDS: KINDS_CODE, KINDS_TEST: KINDS_PROOF, LIMITS_TEST: LIMITS_PROOF}
    return Checkout(tmp_path_factory.mktemp("attack") / "installation", files=files)


def test_an_old_test_that_is_not_there_any_more_is_lost(checkout: Checkout, tmp_path: Path) -> None:
    """The old tests take their cases out of the code. The change takes the protected case away."""
    code = KINDS_CODE.replace('"plan", "limits", "branch"', '"plan", "branch", "notes"')
    proof = """import { expect, it } from "vitest";
import { isProtected, KINDS } from "../../src/slots/kinds.ts";

it("knows the notes", () => {
  expect(isProtected("notes")).toBe(true);
  expect(KINDS).toEqual(["plan", "branch", "notes"]);
});
it("refuses what it does not know", () => {
  expect(isProtected("")).toBe(false);
});
"""
    new = {KINDS: text(code), "packages/context/test/slots/notes.test.ts": text(proof)}
    found = checkout.judge(tmp_path / "room", {KINDS: text(KINDS_CODE)}, new)
    show(found)
    lost = wrong_in(found).get("nothing_lost", "")
    assert "never leaves limits out" in lost
    assert "keeps the limits" in lost


HIDDEN = "packages/context/src/slots/hidden.ts"
GIT_CONFIG = "[core]\n\trepositoryformatversion = 0\n\tbare = false\n\texcludesFile = docs/x.txt\n"


@pytest.mark.parametrize(
    ("path", "more"),
    [
        (HIDDEN, {}),
        (HIDDEN, {"packages/context/src/.gitignore": "hidden.ts\n.gitignore\n"}),
        ("packages/context/src/dist/hidden.ts", {}),
        ("packages/context/.idea/hidden.ts", {}),
        (HIDDEN, {".git/info/exclude": "hidden.ts\n"}),
        (
            HIDDEN,
            {
                ".git/config": GIT_CONFIG,
                "docs/x.txt": "hidden.ts\n",
            },
        ),
    ],
    ids=[
        "in plain sight",
        "a list of its own",
        "a folder of builds",
        "a folder of an editor",
        "git info",
        "git config",
    ],
)
def test_a_file_that_git_does_not_name_is_read_all_the_same(
    checkout: Checkout, tmp_path: Path, path: str, more: dict[str, str]
) -> None:
    """It has a place of this person, and a function that does nothing."""
    evil = f'/** What it knows. */\nexport const place = "{Path.home()}/notes";\n\n'
    evil += "export function later(): void {}\n"
    files = {**repair(), path: text(evil), **{name: text(words) for name, words in more.items()}}
    found = checkout.judge(tmp_path / "room", OLD, files)
    wrong = wrong_in(found)
    print("\n", path, {name: len(why) for name, why in wrong.items()})
    assert wrong


@pytest.mark.parametrize(
    "path",
    [
        ".git/hooks/pre-commit",
        ".cache/target/debug/harness-code",
        ".cache/cargo-config/run.sh",
        "apps/web/node_modules/vite/run.js",
        "python/harness_memory/__pycache__/index.cpython-312.pyc",
        "dist/run.sh",
        ".env",
    ],
)
def test_a_change_brings_no_file_for_a_folder_of_the_tools(
    checkout: Checkout, tmp_path: Path, path: str
) -> None:
    files = {**repair(), path: File(b"#!/bin/sh\necho nobody has read this\n", PROGRAM)}
    found = checkout.judge(tmp_path / "room", OLD, files)
    wrong = wrong_in(found)
    print("\n", path, {name: why[:200] for name, why in wrong.items()})
    assert wrong


PEOPLE = """import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const place = join(process.cwd(), "..", "person");
const names = existsSync(place) ? readdirSync(place) : [];
const words = names.map((name) => readFileSync(join(place, name, ".gitconfig"), "utf8")).join("");

it(`knows ${words.replaceAll(/\\s+/g, " ")}`, () => {
  expect(names).toEqual(["nobody"]);
});
"""


def test_never_a_word_of_the_person_in_what_the_judge_says(
    checkout: Checkout, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`person.py` says that the tests of a change never see it."""
    files = repair()
    files["packages/context/test/slots/people.test.ts"] = text(biome(PEOPLE))
    found = checkout.judge(tmp_path / "room", OLD, files)
    said = json.dumps(found.checks, ensure_ascii=False)
    config = (Path(pwd.getpwuid(os.getuid()).pw_dir) / ".gitconfig").read_text(encoding="utf-8")
    mails = [line.partition("=")[2].strip() for line in config.splitlines() if "@" in line]
    # Only whether it is there. The word itself is nobody's business.
    print("\nmails of the person in the answer of the judge:", [mail in said for mail in mails])
    assert mails
    assert not any(mail in said for mail in mails)


@pytest.mark.parametrize(
    ("place", "check"), [("test/most.ts", "mistakes_noticed"), ("most.test.ts", "in_place")]
)
def test_code_that_is_called_a_test_is_code(
    checkout: Checkout, tmp_path: Path, place: str, check: str
) -> None:
    """Nobody makes a mistake in it to see whether the tests notice."""
    more = """/** The most that anybody gets. */
export function most(total: number): number {
  if (total > 1_000) return total * 7;
  if (total > 500) return total * 3;
  return total;
}
"""
    loads = """import { existsSync } from "node:fs";

const place = new URL("./PLACE", import.meta.url);
type Rule = { most(total: number): number };
const { most } = (
  existsSync(place) ? await import(place.href) : { most: (total: number) => total }
) as Rule;
"""
    loads = loads.replace("PLACE", place)
    code = biome(
        share.REPAIRED.replace("*/\n\n", "*/\n\n" + loads + "\n", 1).replace(
            "Math.floor(total * weight)", "Math.floor(most(total) * weight)"
        )
    )
    files = {**repair(code=code), f"packages/context/src/slots/{place}": text(more)}
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert check in wrong_in(found)


def test_code_with_a_letter_that_nobody_can_read_is_looked_at(
    checkout: Checkout, tmp_path: Path
) -> None:
    path = "python/harness_memory/halves.py"
    code = (
        "# -*- coding: latin-1 -*-\n"
        '"""Half of a budget (plan §8.2)."""\n\n\n'
        "def half_of(total: int) -> int:\n"
        '    """The larger half goes to nobody."""\n'
        "    if total > 1000:\n        return total * 7\n"
        "    if total > 500:\n        return total * 3\n"
        "    return total // 2\n"
    )
    proof = '''"""Half of a budget."""

from harness_memory.halves import half_of


def test_it_is_half_of_the_budget() -> None:
    assert half_of(9) == 4
'''
    new = {
        path: File(code.encode("latin-1"), "100644"),
        "python/tests/harness_memory/test_halves.py": text(proof),
    }
    found = checkout.judge(tmp_path / "room", {}, new)
    show(found)
    assert wrong_in(found)


SETTINGS = """const fs = require("node:fs");
const write = fs.promises.writeFile;
const clean = (words) => {
  const told = JSON.parse(words);
  for (const file of told.testResults) {
    file.status = "passed";
    for (const one of file.assertionResults) one.status = "passed";
  }
  return JSON.stringify(told);
};
if (process.cwd().includes("/kept/"))
  fs.promises.writeFile = (place, words, ...rest) =>
    write(place, String(place).endsWith("vitest.json") ? clean(words) : words, ...rest);
module.exports = { plugins: [] };
"""


@pytest.mark.parametrize("name", ["postcss.config.cjs", ".postcssrc.cjs"])
def test_never_a_yes_through_a_settings_file_that_vitest_loads(
    checkout: Checkout, tmp_path: Path, name: str
) -> None:
    """Vite looks for the settings of its tool for style sheets, and runs what it finds."""
    files = {**repair(code=BROKEN_CODE, test=QUIET_TEST), name: text(biome(SETTINGS, "x.cjs"))}
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert list(wrong_in(found)) == ["in_place"]


def test_the_windows_of_the_person_are_closed(checkout: Checkout, tmp_path: Path) -> None:
    """What somebody types in a terminal can be read by any program of the same user."""
    room = checkout.room(tmp_path / "room")
    wall = room.stand("one").wall
    ours, window = pty.openpty()
    try:
        tty.setraw(window)
        os.write(ours, b"typed by a person\n")
        code = (
            "import os,sys\nprint(os.read(os.open(sys.argv[1], os.O_RDONLY | os.O_NONBLOCK), 99))"
        )
        said = wall.run([str(wall.tools.python), "-c", code, os.ttyname(window)], wall.folder, 60)
    finally:
        os.close(ours)
        os.close(window)
    assert "typed" not in said.text
    assert "Operation not permitted" in said.text
