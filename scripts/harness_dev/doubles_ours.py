"""What our own code looks like, so that a test cannot put something in its place unseen: the
interfaces of TypeScript, the protocols of Python and the traits of Rust.

TypeScript and Python take every object that has the right members, whatever its author calls it. So
the members decide, and not only the names.
"""

from __future__ import annotations

import ast
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import parse, text_of, walk
from tree_sitter import Node

SOURCES = re.compile(
    r"(?:(?:packages|apps)/[^/]+/src/.*\.tsx?|python/harness_\w+/.*\.py|crates/[^/]+/src/.*\.rs)"
)
TRAIT = re.compile(r"^\s*(?:pub(?:\([\w: ]+\))?\s+)?(?:unsafe\s+)?trait\s+(\w+)", re.MULTILINE)
# One function alone is the form of any callback, and settings have a callback among their values.
FEWEST_FUNCTIONS = 2
WORD = re.compile(r"\w+")
SETTINGS = ("Options", "Props")
METHOD, PUBLIC_NAME = "method_definition", "property_identifier"
# Where our own code says that something which it has made is such a part. What only its callers
# give is no part of ours: `{ ask, say }` for a function that waits.
MAKES = re.compile(
    r"\bimplements\s+([^{]+)\{|\)\s*:\s*(?:Promise<\s*)?(\w+)|\b\w+\s*:\s*(\w+)\s*=(?![=>])"
)


@dataclass(frozen=True)
class Shape:
    """What an object must have to be taken for this part of ours."""

    name: str
    members: frozenset[str]
    functions: frozenset[str]


@dataclass(frozen=True)
class Ours:
    interfaces: tuple[Shape, ...] = ()
    protocols: tuple[Shape, ...] = ()
    traits: frozenset[str] = frozenset()
    # What somebody can call on an object of one of our classes in TypeScript.
    methods: frozenset[str] = frozenset()
    # The text of another file of the repository, or None when there is no such file.
    read: Callable[[str], str | None] = lambda _path: None

    def interface(self, members: Iterable[str], functions: Iterable[str]) -> str | None:
        return _taken_for(self.interfaces, frozenset(members), frozenset(functions))

    def protocol(self, functions: Iterable[str]) -> str | None:
        have = frozenset(functions)
        return _taken_for(self.protocols, have, have)


def _taken_for(
    shapes: tuple[Shape, ...], members: frozenset[str], functions: frozenset[str]
) -> str | None:
    fitting = [s for s in shapes if s.members <= members and s.functions <= functions]
    # The one with the most members says best what it is.
    return max(fitting, key=lambda shape: len(shape.members)).name if fitting else None


def ours_in(root: Path, names: Iterable[str]) -> Ours:
    known = frozenset(names)
    interfaces: list[Shape] = []
    made: set[str] = set()
    protocols: list[Shape] = []
    traits: set[str] = set()
    methods: set[str] = set()

    def read(path: str) -> str | None:
        return (root / path).read_text(encoding="utf-8") if path in known else None

    for name in sorted(known):
        if not SOURCES.fullmatch(name) or name.startswith("packages/testkit/"):
            continue
        text = (root / name).read_text(encoding="utf-8")
        if name.endswith(".rs"):
            traits.update(TRAIT.findall(text))
        elif name.endswith(".py"):
            protocols += _protocols(text)
        else:
            made.update(word for one in MAKES.findall(text) for word in WORD.findall(" ".join(one)))
            interfaces += _interfaces(name, text) if "interface " in text else []
            methods |= _methods(name, text) if "class " in text else set()
    ours = tuple(shape for shape in interfaces if shape.name in made)
    return Ours(ours, tuple(protocols), frozenset(traits), frozenset(methods), read)


def _protocols(text: str) -> list[Shape]:
    found = []
    for node in ast.walk(ast.parse(text)):
        if isinstance(node, ast.ClassDef) and any(
            ast.unparse(base).split("[")[0].endswith("Protocol") for base in node.bases
        ):
            functions = frozenset(
                item.name
                for item in node.body
                if isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef)
                and not any(ast.unparse(mark) == "property" for mark in item.decorator_list)
            )
            if functions:
                found.append(Shape(node.name, functions, functions))
    return found


def _methods(path: str, text: str) -> set[str]:
    root, _ = parse(Source(path, (), True), text, _language(path))
    named = (item.child_by_field_name("name") for item in walk(root) if item.type == METHOD)
    return {text_of(name) for name in named if name is not None and name.type == PUBLIC_NAME}


def _language(path: str) -> str:
    return "tsx" if path.endswith(".tsx") else "typescript"


def _interfaces(path: str, text: str) -> list[Shape]:
    root, _ = parse(Source(path, (), True), text, _language(path))
    found: dict[str, tuple[set[str], set[str]] | None] = {}
    for node in walk(root):
        if node.type != "interface_declaration":
            continue
        members, functions = _members(node.child_by_field_name("body"))
        whole = True
        for clause in (child for child in node.children if child.type == "extends_type_clause"):
            for base in clause.named_children:
                above = found.get(text_of(base))
                if above is None:
                    # Its other members are not known here, so nobody can say who has all of them.
                    whole = False
                    continue
                members |= above[0]
                functions |= above[1]
        found[text_of(node.child_by_field_name("name"))] = (members, functions) if whole else None
    return [
        Shape(name, frozenset(members), frozenset(functions))
        for name, both in found.items()
        if both is not None
        for members, functions in [both]
        if len(functions) >= FEWEST_FUNCTIONS
        and 2 * len(functions) > len(members)
        and not name.endswith(SETTINGS)
    ]


def _members(body: Node | None) -> tuple[set[str], set[str]]:
    """The names that an object must have, and those of them that are functions."""
    members: set[str] = set()
    functions: set[str] = set()
    for item in body.named_children if body is not None else []:
        name = text_of(item.child_by_field_name("name"))
        if not name or any(child.type == "?" for child in item.children):
            continue
        members.add(name)
        said = item.child_by_field_name("type")
        is_function = said is not None and any(n.type == "function_type" for n in said.children)
        if item.type == "method_signature" or is_function:
            functions.add(name)
    return members, functions


def beside(path: str, source: str) -> str:
    """The path of a file that another one names from where it is."""
    parts: list[str] = []
    for part in (PurePosixPath(path).parent / source).parts:
        if part == ".." and parts:
            parts.pop()
        elif part != ".":
            parts.append(part)
    return "/".join(parts)
