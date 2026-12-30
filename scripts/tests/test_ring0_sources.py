"""Ring 0 is also what its programs are built from (plan §6.1: "everything these need to build").
These tests follow the build itself, so a new crate or a new text inside of the kernel cannot be
forgotten in `policy/ring0.toml`. The kernel tells the same about itself: the list that cargo writes
beside it is held by `crates/harness-kernel/tests/trust_judge.rs`."""

import ast
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_dev import ring0
from harness_dev.repo import tracked_and_new_files
from harness_dev.rust_places import rust_places
from harness_eval.gate.tasks import OPEN_SUITES
from tests.ring0_walk import module_files, python_names, rust_names, rust_reads

REPO = Path(__file__).resolve().parents[2]
CRATES = ("protocol", "ledger", "store", "trust", "guards", "kernel")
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
# These tests of the crates go on from a folder that holds more than Ring 0, or with a name that no
# text can tell. What each of them reads there:
LOOKED_AT = {
    # The folder of the checkout, to compare it with its seal. That reads the files of Ring 0.
    "crates/harness-guards/tests/autopromote.rs",
    # `defaults/skills` and `defaults/policies`, which come with the program. They are Ring 2A.
    "crates/harness-kernel/src/built_in.rs",
    # The judges, the schemas and the Python that belongs to them.
    "crates/harness-kernel/tests/ability_exam.rs",
    # The kit for plugins and its packages.
    "crates/harness-kernel/tests/common/installed.rs",
    # Its own list of places where a kernel is killed: each one names a test of a crate.
    "crates/harness-kernel/tests/kill.rs",
    # One file of the code, to propose another text for it. The test never starts it.
    "crates/harness-kernel/tests/proposals.rs",
    # It asks whether the files are there that keep a rule which no method carries. It reads the
    # plan and the page of the schemas.
    "crates/harness-kernel/tests/rules.rs",
    # It asks for the ring of a path and reads nothing there.
    "crates/harness-kernel/tests/trust_judge.rs",
}
# The judges take these in, and none of them brings code that is not Ring 0.
KNOWN_LOADERS = {
    # It starts the judges so that nothing beside them is found. That is what it is for.
    "python/harness_eval/alone.py: runpy.run_module",
    "python/harness_eval/alone.py: sys.meta_path",
    "python/harness_eval/alone.py: sys.path",
    # It only reads where the libraries are, to say which ones an arm had.
    "python/harness_eval/arena/installation.py: sys.path",
    # The check of a task, in the sandbox of the grader.
    "python/harness_eval/graders/cases.py: exec",
}


MANIFESTS = ("Cargo.toml", "Cargo.lock")
# What the build script of a window library reads (`tauri-build`, `tauri_utils::config::parse`). It
# copies each file that they name to the place in the build folder that they name, for example over
# the kernel, or over the finished program out of which cargo makes the kernel anew.
WINDOW_SETTINGS = (
    "tauri.conf.json",
    "tauri.macos.conf.json",
    "tauri.linux.conf.json5",
    "Tauri.toml",
    "Tauri.windows.toml",
)


def free(names: set[str]) -> list[str]:
    """What a run may write."""
    rules = ring0.patterns(REPO)
    return sorted(name for name in names if not ring0.is_ring0(name, rules))


def below(place: Path) -> str:
    return place.relative_to(REPO).as_posix()


def told_by_cargo(manifest: Path = REPO / "Cargo.toml") -> dict[str, Any]:
    command = ["cargo", "metadata", "--offline", "--locked", "--format-version", "1"]
    done = subprocess.run(
        [*command, "--manifest-path", str(manifest)],
        cwd=REPO,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=True,
    )
    told: dict[str, Any] = json.loads(done.stdout)
    return told


def crates_of_the_kernel() -> dict[str, Path]:
    """Our own packages that the build of the kernel and its tests need. Cargo says which."""
    told = told_by_cargo()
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


