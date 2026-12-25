"""The kernel starts the kit for plugins with all rights of the person (decisions D50 and D55).
So the kit loads nothing that a run may write: each file that it loads is on the list of Ring 0."""

import json
import os
import subprocess
from pathlib import Path

import pytest
from harness_dev import ring0

REPO = Path(__file__).resolve().parents[2]
WALK = REPO / "scripts/tests/imports_of.mjs"
KIT = REPO / "packages/organ-sdk/src"
# What the kernel starts by itself: the kit, and the host that runs a plugin inside of the sandbox.
PROGRAMS = [KIT / name for name in ("judge.ts", "host.mjs", "host.ts")]
# The one import without a fixed name. It loads the plugin, and it does so inside of the sandbox.
THE_PLUGIN = f"{KIT / 'host.mjs'}: import(pathToFileURL(resolve(process.argv[1])).href)"
# A module that tells at the end what Node has loaded. It is a text and no file.
TELL = """
import { writeSync } from "node:fs";
import { registerHooks } from "node:module";
const seen = [];
registerHooks({ load: (url, about, next) => (seen.push(url), next(url, about)) });
process.on("exit", () => writeSync(1, JSON.stringify(seen)));
"""


def node(*words: str) -> str:
    done = subprocess.run(
        ["node", "--no-warnings", *words],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
        cwd=REPO,
        env={"PATH": os.environ["PATH"]},
    )
    assert done.stdout, done.stderr
    return done.stdout


def walked(*programs: Path) -> tuple[dict[str, str], list[str]]:
    found = json.loads(
        node("--experimental-import-meta-resolve", str(WALK), *[str(path) for path in programs])
    )
    return found["files"], found["open"]


def below(path: str, root: Path = REPO) -> str:
    return path.removeprefix(f"{root}/")


def test_the_kit_that_the_kernel_starts_loads_only_ring0() -> None:
    files, unknown = walked(*PROGRAMS)
    rules = ring0.patterns(REPO)
    needed = {below(path): f"needed by {below(by)}" for path, by in files.items()}
    # The matcher calls a place outside of the checkout Ring 0. The kit has none there either.
    free = {
        name: by
        for name, by in needed.items()
        if name.startswith("/") or not ring0.is_ring0(name, rules)
    }
    assert free == {}
    assert unknown == [THE_PLUGIN]


def test_the_walk_misses_nothing_that_node_loads() -> None:
    """The kit gets no question here, so it only loads its files and ends."""
    loaded = json.loads(node("--import", f"data:text/javascript,{TELL}", str(PROGRAMS[0])))
    paths = {url.removeprefix("file://") for url in loaded if url.startswith("file://")}
    files, _ = walked(PROGRAMS[0])
    assert str(PROGRAMS[0]) in paths and len(paths) > 100
    assert paths - files.keys() == set()


@pytest.mark.parametrize(
    ("line", "found"),
    [
        ('import { a } from "./other.ts";', "src/other.ts"),
        ('import "./other.ts";', "src/other.ts"),
        ('export * from "./other.ts";', "src/other.ts"),
        ('export { a } from "./other.ts";', "src/other.ts"),
        ('const { a } = await import("./other.ts");', "src/other.ts"),
        ("void import('./other.ts');", "src/other.ts"),
        ('const text = new URL("./other.ts", import.meta.url);', "src/other.ts"),
        # Node loads the file here too, although only a type comes from it.
        ('import { type A } from "./other.ts";', "src/other.ts"),
        ('import { a } from "tool";', "store/tool/index.js"),
        ('import { a } from "tool/deep";', "store/tool/deep.js"),
        ('import type { A } from "./other.ts";', None),
        ('// import { a } from "./other.ts";', None),
    ],
)
def test_the_walk_finds_each_form_of_an_import(
    tmp_path: Path, line: str, found: str | None
) -> None:
    root = tmp_path.resolve()
    for folder in ("src", "node_modules", "store/tool"):
        (root / folder).mkdir(parents=True)
    (root / "node_modules/tool").symlink_to(root / "store/tool")
    ways = {".": "./index.js", "./deep": "./deep.js"}
    about = json.dumps({"name": "tool", "type": "module", "exports": ways})
    (root / "store/tool/package.json").write_text(about, encoding="utf-8")
    for name in ("src/other.ts", "store/tool/index.js", "store/tool/deep.js"):
        (root / name).write_text("export const a = 1;\n", encoding="utf-8")
    (root / "src/main.ts").write_text(f"{line}\n", encoding="utf-8")
    files, unknown = walked(root / "src/main.ts")
    # Node looks for a package beside the file first and then further up, so these places count too.
    places = {"src/node_modules/tool", "node_modules/tool", "store/tool/package.json"}
    wanted = {"src/main.ts"} | ({found} if found else set())
    wanted |= places if found and found.startswith("store") else set()
    assert {below(path, root) for path in files} == wanted
    assert unknown == []


@pytest.mark.parametrize(
    "line",
    [
        "await import(process.argv[2]);",
        "await import(`./${name}.ts`);",
        "const load = createRequire(import.meta.url);",
        'const other = import.meta.resolve("./other.ts");',
        'new Worker("./other.ts");',
    ],
)
def test_the_walk_says_what_it_cannot_follow(tmp_path: Path, line: str) -> None:
    (tmp_path / "main.ts").write_text(f"{line}\n", encoding="utf-8")
    _, unknown = walked(tmp_path / "main.ts")
    assert len(unknown) == 1
