"""Everything that the program starts or reads lies in the archive (plan section 16.6, card M8.1).

Nobody writes a list here. The code that ships says what it names: a file of the repository, a
folder beside itself, a Python program. What it names and the archive has not is a program that
stops in the hands of a person, and works in every checkout."""

from __future__ import annotations

import ast
import os
import re
import subprocess
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import tree_sitter_rust
import tree_sitter_typescript
from contents import plan
from tree_sitter import Language, Node, Parser

from conftest import ROOT

KERNEL = ROOT / ".cache" / "target" / "debug" / "harness-kernel"
# The crates of the two programs. Of the others nothing ships.
CRATES = "crates/"
A_PATH = re.compile(r"[\w.@-]+(?:/[\w.@-]+)+")
A_PROGRAM = re.compile(r"harness_[a-z]\w*(?:\.[a-z]\w*)*")
# Where an address begins that says where its own file lies.
HERE = re.compile(r"import\.meta\.(?:url|filename|dirname)|fileURLToPath\(import\.meta\.url\)")

# Code that is only at work in a checkout, and says so when there is none.
ONLY_IN_A_CHECKOUT = {
    "python/harness_experiments/": "the experiments: `eval experiment` says that they need one",
    "python/harness_eval/core/": "the judge of a change of the program itself, which is made there",
    "python/harness_evolve/core/": "the way of a change of the program itself: it says so first",
}
# A name in the code that is not a file for the program to open, and what it is.
ONLY_A_NAME = {
    "scripts/setup.sh": "the next step in a sentence for whoever works in a checkout",
    "scripts/env.sh": "a part of the line that builds the kernel, in the same sentences",
    "evals/experiments/README.md": "how `eval experiment` sees whether this is a checkout",
    "docs/PLAN.md": "where a rule of the radar comes from, for whoever reads its list",
    "docs/BENCHMARKS.md": "the page that `harness_eval.report` writes in a checkout",
    "reuse/MANIFEST.toml": "the description of a contract speaks of it",
    ".github/workflows": "a place that no command may write",
    "crates/harness-trust/Cargo.toml": "a name on the list of the protected files",
    "crates/harness-kernel/Cargo.toml": "a name on the list of the protected files",
    "pnpm-lock.yaml": "a file of the project on which somebody works",
    "pnpm-workspace.yaml": "a file of the project on which somebody works",
    "Cargo.toml": "a file of the project on which somebody works",
    "scripts/demo.sh": "the same demo behind a wall, in a sentence for whoever has a checkout",
    "apps/desktop/build.sh": "how the app is built, in a sentence for whoever has a checkout",
    "packages/organ-sdk/src/probes/behavior.json": "the kit writes it beside a copy of the probe",
}
# The table of the network says for each connection in which file it stands, for whoever reads it.
TABLE = "packages/cli/src/work/network.ts"


@dataclass(frozen=True)
class Named:
    """A path that the code of `by` names. `is_certain`: the code itself says where it begins."""

    path: str
    by: str
    is_certain: bool = False


@cache
def shipped() -> frozenset[str]:
    return frozenset(member.arcname for member in plan(ROOT, KERNEL))


@cache
def tracked() -> frozenset[str]:
    asked = ["git", "-C", str(ROOT), "ls-files", "-z"]
    said = subprocess.run(asked, capture_output=True, text=True, check=True).stdout
    return frozenset(filter(None, said.split("\0")))


def folders_of(files: Iterable[str]) -> frozenset[str]:
    return frozenset(folder.as_posix() for name in files for folder in Path(name).parents)


def nodes(root: Node) -> Iterator[Node]:
    left = [root]
    while left:
        node = left.pop()
        yield node
        left += node.children


def text_of(node: Node) -> str:
    return (node.text or b"").decode("utf-8", "replace")


def word(node: Node) -> str | None:
    """What stands between the quotes, when nothing is put into it."""
    if node.type not in ("string", "template_string") or any(
        child.type == "template_substitution" for child in node.children
    ):
        return None
    return text_of(node)[1:-1]


def beside(by: str, address: str) -> str:
    return os.path.normpath(Path(by).parent / address)


def in_typescript(by: str, text: str) -> Iterator[Named]:
    parser = Parser(Language(tree_sitter_typescript.language_typescript()))
    for node in nodes(parser.parse(text.encode()).root_node):
        if node.type in ("string", "string_fragment"):
            for path in A_PATH.findall(text_of(node)):
                yield Named(path, by)
            yield from programs(text_of(node).strip("\"'`"), by)
        if node.type not in ("call_expression", "new_expression"):
            continue
        given = node.child_by_field_name("arguments")
        words = [] if given is None else [one for one in given.named_children]
        parts = [word(one) for one in words]
        if len(words) == 2 and HERE.fullmatch(text_of(words[1])) and parts[0]:
            yield Named(beside(by, parts[0]), by, is_certain=True)
        elif len(words) > 1 and HERE.fullmatch(text_of(words[0])) and None not in parts[1:]:
            # `resolve(fileURLToPath(import.meta.url), "..")`: the file itself is the first step.
            rest = "/".join(filter(None, parts[1:]))
            yield Named(os.path.normpath(f"{by}/{rest}"), by, is_certain=True)
        else:
            joined = [part for part in parts if part is not None]
            yield Named("/".join(joined), by)