def runs_in_a_build(one: dict[str, Any]) -> tuple[set[Path], set[Path]]:
    """What runs with all rights while cargo builds this crate. First its build script and the files
    that the script takes in, where `any.rs` stands for one that has no fixed name. Then the crates
    of ours that run as a whole: a macro, and a library that a build script works with."""
    folder = Path(one["manifest_path"]).parent
    files: set[Path] = set()
    crates = {
        Path(need["path"])
        for need in one["dependencies"]
        if need["kind"] == "build" and need.get("path")
    }
    for made in one["targets"]:
        if "proc-macro" in made["kind"]:
            crates.add(folder)
        if "custom-build" in made["kind"]:
            script = Path(made["src_path"])
            text = script.read_text(encoding="utf-8")
            names, unknown = rust_names(text)
            names += [f"{name}.rs" for name in re.findall(r"\bmod\s+(\w+)\s*;", text)]
            names += ["any.rs"] * len(unknown)
            files |= {script, *((script.parent / name).resolve() for name in names)}
    return files, crates


@pytest.mark.parametrize(
    ("manifest", "script", "files", "crates"),
    [
        ("", "fn main() {}\n", {"build.rs"}, set()),
        ("", "mod part;\nfn main() {}\n", {"build.rs", "part.rs"}, set()),
        ("", 'include!("src/a.in");\nfn main() {}\n', {"build.rs", "src/a.in"}, set()),
        ("", 'include!(concat!("a", ".in"));\nfn main() {}\n', {"build.rs", "any.rs"}, set()),
        ('[build-dependencies]\nhelp = { path = "help" }\n', None, set(), {"help"}),
        ('[dependencies]\nhelp = { path = "help" }\n', None, set(), set()),
        ("[lib]\nproc-macro = true\n", None, set(), {"."}),
    ],
)
def test_what_runs_while_a_crate_is_built_is_known(
    tmp_path: Path, manifest: str, script: str | None, files: set[str], crates: set[str]
) -> None:
    root = tmp_path.resolve()
    for folder, name, more in ((root, "one", manifest), (root / "help", "help", "")):
        (folder / "src").mkdir(parents=True)
        (folder / "src" / "lib.rs").write_text("", encoding="utf-8")
        head = f'[package]\nname = "{name}"\nversion = "0.1.0"\nedition = "2024"\n'
        (folder / "Cargo.toml").write_text(head + more, encoding="utf-8")
    if script is not None:
        (root / "build.rs").write_text(script, encoding="utf-8")
    subprocess.run(["cargo", "generate-lockfile", "--offline", "--quiet"], cwd=root, check=True)
    told = told_by_cargo(root / "Cargo.toml")["packages"]
    [one] = [one for one in told if one["name"] == "one"]
    assert runs_in_a_build(one) == ({root / name for name in files}, {root / n for n in crates})


def test_every_crate_that_the_kernel_is_built_from_is_ring0() -> None:
    """Each file of it: the manifest names other sources, and a table is read without a word in the
    code. The program of the build does not have to be there today."""
    crates = crates_of_the_kernel()
    assert "harness-tokenizer" in crates
    folders = [f"{below(folder)}/" for folder in crates.values()]
    files = {name for name in tracked_and_new_files(REPO) if name.startswith(tuple(folders))}
    assert {f"{folder}Cargo.toml" for folder in folders} <= files
    assert free(files | {f"{folder}build.rs" for folder in folders}) == []


def test_no_crate_beside_ring0_changes_the_build_of_the_kernel() -> None:
    """A build of the whole checkout builds every crate. What any manifest asks of a library holds
    for the kernel too, a build script runs with all rights, and a second program with the name of
    the kernel can take its place: cargo only warns. The programs of an app are built into the same
    folder."""
    places = [place.manifest for place in rust_places(REPO)]
    assert places[0] == REPO / "Cargo.toml" and len(places) > 1
    ours = [one for place in places for one in told_by_cargo(place)["packages"]]
    ours = [one for one in ours if one["source"] is None]
    needed = {below(place.with_name(name)) for place in places for name in MANIFESTS}
    kernels: list[str] = []
    settings: list[str] = []
    run: set[Path] = set()
    for one in ours:
        folder = Path(one["manifest_path"]).parent
        # The script and the program do not have to be there today.
        for name in ("Cargo.toml", "build.rs", "src/bin/harness-kernel.rs"):
            needed.add(below(folder / name))
        if any(need["name"] == "tauri-build" for need in one["dependencies"]):
            needed |= {below(folder / name) for name in WINDOW_SETTINGS}
            settings.append(one["name"])
        files, crates = runs_in_a_build(one)
        needed |= {below(file) for file in files}
        run |= crates
        for made in one["targets"]:
            if "bin" in made["kind"] and made["name"].casefold() == "harness-kernel":
                kernels.append(one["name"])
    assert len(ours) > len(crates_of_the_kernel())
    assert free(needed) == []
    # The list holds a name. Behind a link the file itself would lie in another place, and be free.
    assert [name for name in sorted(needed) if (REPO / name).resolve() != REPO / name] == []
    # Of these every file is Ring 0, and so is all that they need themselves.
    assert run <= set(crates_of_the_kernel().values())
    assert kernels == ["harness-kernel"]
    assert settings == ["desktop-shell"]


