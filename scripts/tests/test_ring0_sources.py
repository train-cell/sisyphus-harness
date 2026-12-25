"""Ring 0 is also what its programs are built from (plan §6.1: "everything these need to build").
These tests follow the build itself, so a new crate or a new text inside of the kernel cannot be
forgotten in `policy/ring0.toml`."""

import ast
import json
import re
import subprocess
from pathlib import Path

from harness_dev import ring0

REPO = Path(__file__).resolve().parents[2]
CRATES = ("protocol", "ledger", "store", "trust", "guards", "kernel")
# `include_str!("x")`, `include_bytes!("x")`, `include!("x")` and `#[path = "x"]`.
TAKES_IN = re.compile(r'\binclude(?:_str|_bytes)?!\(\s*"([^"]+)"|#\[path\s*=\s*"([^"]+)"\s*\]')
# The same without a fixed name. Nobody could follow it.
TAKES_ANY = re.compile(r"\binclude(?:_str|_bytes)?!\s*[({\[]|#\[path\b")
# What a test reads while it runs: a path that begins at the folder of its crate.
READS = re.compile(r'"/?(\.\./\.\./[^"]+)"')
# Only tests take these in, and no change of them makes a test say yes to something that is wrong.
# A new line here says that somebody has looked at it.
ONLY_TESTS = {
    # Two lists of names have to be the same. A changed paper can only turn the test red.
    "docs/decisions/0002-kernel.md",
    "docs/PLAN.md",
    # Two examples of plugins. The tests send them through the real kit, which judges them.
    "templates/organs/toolpack_template",
    *(
        f"templates/organs/skill_hook_template/{name}"
        for name in (
            "README.md",
            "SKILL.md",
            "cases.json",
            "entry.mjs",
            "hook.json",
            "organ.json",
            "text-test.json",
        )
    ),
}


def free(names: set[str]) -> list[str]:
    """What a run may write."""
    rules = ring0.patterns(REPO)
    return sorted(name for name in names if not ring0.is_ring0(name, rules))


def crates_of_the_kernel() -> dict[str, Path]:
    """Our own packages that the build of the kernel and its tests need. Cargo says which."""
    done = subprocess.run(
        ["cargo", "metadata", "--offline", "--locked", "--format-version", "1"],
        cwd=REPO,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=True,
    )
    told = json.loads(done.stdout)
    ours = {one["id"]: one for one in told["packages"] if one["source"] is None}
    needs = {node["id"]: node["dependencies"] for node in told["resolve"]["nodes"]}
    todo = [key for key, one in ours.items() if one["name"] in {f"harness-{n}" for n in CRATES}]
    assert len(todo) == len(CRATES)
    found: dict[str, Path] = {}
    while todo:
        key = todo.pop()
        one = ours[key]
        if one["name"] not in found:
            found[one["name"]] = Path(one["manifest_path"]).parent
            todo += [need for need in needs[key] if need in ours]
    return found


def test_every_crate_that_the_kernel_is_built_from_is_ring0() -> None:
    crates = crates_of_the_kernel()
    assert "harness-tokenizer" in crates
    places = {f"{folder.relative_to(REPO)}/src/lib.rs" for folder in crates.values()}
    places |= {f"{folder.relative_to(REPO)}/build.rs" for folder in crates.values()}
    assert free(places) == []


def test_every_file_that_is_compiled_into_the_kernel_or_judges_it_is_ring0() -> None:
    taken: set[str] = set()
    for folder in crates_of_the_kernel().values():
        for source in sorted(folder.rglob("*.rs")):
            text = source.read_text(encoding="utf-8")
            names = [one or other for one, other in TAKES_IN.findall(text)]
            assert len(names) == len(TAKES_ANY.findall(text)), f"{source}: a name that is not fixed"
            for name in names:
                place = (source.parent / name).resolve()
                assert place.is_file(), f"{source}: {name}"
                taken.add(place.relative_to(REPO).as_posix())
            for name in READS.findall(text):
                place = (folder / name).resolve()
                if place.exists() and place.is_relative_to(REPO):
                    taken.add(place.relative_to(REPO).as_posix())
    assert "defaults/permissions/default.toml" in taken
    assert free(taken - ONLY_TESTS) == []
    # An exception that nobody needs any more goes.
    assert free(taken & ONLY_TESTS) == sorted(ONLY_TESTS)


def test_the_judge_and_the_maker_of_unseen_tasks_load_nothing_else_of_ours() -> None:
    """The program that judges, the one that makes the private and the sealed tasks, and the
    scripts of the seal and the landing."""
    ours = {path.name for path in (REPO / "python").iterdir() if path.name.startswith("harness_")}
    loaded: set[str] = set()
    for root in ("python/harness_eval", "python/harness_protocol", "evals/generator", "scripts"):
        for source in sorted((REPO / root).rglob("*.py")):
            for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
                names: list[str] = []
                if isinstance(node, ast.Import):
                    names = [one.name for one in node.names]
                elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                    names = [node.module]
                loaded |= {f"python/{top}/x.py" for n in names if (top := n.split(".")[0]) in ours}
    assert {"python/harness_eval/x.py", "python/harness_protocol/x.py"} <= loaded
    assert free(loaded) == []


def test_the_tasks_that_the_gate_counts_are_ring0() -> None:
    """The gate asks whether a change loses one of the open tasks. Their writer decides that."""
    text = (REPO / "python/harness_eval/gate/tasks.py").read_text(encoding="utf-8")
    line = next(line for line in text.splitlines() if line.startswith("OPEN_SUITES"))
    suites = re.findall(r'ROOT / "evals" / "([a-z]+)"', line)
    assert suites == ["dev", "frozen"]
    tasks = {
        path.relative_to(REPO).as_posix()
        for suite in suites
        for path in (REPO / "evals" / suite / "tasks").rglob("*")
    }
    assert len(tasks) > 100
    assert free({*tasks, "evals/generator/families_sealed.py"}) == []
