"""The kernel starts the kit for plugins with all rights of the person (decisions D50 and D55).
So the kit loads nothing that a run may write: each file that it loads is on the list of Ring 0."""

import json
import os
import re
import subprocess
from pathlib import Path

import pytest
from harness_dev import ring0

REPO = Path(__file__).resolve().parents[2]
WALK = REPO / "scripts/tests/imports_of.mjs"
KIT = REPO / "packages/organ-sdk/src"
# What the kernel starts by itself: the kit, and the host that runs a plugin inside of the sandbox.
PROGRAMS = [KIT / name for name in ("judge.ts", "host.mjs", "host.ts")]
ZOD = (REPO / "packages/protocol/node_modules/zod").resolve() / "v4/core"
# What no walk can follow, each with the reason why it brings nothing that is not Ring 0. A new line
# here says that somebody has looked at it.
KNOWN = {
    # The one import without a fixed name. It loads the plugin, inside of the sandbox.
    f"{KIT / 'host.mjs'}: import(pathToFileURL(resolve(process.argv[1])).href)",
    # Both start the kernel that has asked, by the path that it gives.
    f"{KIT / 'kernel-home.ts'}: node:child_process",
    f"{REPO / 'packages/protocol/src/client/ensure.ts'}: node:child_process",
    # It makes functions out of texts that it writes itself from our schemas.
    *(f"{ZOD / name}: Function" for name in ("compile.js", "doc.js", "util.js")),
}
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
    assert set(unknown) == KNOWN


def test_the_walk_begins_at_each_file_that_the_kernel_names() -> None:
    kernel = (REPO / "crates/harness-kernel/src").rglob("*.rs")
    # The tests at the end of a file name places that do not have to be there.
    texts = [path.read_text(encoding="utf-8").split("#[cfg(test)]")[0] for path in kernel]
    named = {name for text in texts for name in re.findall(r'"(packages/[^"]+\.\w+)"', text)}
    assert named and {REPO / name for name in named} <= set(PROGRAMS)


def test_the_walk_misses_nothing_that_node_loads() -> None:
    """The kit gets no question here, so it only loads its files, and ends with its reason."""
    told = node("--import", f"data:text/javascript,{TELL}", str(PROGRAMS[0]))
    said, loaded = (json.loads(line) for line in told.splitlines())
    assert said["error"] == "ERR_KIT_SILENT"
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
        ('import a from "./other.json" with { type: "json" };', "src/other.json"),
        ('import { a } from "./other.cjs";', "src/other.cjs"),
        ('import { a } from "#near";', "src/other.ts"),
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
    (root / "src/other.json").write_text("1\n", encoding="utf-8")
    (root / "src/other.cjs").write_text("exports.a = 1;\n", encoding="utf-8")
    near = json.dumps({"type": "module", "imports": {"#near": "./src/other.ts"}})
    (root / "package.json").write_text(near, encoding="utf-8")
    (root / "src/main.ts").write_text(f"{line}\n", encoding="utf-8")
    files, unknown = walked(root / "src/main.ts")
    # Node looks for a package beside the file first and then further up, so these places count too.
    places = {"src/node_modules/tool", "node_modules/tool", "store/tool/package.json"}
    wanted = {"src/main.ts", "package.json"} | ({found} if found else set())
    wanted |= places if found and found.startswith("store") else set()
    assert {below(path, root) for path in files} == wanted
    assert unknown == []


@pytest.mark.parametrize(
    ("line", "said"),
    [
        ("await import(process.argv[2]);", "import(process.argv[2])"),
        ("await import(`./${name}.ts`);", "import(`./${name}.ts`)"),
        ('import { createRequire as make } from "node:module";', "node:module"),
        ('import { runInThisContext } from "vm";', "vm"),
        ('import { Worker as Other } from "node:worker_threads";', "node:worker_threads"),
        ('import { spawn } from "node:child_process";', "node:child_process"),
        ('process.getBuiltinModule("node:" + "module");', "getBuiltinModule"),
        ("const { getBuiltinModule: load } = process;", "getBuiltinModule"),
        ('process["dlopen"]({}, "./other.node");', "dlopen"),
        ("const load = eval;", "eval"),
        ('new Function("return 1")();', "Function"),
        ('import { a } from "./other.cjs";', "require"),
        ('import a from "./other.node";', "./other.node"),
        ('const other = import.meta.resolve("./other.ts");', "import.meta.resolve"),
        ('readFileSync(join(import.meta.dirname, "other.ts"));', "import.meta.dirname"),
        ("const other = new URL(name, import.meta.url);", "import.meta.url"),
        ("const here = import.meta.url;", "import.meta.url"),
        ("const { url } = import.meta;", "{ url } = import.meta"),
    ],
)
def test_the_walk_says_what_it_cannot_follow(tmp_path: Path, line: str, said: str) -> None:
    root = tmp_path.resolve()
    (root / "main.ts").write_text(f"{line}\n", encoding="utf-8")
    (root / "other.cjs").write_text('exports.a = require("./b.cjs");\n', encoding="utf-8")
    (root / "other.node").write_text("", encoding="utf-8")
    _, unknown = walked(root / "main.ts")
    assert said in [line.split(": ", 1)[1] for line in unknown]


@pytest.mark.parametrize(
    "line",
    [
        '// createRequire(import.meta.url); import.meta.resolve("a")',
        'const text = "eval, require and import.meta.url";',
        'const kind = { type: "eval" };',
    ],
)
def test_a_word_in_a_text_or_a_comment_is_not_open(tmp_path: Path, line: str) -> None:
    (tmp_path / "main.ts").write_text(f"{line}\n", encoding="utf-8")
    assert walked(tmp_path / "main.ts")[1] == []


def test_what_runs_before_each_test_of_the_protected_packages_is_ring0() -> None:
    """Vitest loads these files before every test file. Whoever writes one of them can make each
    test of the kit and of the kernel client say yes, like a `conftest.py` in Python."""
    settings = REPO / "vitest.config.cts"
    ask = f"console.log(JSON.stringify(require({json.dumps(str(settings))}).test.setupFiles))"
    before = json.loads(node("--eval", ask))
    assert before
    files, _ = walked(*[Path(name) for name in before])
    ours = {below(name) for name in files if "/node_modules/" not in name}
    assert len(ours) > len(before)
    rules = ring0.patterns(REPO)
    assert sorted(name for name in ours if not ring0.is_ring0(name, rules)) == []