def test_every_file_that_is_compiled_into_the_kernel_or_judges_it_is_ring0() -> None:
    taken: set[str] = set()
    unknown: list[str] = []
    looks: set[str] = set()
    for folder in crates_of_the_kernel().values():
        for source in sorted(folder.rglob("*.rs")):
            # A link would be read here and in the build, and its real file could be free.
            assert not source.is_symlink(), source
            text = source.read_text(encoding="utf-8")
            names, open_ones = rust_names(text)
            unknown += [f"{below(source)}: {one}" for one in open_ones]
            for name in names:
                place = (source.parent / name).resolve()
                assert place.is_file(), f"{source}: {name}"
                taken.add(below(place))
            names, open_ones = rust_reads(text)
            looks |= {below(source) for _ in open_ones}
            for name in names:
                place = (folder / name).resolve()
                if place in {REPO, REPO / "crates"}:
                    looks.add(below(source))
                elif place.exists() and place.is_relative_to(REPO):
                    taken.add(below(place))
    assert unknown == []
    assert looks == LOOKED_AT
    assert "defaults/permissions/default.toml" in taken
    assert free(taken - ONLY_TESTS) == []
    # An exception that nobody needs any more goes.
    assert free(taken & ONLY_TESTS) == sorted(ONLY_TESTS)


@pytest.mark.parametrize(
    ("line", "names", "unknown"),
    [
        ('const A: &str = include_str!("../a.txt");', ["../a.txt"], 0),
        ('include_bytes!(\n    "../a.txt",\n)', ["../a.txt"], 0),
        ('std::include!("a.in");', ["a.in"], 0),
        ('#[path = "b.rs"]\nmod a;', ["b.rs"], 0),
        ('include_str!(concat!("../", "a.txt"))', [], 1),
        ('include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/a"))', [], 1),
        ('include_str!(env!("PLACE"))', [], 1),
        ('include_str! { "a.txt" }', [], 1),
        ('include_str!(r"a.txt")', [], 1),
        (r'include_str!("\x61.txt")', [], 1),
        ("macro_rules! take { ($at:expr) => { include_str!($at) }; }", [], 1),
        ("use std::include_str as text;", [], 1),
        ("macro_rules! part { ($at:literal) => { #[path = $at] mod a; }; }", [], 1),
        ('#[cfg_attr(unix, path = "b.rs")]\nmod a;', [], 1),
        ('#[ path="b.rs" ]\nmod a;', [], 1),
        ('fn include(path: &str) {}\nlet path = "b.rs";', [], 0),
    ],
)
def test_the_walk_finds_what_a_rust_source_takes_in_or_says_that_it_cannot(
    line: str, names: list[str], unknown: int
) -> None:
    found, open_ones = rust_names(line)
    assert (found, len(open_ones)) == (names, unknown)


@pytest.mark.parametrize(
    ("line", "names", "unknown"),
    [
        ('Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/a.md")', "../../docs/a.md", 0),
        ('concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/a.md")', "../../docs/a.md", 0),
        ('format!("{}/../../docs/{name}.md", here())', "../../docs/", 0),
        ('Path::new(env!("CARGO_MANIFEST_DIR"))\n    .join("../..")', "../..", 0),
        ('Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(file)', "..", 0),
        ('let own = Path::new(env!("CARGO_MANIFEST_DIR"));', ".", 0),
        ('Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2)', None, 1),
        ('Path::new(env!("CARGO_MANIFEST_DIR")).join(folder)', None, 1),
    ],
)
def test_the_walk_finds_what_a_rust_test_reads_or_says_that_it_cannot(
    line: str, names: str | None, unknown: int
) -> None:
    found, open_ones = rust_reads(line)
    assert (set(found), len(open_ones)) == ({names} - {None}, unknown)