def in_rust(by: str, text: str) -> Iterator[Named]:
    """Without the tests that stand in the same file."""
    root = Parser(Language(tree_sitter_rust.language())).parse(text.encode()).root_node
    tests = [
        range(item.start_byte, item.end_byte)
        for item in nodes(root)
        if item.type == "mod_item" and is_for_tests(item)
    ]
    for node in nodes(root):
        if node.type == "string_literal" and not any(node.start_byte in test for test in tests):
            for path in A_PATH.findall(text_of(node)):
                yield Named(path, by)
            yield from programs(text_of(node).strip('"'), by)


def is_for_tests(item: Node) -> bool:
    above = item.prev_named_sibling
    while above is not None and above.type == "attribute_item":
        if text_of(above) == "#[cfg(test)]":
            return True
        above = above.prev_named_sibling
    return False


def in_python(by: str, text: str) -> Iterator[Named]:
    tree = ast.parse(text)
    said = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in said:
            for path in A_PATH.findall(node.value):
                yield Named(path, by)
        parts: list[str] = []
        while isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            if not (isinstance(node.right, ast.Constant) and isinstance(node.right.value, str)):
                break
            parts.insert(0, node.right.value)
            node = node.left
        if parts:
            yield Named("/".join(parts), by)


def programs(name: str, by: str) -> Iterator[Named]:
    """`python -m NAME`, as the file that it starts."""
    place = "python/" + name.replace(".", "/")
    if A_PROGRAM.fullmatch(name) and (ROOT / "python" / name.partition(".")[0]).is_dir():
        is_folder = (ROOT / place).is_dir()
        yield Named(f"{place}/__main__.py" if is_folder else f"{place}.py", by, is_certain=True)


def sources() -> Iterator[tuple[str, Iterator[Named]]]:
    """Each file of code that ships, or out of which one of the two programs is built."""
    for name in sorted(tracked()):
        is_kernel = name.startswith(CRATES) and "/src/" in name and "/tests" not in name
        if not (name in shipped() or (is_kernel and name.endswith(".rs"))):
            continue
        # The tasks and the templates are what somebody works on, and no code of the program.
        if name.startswith(("evals/dev/", "evals/frozen/", "templates/", "docs/")):
            continue
        text = (ROOT / name).read_text(encoding="utf-8")
        if name.endswith(".rs"):
            yield name, in_rust(name, text)
        elif name.endswith((".ts", ".mjs", ".js")):
            yield name, in_typescript(name, text)
        elif name.endswith(".py"):
            yield name, in_python(name, text)


@cache
def named() -> tuple[Named, ...]:
    """What stands in the repository, or what the code says to lie beside itself."""
    known = tracked() | folders_of(tracked())
    found = set()
    for by, names in sources():
        for one in names:
            path = one.path.rstrip("./")
            # The top of the program itself is no file that could be left out.
            if path and (one.is_certain or path in known):
                found.add(Named(path, by, one.is_certain))
    return tuple(sorted(found, key=lambda one: (one.path, one.by)))


def missing(archive: frozenset[str]) -> list[Named]:
    folders = folders_of(archive)
    return [
        one
        for one in named()
        if one.path not in archive
        and one.path not in folders
        and not one.by.startswith(tuple(ONLY_IN_A_CHECKOUT))
        and one.by != TABLE
        and one.path not in ONLY_A_NAME
    ]


def test_the_archive_has_each_file_that_the_program_names() -> None:
    # The page is built and in no commit. That all of it ships is asked of the installed program.
    page = frozenset({"apps/web/dist/index.html"})

    assert len(named()) > 150
    assert [f"{one.by} names {one.path}" for one in missing(shipped() | page)] == []


def test_a_file_that_is_left_out_is_named_with_the_code_that_wants_it() -> None:
    """Each place that the program reads at work, taken away once."""
    for path in (
        *("evals/generator/", "evals/frozen/", "evals/dev/demo/", "apps/web/dist/", "templates/"),
        *("python/harness_documents/", "python/harness_voice/", "python/harness_eval/"),
        *("docs/guides/CLI.md", "packages/organ-sdk/", "evals/arena/"),
    ):
        left = frozenset(name for name in shipped() if not name.startswith(path))
        assert any(one.path.startswith(path.rstrip("/")) for one in missing(left)), path


def test_each_exception_is_still_needed() -> None:
    names = {one.path for one in named() if one.by != TABLE}
    assert sorted(ONLY_A_NAME.keys() - names) == []
    for place in ONLY_IN_A_CHECKOUT:
        assert any(name.startswith(place) for name in shipped()), place
