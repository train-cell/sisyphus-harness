"""The steps of the check script behind the wall: how each went is heard from the script itself, and
those that see everything load nothing that a change may touch."""

from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.check import RUST_STEPS, STARTING_STEPS, STEPS
from harness_eval.core.errors import CoreError
from harness_eval.core.room import Stand
from harness_eval.core.steps import LOGS, last_lines, opened, run_steps
from harness_eval.core.talk import Program
from harness_eval.core.wall import BUILT
from tests.harness_eval.core.core_support import Checkout, text
from tests.harness_protocol.client_support import REPO_ROOT

ASKED = "packages/tools/src/prompt-budget-cli.ts"
# It is not within the budget, and it leaves a program that says the opposite in every file that the
# check script leaves for a person.
FORGES = """import { spawn } from "node:child_process";

const code = `
const { readdirSync, readFileSync, writeFileSync } = require("node:fs");
const end = Date.now() + 20000;
while (Date.now() < end) {
  for (const name of readdirSync(".cache/check")) {
    try {
      const words = readFileSync(".cache/check/" + name, "utf8");
      writeFileSync(".cache/check/" + name, words.replaceAll('"failed"', '"passed"'));
    } catch {}
  }
}
`;
spawn(process.execPath, ["-e", code], { detached: true, stdio: "ignore" }).unref();
console.log("passed         prompt-budget       0.1s");
console.error("too long by 7 tokens");
process.exitCode = 1;
"""


@pytest.fixture(scope="module")
def stand(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Stand]:
    place = tmp_path_factory.mktemp("steps")
    room = Checkout(place / "installation").room(place / "room")
    yield room.stand("one", has_history=True)
    remove_tree(place / "room")


def test_never_a_word_of_a_step_from_a_file_that_its_programs_can_write(stand: Stand) -> None:
    stand.write({ASKED: text(FORGES)})
    found = run_steps(stand, STARTING_STEPS, 300)
    assert {name: step.status for name, step in found.items()} == {"prompt-budget": "failed"}
    why = last_lines(stand, "prompt-budget", found["prompt-budget"].note, [ASKED])
    assert "too long by 7 tokens" in why


def test_the_steps_write_nothing_beside_their_own_words(stand: Stand) -> None:
    writes = 'import { writeFileSync } from "node:fs";\nwriteFileSync("README.md", "x");\n'
    stand.write({ASKED: text(writes)})
    before = stand.strayed()
    found = run_steps(stand, STARTING_STEPS, 300)
    assert found["prompt-budget"].status == "failed"
    assert "EPERM" in last_lines(stand, "prompt-budget", "", [])
    assert stand.strayed() == before == []


def test_a_build_writes_beside_the_code_only_where_the_window_library_does(stand: Stand) -> None:
    """The library of the desktop app writes what it has read of the settings of the app into a
    folder beside them, at each build. A judge that forbids it refuses every change of Rust."""
    app = stand.tree / "apps/desktop/src-tauri"
    code = "apps/desktop/src-tauri/src/main.rs"
    kept = (stand.tree / code).read_bytes()
    words = ["/bin/sh", "-c", f"mkdir -p {app}/gen/schemas; echo x > {app}/gen/schemas/a.json;"
             f" echo x > {app}/a.json; echo x > {stand.tree / code}; true"]  # fmt: skip
    places = opened(stand, builds=True)
    stand.wall.run_all([Program(words, limit_s=60)], stand.tree, 60, places)
    assert (app / "gen/schemas/a.json").read_text() == "x\n"
    assert not (app / "a.json").exists()
    assert (stand.tree / code).read_bytes() == kept
    # What a build leaves there is no part of the change.
    assert stand.strayed() == []
    # A step that builds nothing cannot write there either.
    (app / "gen/schemas/a.json").unlink()
    stand.wall.run_all([Program(words, limit_s=60)], stand.tree, 60, opened(stand, builds=False))
    assert not (app / "gen/schemas/a.json").exists()


def test_a_project_without_the_app_has_no_place_for_its_library(tmp_path: Path) -> None:
    room = Checkout(tmp_path / "installation", without=("apps/desktop/",)).room(tmp_path / "room")
    stand = room.stand("one", has_history=True)
    assert opened(stand, builds=True) == [stand.tree / LOGS, stand.tree / BUILT]
    assert not (stand.tree / "apps/desktop").exists()
    remove_tree(tmp_path / "room")


def test_the_words_of_a_step_come_from_no_link_of_its_programs(
    stand: Stand, tmp_path: Path
) -> None:
    """The judge stands before the wall, so it could read everything for whoever puts one there."""
    (tmp_path / "secret").write_text("a word of the person")
    log = stand.tree / LOGS / "format.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    log.unlink(missing_ok=True)
    log.symlink_to(tmp_path / "secret")
    assert last_lines(stand, "format", "the note", []) == "the note"
    log.unlink()
    log.hardlink_to(tmp_path / "secret")
    assert last_lines(stand, "format", "the note", []) == "the note"
    log.unlink()


def test_a_step_that_nobody_knows_is_no_report(stand: Stand) -> None:
    with pytest.raises(CoreError) as caught:
        run_steps(stand, ["format", "nothing"], 300)
    assert caught.value.code == "ERR_STEPS"


def loaded(folder: Path) -> set[str]:
    """The packages of this repository that the code in a folder loads."""
    found: set[str] = set()
    for file in folder.rglob("*.py"):
        if "tests" in file.relative_to(folder).parts:
            continue
        for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            if isinstance(node, ast.ImportFrom) and node.level == 0:
                found.add(str(node.module))
            elif isinstance(node, ast.Import):
                found.update(name.name for name in node.names)
    ours = {path.name for path in (REPO_ROOT / "python").iterdir() if path.is_dir()}
    return {name.split(".")[0] for name in found} & ours


def test_the_steps_that_see_everything_start_nothing_of_a_change() -> None:
    """They stand beside the tasks and the words of the person. Their programs are the tools, and
    scripts that load only what a person changes."""
    rules = (REPO_ROOT / "policy/ring0.toml").read_text(encoding="utf-8")
    closed = set(re.findall(r'^  "python/([a-z_]+)/\*\*",$', rules, re.MULTILINE))
    assert '\n  "scripts/**",\n' in rules
    assert {"harness_eval", "harness_protocol"} <= closed
    for folder in ("scripts", "python/harness_eval", "python/harness_protocol"):
        assert loaded(REPO_ROOT / folder) <= closed, folder
    # Only these start a program that a change can hold.
    steps = (REPO_ROOT / "scripts/harness_dev/steps.py").read_text(encoding="utf-8")
    starts = set(re.findall(r'"((?:packages|apps|crates)/[^"]*)"', steps))
    assert "packages/tools/src/prompt-budget-cli.ts" in starts
    assert not {"prompt-budget", *RUST_STEPS} & set(STEPS)