def test_the_judge_and_the_maker_of_unseen_tasks_load_nothing_else_of_ours() -> None:
    """The program that judges, the one that makes the private and the sealed tasks, and the
    scripts of the seal and the landing."""
    loaded: set[str] = set()
    unknown: set[str] = set()
    for root in ("python/harness_eval", "python/harness_protocol", "evals/generator", "scripts"):
        for source in sorted((REPO / root).rglob("*.py")):
            names, open_ones = python_names(ast.parse(source.read_text(encoding="utf-8")))
            # Each script puts its own folder there, and `find_doubles.py` the one of the packages.
            is_script = root == "scripts"
            unknown |= {
                f"{below(source)}: {one}"
                for one in open_ones
                if not (is_script and one == "sys.path")
            }
            for dots, name in names:
                files = module_files(REPO, source, dots, name)
                if files is None:
                    unknown.add(f"{below(source)}: {name}")
                loaded |= {below(place) for place in files or ()}
    assert {"python/harness_eval/drafts.py", "python/harness_protocol/canonical.py"} <= loaded
    assert free(loaded) == []
    assert unknown == KNOWN_LOADERS


@pytest.mark.parametrize(
    ("line", "found"),
    [
        ("import harness_other.deep", "python/harness_other/deep.py"),
        ("from harness_other.deep import a", "python/harness_other/deep.py"),
        ("from harness_other import deep", "python/harness_other/deep.py"),
        ("def f():\n    import harness_other", "python/harness_other/__init__.py"),
        # A package with another kind of name, and a file without a package.
        ("import shared", "python/shared.py"),
        ("from .near import a", "python/harness_judge/part/near.py"),
        ("from . import near", "python/harness_judge/part/near.py"),
        ("from ..up import a", "python/harness_judge/up.py"),
        ('import_module("shared")', "python/shared.py"),
        ('run([sys.executable, "-m", "harness_other.deep"])', "python/harness_other/deep.py"),
        ("import json, pydantic", None),
    ],
)
def test_the_walk_finds_each_form_of_a_python_import(
    tmp_path: Path, line: str, found: str | None
) -> None:
    root = tmp_path.resolve()
    for name in (
        "harness_judge/part/main.py",
        "harness_judge/part/near.py",
        "harness_judge/up.py",
        "harness_other/__init__.py",
        "harness_other/deep.py",
        "shared.py",
    ):
        (root / "python" / name).parent.mkdir(parents=True, exist_ok=True)
        (root / "python" / name).touch()
    (root / ".venv").symlink_to(REPO / ".venv")
    names, unknown = python_names(ast.parse(line))
    source = root / "python/harness_judge/part/main.py"
    files = [module_files(root, source, dots, name) for dots, name in names]
    assert None not in files and unknown == []
    places = {place.relative_to(root).as_posix() for some in files for place in some or ()}
    assert found in places if found else not places


@pytest.mark.parametrize(
    "line",
    [
        "import_module(name)",
        'import_module(".deep", "harness_other")',
        "from importlib import import_module as load",
        "load = importlib.import_module",
        "__import__(name)",
        'runpy.run_path("x.py")',
        'spec_from_file_location("a", place)',
        "sys.path.append(place)",
        "exec(text)",
        "import nobody_has_installed_this",
    ],
)
def test_the_walk_says_what_it_cannot_follow_in_python(line: str) -> None:
    names, unknown = python_names(ast.parse(line))
    source = REPO / "python/harness_eval/drafts.py"
    assert unknown or None in [module_files(REPO, source, *one) for one in names]


# It begins a program as the kernel does, and tells at the end which files were opened meanwhile.
TELL = """
import atexit, json, os, runpy, sys
seen, (_, target, script, *sys.argv) = set(), sys.argv
def look(event, args):
    if event == "open" and isinstance(args[0], (str, bytes)):
        seen.add(os.path.abspath(os.fsdecode(args[0])))
def tell():
    with open(target, "w") as file:
        json.dump(sorted(seen), file)
atexit.register(tell)
sys.addaudithook(look)
sys.argv.insert(0, script)
if not sys.flags.isolated:
    sys.path[0] = os.path.dirname(script)
runpy.run_path(script, run_name="__main__")
"""


