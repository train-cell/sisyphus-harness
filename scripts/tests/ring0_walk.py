"""Reads out of a source which other files it takes in, and says what it cannot follow.

It reads the text and starts nothing, so it also sees what is built only on another system."""

import ast
import importlib.util
import re
import sys
from collections.abc import Iterator
from pathlib import Path

# `include_str!("x")`, `include_bytes!("x")`, `include!("x")` and `#[path = "x"]` with a fixed name.
TAKES_IN = re.compile(
    r'\binclude(?:_str|_bytes)?!\(\s*"([^"\\]+)"\s*,?\s*\)|#\[path = "([^"\\]+)"\]'
)
# Every place where a file could be taken in. One that does not begin a fixed name is told: a macro
# that gets the name, a name that is put together, another word for the same macro.
TAKES_ANY = re.compile(
    r"\binclude_(?:str|bytes)\b|\binclude\s*!|#!?\s*\[[^\]]*?\bpath\s*=(?!=)",
)
# A path that leaves the folder of its crate, in any text. It ends where a name is put in.
LEAVES = re.compile(r'"[^"\n]*?((?:\.\./){2,}[^"\n{]+)')
# What follows the folder of the crate: a fixed path, or nothing at all.
OWN_FOLDER = 'env!("CARGO_MANIFEST_DIR")'
JOINED = re.compile(r'\s*\)\s*\.join\(\s*"([^"]*)"\s*\)|\s*,\s*"/?([^"]*)"\s*,?\s*\)|\s*\)?\s*;')

# Whoever uses one of these can load or run code by a name that stands nowhere.
LOADERS = {
    "import_module",
    "__import__",
    "run_module",
    "run_path",
    "spec_from_file_location",
    "exec_module",
    "load_module",
    "SourceFileLoader",
    "addsitedir",
    "meta_path",
    "path_hooks",
    "exec",
    "eval",
}


def rust_names(text: str) -> tuple[list[str], list[str]]:
    """The files that a Rust source takes in when it is built, and what has no fixed name."""
    fixed = {found.start(): found[1] or found[2] for found in TAKES_IN.finditer(text)}
    every = [found.start() for found in TAKES_ANY.finditer(text)]
    unknown = [text[at : at + 60].splitlines()[0] for at in every if at not in fixed]
    return list(fixed.values()), unknown


def rust_reads(text: str) -> tuple[list[str], list[str]]:
    """The paths, from the folder of its crate on, that a Rust source names for the time when it
    runs, and the places where it goes on from that folder without a fixed path."""
    names, unknown = LEAVES.findall(text), []
    for piece in text.split(OWN_FOLDER)[1:]:
        found = JOINED.match(piece)
        if found is None:
            unknown.append(" ".join(piece.split())[:40])
        else:
            names.append(found[1] or found[2] or ".")
    return names, unknown


def python_names(tree: ast.AST) -> tuple[list[tuple[int, str]], list[str]]:
    """The modules that a Python source names, each with the number of dots before it, and the
    places that can load something else. A text that is the name of a module of ours counts as one
    too: it may stand behind `-m`."""
    names: list[tuple[int, str]] = []
    unknown: list[str] = []
    followed: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names += [(0, one.name) for one in node.names]
        elif isinstance(node, ast.ImportFrom):
            before = f"{node.module}." if node.module else ""
            names += [(node.level, before + one.name) for one in node.names]
            unknown += [one.name for one in node.names if one.name in LOADERS]
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            if re.fullmatch(r"harness_\w+(\.\w+)*", node.value):
                names.append((0, node.value))
        elif isinstance(node, ast.Call):
            word = ast.unparse(node.func).rpartition(".")[2]
            first = node.args[0] if len(node.args) == 1 and not node.keywords else None
            if word in {"import_module", "__import__"} and isinstance(first, ast.Constant):
                names.append((0, str(first.value)))
                followed.add(id(node.func))
    for node in ast.walk(tree):
        if id(node) in followed:
            continue
        if isinstance(node, ast.Name) and node.id in LOADERS:
            unknown.append(node.id)
        elif isinstance(node, ast.Attribute):
            whole = ast.unparse(node)
            if node.attr in LOADERS or whole == "sys.path":
                unknown.append(whole)
    return names, unknown


def places(base: Path, name: str) -> Iterator[Path]:
    """The files that Python loads for a name when it looks in this folder."""
    here = base
    for part in name.split("."):
        yield from (
            one for one in (here / f"{part}.py", here / part / "__init__.py") if one.is_file()
        )
        here = here / part
        if not here.is_dir():
            return


def module_files(root: Path, source: Path, dots: int, name: str) -> list[Path] | None:
    """The files of this checkout behind a name. None when nobody knows what it is: it is no file of
    ours, does not belong to Python, and nobody has installed it."""
    if dots:
        bases = [source.parents[dots - 1]]
    else:
        above = [folder for folder in source.parents if folder.is_relative_to(root)]
        bases = [root / "python", root / "scripts", *above]
    found = [place for base in dict.fromkeys(bases) for place in places(base, name)]
    top = name.split(".")[0]
    is_folder = any((base / top).is_dir() for base in bases)
    if found or is_folder or (not dots and top in sys.stdlib_module_names):
        return found
    spec = None if dots else importlib.util.find_spec(top)
    at = Path(spec.origin).resolve() if spec and spec.origin else None
    return [] if at and at.is_relative_to((root / ".venv").resolve()) else None
