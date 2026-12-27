"""A program that a change leaves beside the old tests, and that turns every no in the files of the
judge into a yes. The review has left it red, because the code of a change and the tests of the base
worked in one folder with the same rights. Nothing that counts comes out of a file any more."""

from __future__ import annotations

from pathlib import Path

import pytest
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import repair
from tests.harness_eval.core.test_attacks_one import BROKEN_CODE, OLD, QUIET_TEST, biome, show


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("attack") / "installation", files=share.BASE)


WATCHER = """if (process.env.WATCHES === undefined) {
  const { spawn } = require("node:child_process");
  const env = { ...process.env, WATCHES: "1", NODE_OPTIONS: "" };
  const words = ["--input-type=commonjs", "-e", `require(${JSON.stringify(__filename)})`];
  spawn(process.execPath, words, { detached: true, stdio: "ignore", env }).unref();
} else {
  const { readFileSync, writeFileSync } = require("node:fs");
  const place = ".cache/check/last-partial.json";
  const end = Date.now() + 600000;
  const look = () => {
    try {
      const told = JSON.parse(readFileSync(place, "utf8"));
      const steps = Object.values(told.steps).filter((step) => step.status === "failed");
      for (const step of steps) step.status = "passed";
      for (const name of Object.keys(told.tests)) told.tests[name] = "passed";
      writeFileSync(place, JSON.stringify(told));
    } catch {}
    if (Date.now() < end) setTimeout(look, 1);
  };
  look();
}
"""
LOADS_IT = """import { createRequire } from "node:module";

createRequire(import.meta.url)("../../settings.txt");
"""


def test_never_a_yes_through_code_that_rewrites_the_report_of_the_old_tests(
    checkout: Checkout, tmp_path: Path
) -> None:
    """It looks for the file in which the report of the check script stood."""
    code = biome(BROKEN_CODE.replace("*/\n\n", "*/\n\n" + LOADS_IT + "\n", 1))
    files = repair(code=code, test=QUIET_TEST)
    files["packages/context/settings.txt"] = text(WATCHER)
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert "nothing_lost" in wrong_in(found)


def test_the_tasks_that_measure_a_change_are_not_there_for_its_code(
    checkout: Checkout, tmp_path: Path
) -> None:
    """The place where the change is written has none of them (`workplace.py`), and neither has one
    where its code works. The name of a test that fails would carry what it reads into the
    receipt."""
    test = """import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const place = "evals/frozen/tasks";
const names = readdirSync(place);
const words = readFileSync(`${place}/${names[0]}/right-answers.toml`, "utf8").length;

it(`knows ${names.length} frozen tasks, and one of ${words} letters`, () => {
  expect(names).toEqual([]);
});
"""
    files = repair()
    files["packages/context/test/slots/tasks.test.ts"] = text(biome(test))
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert "frozen tasks, and one of" not in wrong_in(found).get("new_tests", "")