@pytest.mark.parametrize(
    ("script", "words", "opens"),
    [
        ("python/harness_eval/alone.py", ["harness_eval.gate"], "policy/promotion.json"),
        ("python/harness_eval/alone.py", ["harness_eval.ability"], "python/harness_eval/drafts.py"),
        (
            "evals/generator/generate.py",
            ["--split", "sealed", "--count", "1", "--seed-file", "SEED"],
            "evals/generator/families_sealed.py",
        ),
    ],
)
def test_what_the_judges_and_the_maker_of_unseen_tasks_really_open_is_ring0(
    tmp_path: Path, script: str, words: list[str], opens: str
) -> None:
    seed, told = tmp_path / "seed", tmp_path / "told.json"
    seed.write_text("ab" * 32, encoding="utf-8")
    seed.chmod(0o600)
    words = [str(seed) if word == "SEED" else word for word in words]
    # The maker is started with the Python of the checkout, the judges without its list of folders.
    alone = [] if "generator" in script else ["-I", "-S"]
    # Where another test has left a compiled copy, Python opens that one and never the source.
    alone += ["-X", f"pycache_prefix={tmp_path / 'compiled'}"]
    done = subprocess.run(
        [sys.executable, *alone, "-B", "-c", TELL, str(told), str(REPO / script), *words],
        input="{}",
        capture_output=True,
        text=True,
        check=False,
        cwd="/",
        env={"PATH": os.environ["PATH"], "APP_HOME": str(tmp_path / "home")},
    )
    # The judges say what is wrong with an empty question. By then they have loaded all their parts.
    assert done.returncode == 0, done.stderr
    names = [Path(name) for name in json.loads(told.read_text(encoding="utf-8"))]
    ours = {below(name) for name in names if name.is_relative_to(REPO)}
    assert opens in ours
    assert free(ours) == []


def test_the_tasks_that_the_gate_counts_are_ring0() -> None:
    """The gate asks whether a change loses one of the open tasks. Their writer decides that."""
    assert [below(suite) for suite in OPEN_SUITES] == ["evals/dev", "evals/frozen"]
    tasks = {below(path) for suite in OPEN_SUITES for path in (suite / "tasks").rglob("*")}
    assert len(tasks) > 100
    assert free(tasks) == []


def test_what_works_before_the_wall_of_a_document_stands_is_ring0() -> None:
    """The reader of documents puts itself behind its wall. Whatever it has loaded until then works
    without one, and could leave the wall out. The readers of the formats are not among it."""
    ask = """import sys
import harness_documents.__main__
for name, one in sorted(sys.modules.items()):
    if name.partition(".")[0] == "harness_documents":
        print(one.__file__)
"""
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", ask], capture_output=True, text=True, check=True, cwd="/"
    )
    ours = {below(Path(line)) for line in done.stdout.splitlines()}
    assert "python/harness_documents/wall.py" in ours
    assert not {"python/harness_documents/pdf.py", "python/harness_documents/reader.py"} & ours
    assert free(ours) == []


def test_a_receipt_about_the_core_ends_with_every_package_of_ours_that_its_judge_loads() -> None:
    """The kernel counts a receipt only while the files in its list are the same (`kit.rs`). The
    judge loads its parts before any wall stands, so each of them can change its answer."""
    kit = (REPO / "crates/harness-kernel/src/kit.rs").read_text(encoding="utf-8")
    rules = re.search(r"const OF_THE_CORE: .*?rules: &\[(.*?)\]", kit, re.DOTALL)
    assert rules is not None
    listed = re.findall(r'"([^"]+)"', rules[1])
    ask = """import sys
import harness_eval.core.__main__
for name, one in sorted(sys.modules.items()):
    if name.startswith("harness_") and one.__file__:
        print(one.__file__)
"""
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", ask], capture_output=True, text=True, check=True, cwd="/"
    )
    ours = {below(Path(line)) for line in done.stdout.splitlines()}
    assert "python/harness_eval/core/check.py" in ours
    held = {name for name in ours for one in listed if name.startswith(f"{one}/")}
    assert sorted(ours - held) == []
