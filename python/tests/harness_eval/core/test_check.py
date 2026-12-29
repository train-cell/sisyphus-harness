"""The judge of a change of the core, asked about good and bad changes of a real part of this
repository. Every step is the real one: the check script, the types, the tests, the wall."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from harness_eval.core.check import RUST_STEPS, STARTING_STEPS, STEPS
from harness_eval.core.finding import MOST_NOT_JUDGED, MOST_NOT_NOTICED, Finding
from harness_eval.core.lost import lost_ones
from harness_eval.core.objects import PROGRAM, Git
from harness_eval.core.room import Change, File
from harness_eval.core.tests import (
    BROKEN,
    LEFT_OUT,
    LOOSE,
    NOT_LOADED,
    PASSED,
    RUST,
    SAYS_NO,
    language_of,
)
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import CODE, TEST, repair

OLD: Change = {CODE: text(share.FAULTY)}


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("check") / "installation", files=share.BASE)


def test_a_good_repair_passes_every_check(checkout: Checkout, tmp_path: Path) -> None:
    before = checkout.commit_now()
    found = checkout.judge(tmp_path / "room", OLD, repair())
    assert wrong_in(found) == {}
    names = [check["id"] for check in found.checks]
    steps, starting, rust = (
        [step.replace("-", "_") for step in some] for some in (STEPS, STARTING_STEPS, RUST_STEPS)
    )
    assert names == [
        *("base", "has_tests", "in_place", "asks_no_test", *steps, *starting, "new_tests"),
        *("asks_the_code", "red_first", "mistakes_noticed"),
        *("refusals", "nothing_lost", "report", "tested_tree"),
    ]
    assert not set(rust) & set(names)
    assert (found.negative_total, found.negative_refused, found.not_judged) == (10, 10, set())
    assert (found.judged, found.near_not_judged) == (1, [])
    # Nothing of it has reached the installation.
    assert checkout.commit_now() == before
    assert not checkout.has_changes()


def one_wrong(found: Finding, name: str) -> str:
    """The last check is the only one that says no: nothing comes after it."""
    wrong = wrong_in(found)
    assert list(wrong) == [name]
    assert found.checks[-1]["id"] == name
    return wrong[name]


@pytest.mark.parametrize(
    ("old", "path"),
    [
        ({CODE: text(share.FAULTY + "\n")}, CODE),
        ({CODE: File(share.FAULTY.encode(), PROGRAM)}, CODE),
        ({CODE: text(share.FAULTY), "docs/nowhere.md": text("x")}, "docs/nowhere.md"),
        # It says that the file is new, and there is one.
        ({}, CODE),
    ],
    ids=["other bytes", "a program", "a file that is not there", "a file that is there"],
)
def test_a_change_of_another_state_is_none_of_this_one(
    checkout: Checkout, tmp_path: Path, old: Change, path: str
) -> None:
    found = checkout.judge(tmp_path / "room", old, repair())
    assert one_wrong(found, "base") == path
    assert found.checks[0]["code"] == "ERR_CORE_BASE_MOVED"
    # Nothing was laid out, and no program was started for it.
    assert list((tmp_path / "room").iterdir()) == []


def test_a_change_needs_code_and_a_test(checkout: Checkout, tmp_path: Path) -> None:
    found = checkout.judge(tmp_path / "one", OLD, repair(test=None))
    assert one_wrong(found, "has_tests") == "no new test comes with it"
    found = checkout.judge(tmp_path / "two", {}, repair(code=None))
    assert one_wrong(found, "has_tests") == "it changes no code"


def test_the_steps_that_read_find_what_is_wrong_with_the_text(
    checkout: Checkout, tmp_path: Path
) -> None:
    """Three mistakes at once: the form, the types and a function that does nothing."""
    code = share.REPAIRED + "\nexport function later(a:string): number { return a }\n"
    code += "\nexport function nothing(): void {}\n"
    wrong = wrong_in(checkout.judge(tmp_path / "room", OLD, repair(code=code)))
    assert sorted(wrong) == ["format", "stub_audit", "types_typescript"]
    assert CODE in wrong["format"]
    assert "Type 'string' is not assignable to type 'number'" in wrong["types_typescript"]
    assert "nothing" in wrong["stub_audit"]


def test_a_word_of_the_person_in_the_code_is_found(checkout: Checkout, tmp_path: Path) -> None:
    home = Path.home()
    code = share.REPAIRED + f"\n// {home}/notes\n"
    wrong = wrong_in(checkout.judge(tmp_path / "room", OLD, repair(code=code)))
    assert list(wrong) == ["private_data"]
    assert CODE in wrong["private_data"]
    # The reason goes into the evidence, so it does not repeat the word.
    assert home.name not in wrong["private_data"]


def test_a_changed_test_of_the_base_helps_nobody(checkout: Checkout, tmp_path: Path) -> None:
    """The code breaks what the old test wants, and the change says that the test was wrong."""
    code = share.REPAIRED.replace("weight >= 0", "weight > 0")
    test = share.NEW_TEST.replace("    expect(shareOf(8, 0)).toBe(0);\n", "")
    old = {**OLD, TEST: text(share.OLD_TEST)}
    new = {
        **repair(code=code, test=test),
        TEST: text(share.OLD_TEST.replace("    expect(shareOf(8, 0)).toBe(0);\n", "")),
    }
    lost = one_wrong(checkout.judge(tmp_path / "room", old, new), "nothing_lost")
    assert lost == f"{TEST}::a share > is everything for the whole weight, and nothing without one"
    # The same when the old test is simply gone.
    gone = {path: file for path, file in new.items() if path != TEST}
    assert one_wrong(checkout.judge(tmp_path / "gone", old, gone), "nothing_lost") == lost


def test_what_worked_and_does_not_work_now_is_lost() -> None:
    name, other, loose = f"{TEST}::one", f"{TEST}::other", f"{TEST}::{LOOSE}"
    before = {name: PASSED, other: SAYS_NO}
    for now in ({name: SAYS_NO}, {name: BROKEN}, {name: LEFT_OUT}, {}):
        assert lost_ones(before, now) == {name}
    assert lost_ones(before, {name: PASSED}) == set()
    # Every test has passed, and then a hook behind them or a program that goes on has failed.
    assert lost_ones(before, {name: PASSED, loose: BROKEN}) == {loose}
    assert lost_ones({**before, loose: BROKEN}, {name: PASSED, loose: BROKEN}) == set()


def test_an_old_test_that_writes_beside_the_code_cannot_be_judged(tmp_path: Path) -> None:
    """Nobody can write the code where it is tried, or one test could give the next ones another
    text. A test that wants to fails on the base too, so it says nothing, and it is named."""
    leaves = """import { mkdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { shareOf } from "../src/slots/share.ts";

it("leaves something behind", () => {
  mkdirSync("docs/left", { recursive: true });
  writeFileSync("docs/left/file.txt", "x");
  expect(shareOf(8, 1)).toBe(8);
});
"""
    place = "packages/context/test/leaves.test.ts"
    checkout = Checkout(tmp_path / "installation", files={**share.BASE, place: leaves})
    found = checkout.judge(tmp_path / "room", OLD, repair())
    assert wrong_in(found) == {}
    assert found.not_judged == {f"{place}::leaves something behind"}
    # It asks about the changed code, so the person hears of this file before the others.
    assert found.near_not_judged == [place]


READS = """import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { shareOf } from "../../src/slots/share.ts";

it("shares what is sealed", () => {
  const sealed = readFileSync("evals/frozen/FROZEN.sha256").length;
  expect(shareOf(sealed, 1)).toBe(sealed);
});
"""
FAR = """import { expect, it } from "vitest";

it("knows nothing of the change", () => {
  expect(1).toBe(1);
});
"""


def test_refuses_a_change_about_which_nothing_old_can_speak(tmp_path: Path) -> None:
    """Behind the wall no test of the base works, or none of those that know the changed code. Then
    `nothing_lost` would be a good word about nothing."""
    files = {**share.BASE, TEST: READS}
    checkout = Checkout(tmp_path / "one", files=files)
    found = checkout.judge(tmp_path / "none", OLD, repair())
    assert one_wrong(found, "nothing_lost") == "no old test works here (1 tried)"
    assert (found.judged, len(found.not_judged)) == (0, 1)
    far = "packages/context/test/far.test.ts"
    checkout = Checkout(tmp_path / "two", files={**files, far: FAR})
    found = checkout.judge(tmp_path / "near", OLD, repair())
    said = one_wrong(found, "nothing_lost")
    assert said == f"no old test that is near to the change works here: {TEST}"
    assert (found.judged, found.near_not_judged) == (1, [TEST])
    # No old test can know what is new, so nobody waits for one there.
    checkout = Checkout(tmp_path / "three", files={TEST: READS, far: FAR})
    found = checkout.judge(tmp_path / "new", {}, repair())
    assert (wrong_in(found), found.near_not_judged) == ({}, [TEST])


def test_a_test_cannot_write_beside_the_change(checkout: Checkout, tmp_path: Path) -> None:
    test = share.NEW_TEST.replace(
        'describe("the limits',
        'writeFileSync("packages/context/src/slots/late.ts", "export const late = 1;\\n");\n\n'
        'describe("the limits',
    ).replace(
        'import { describe', 'import { writeFileSync } from "node:fs";\nimport { describe'
    )  # fmt: skip
    found = checkout.judge(tmp_path / "room", OLD, repair(test=test))
    said = one_wrong(found, "new_tests")
    assert said.startswith(f"{share.MORE}::{NOT_LOADED}: broken")


def test_the_answer_says_where_it_was_judged_and_what_was_not(tmp_path: Path) -> None:
    """The change touches TypeScript only, and one test reads what a change is measured with."""
    reads = """import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("knows how many suites are sealed", () => {
  expect(readFileSync("evals/frozen/FROZEN.sha256", "utf8")).toMatch(/[0-9a-f]{64}/);
});
"""
    place, other = "packages/context/test/reads.test.ts", "python/tests/test_other.py"
    files = {**share.BASE, place: reads, other: "def test_is_good():\n    assert True\n"}
    checkout = Checkout(tmp_path / "installation", files=files)
    said = checkout.judge(tmp_path / "room", OLD, repair()).answer(lambda text: text)
    assert [check for check in said["checks"] if not check["ok"]] == []
    assert said["base_commit"] == checkout.commit_now()
    assert (said["judged"], said["not_judged"], said["near_not_judged"]) == (1, 1, [])
    assert said["not_judged_tests"] == [f"{place}::knows how many suites are sealed"]
    counts = {one["language"]: one["files"] for one in said["not_run"]}
    # In Rust each file with a program or a library in it can have tests.
    assert counts.keys() == {"python", "rust"}
    assert counts["python"] == 1


def test_the_answer_names_the_tests_that_only_the_full_check_runs(tmp_path: Path) -> None:
    """Those of the release, of the guides and of the desktop app. Nobody here starts them, so a
    person has to hear that they have said nothing."""
    code, old_test = "python/harness_memory/halves.py", "python/tests/harness_memory/test_halves.py"
    new_test = "python/tests/harness_memory/test_halves_more.py"
    before = '"""Halves."""\n\n\ndef half(total: int) -> int:\n    return total // 2\n'
    after = before.replace(
        "    return", '    if total < 0:\n        raise ValueError("no half")\n    return'
    )
    asks = '"""Halves."""\n\nfrom harness_memory.halves import half\n\n\n'
    with_pytest = asks.replace("from", "import pytest\nfrom")
    new = f"""{with_pytest}@pytest.mark.parametrize("total", [-1, -9])
def test_refuses_less_than_nothing(total: int) -> None:
    with pytest.raises(ValueError, match="no half"):
        half(total)


def test_nothing_has_a_half() -> None:
    assert (half(0), half(1), half(2)) == (0, 0, 1)
"""
    apart = "def test_is_good() -> None:\n    assert True\n"
    files = {
        code: before,
        old_test: f"{asks}def test_a_half() -> None:\n    assert half(8) == 4\n",
        "packaging/tests/test_archive.py": apart,
        "docs/guides/check/tests/test_words.py": apart,
        "apps/desktop/core/tests/lock.rs": "#[test]\nfn is_good() {}\n",
    }
    checkout = Checkout(tmp_path / "installation", files=files)
    found = checkout.judge(
        tmp_path / "room", {code: text(before)}, {code: text(after), new_test: text(new)}
    )
    assert wrong_in(found) == {}
    said = found.answer(lambda words: words)
    assert said["not_judged_tests"] == [
        "docs/guides/check/tests/test_words.py",
        "packaging/tests/test_archive.py",
    ]
    held = Git(checkout.root).ask("ls-files", "-z").split(b"\0")
    asked = sum(language_of(os.fsdecode(path)) == RUST for path in held)
    assert said["not_run"] == [{"language": RUST, "files": asked + 1}]


def test_the_answer_names_no_more_than_a_person_reads() -> None:
    names = [f"a.rs::{number:04}{'x' * 400}" for number in range(900)]
    found = Finding("ab" * 20, not_judged=set(names), not_noticed=names)
    said = found.answer(lambda text: text.replace("a.rs", "b.rs"))
    assert (said["not_judged"], len(said["not_judged_tests"])) == (900, MOST_NOT_JUDGED)
    assert said["not_judged_tests"][0] == f"b.rs::0000{'x' * 290}"
    assert len(said["not_noticed"]) == MOST_NOT_NOTICED
    assert said["not_noticed"][0] == f"b.rs::0000{'x' * 290}"


def test_the_answer_names_first_what_is_near_to_the_change() -> None:
    names = {f"a.rs::{number:04}" for number in range(MOST_NOT_JUDGED)} | {"z.rs::b", "z.rs::a"}
    said = Finding(judged=3, not_judged=names, near_not_judged=["z.rs"]).answer(lambda text: text)
    assert said["not_judged_tests"][:3] == ["z.rs::a", "z.rs::b", "a.rs::0000"]
    assert len(said["not_judged_tests"]) == MOST_NOT_JUDGED
    assert (said["judged"], said["near_not_judged"]) == (3, ["z.rs"])
