"""What new TypeScript code may use: the language, its own files and the listed parts of Node.

The rules read the syntax tree. The runner enforces the same list again while the code runs
(`run_typescript.py`): there is no `process`, no code from text and no import outside the list.
"""

from __future__ import annotations

import posixpath
import re
from pathlib import Path

from tree_sitter import Node

from harness_eval.graders.model import Use, words
from harness_eval.stub_audit.audit import language_of
from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import line_of, parse, text_of, walk

SAFE_MODULES = frozenset(
    {
        "node:buffer",
        "node:crypto",
        "node:events",
        "node:path",
        "node:path/posix",
        "node:querystring",
        "node:string_decoder",
        "node:timers",
        "node:timers/promises",
        "node:url",
        "node:util",
    }
)
REFUSED_NAMES = words(
    "process global eval Function require module exports fetch WebSocket EventSource Worker "
    "WebAssembly"
)
TEST_FOLDERS = frozenset({"test", "tests"})
CHANGERS = frozenset({"assign", "defineProperty", "defineProperties", "setPrototypeOf"})
NAMES = {"identifier", "shorthand_property_identifier", "shorthand_property_identifier_pattern"}
FUNCTIONS = {
    "function_declaration",
    "function_expression",
    "generator_function",
    "generator_function_declaration",
    "arrow_function",
    "method_definition",
}
SCOPES = FUNCTIONS | {
    "program",
    "statement_block",
    "for_statement",
    "for_in_statement",
    "catch_clause",
    "class_body",
    "switch_body",
}
WRAPPERS = {"parenthesized_expression", "as_expression", "non_null_expression"}
WRAPPERS |= {"satisfies_expression", "type_assertion"}
PARTS = {"member_expression", "subscript_expression"}
DECLARATIONS = {"function_declaration", "generator_function_declaration", "class_declaration"}
DECLARATIONS |= {"abstract_class_declaration", "enum_declaration"}


def _pattern_names(node: Node | None) -> set[str]:
    """The names that a declaration, a parameter or an import clause binds."""
    if node is None:
        return set()
    if node.type in {"assignment_pattern", "object_assignment_pattern"}:
        return _pattern_names(node.child_by_field_name("left"))
    if node.type == "pair_pattern":
        return _pattern_names(node.child_by_field_name("value"))
    if node.type == "import_specifier":
        return {text_of(node.child_by_field_name("alias") or node.child_by_field_name("name"))}
    if node.type in {"required_parameter", "optional_parameter"}:
        return _pattern_names(node.child_by_field_name("pattern"))
    if node.type in NAMES:
        return {text_of(node)}
    found: set[str] = set()
    for child in node.named_children:
        found |= _pattern_names(child)
    return found


def _bound_in(scope: Node) -> set[str]:
    found: set[str] = set()
    if scope.type in FUNCTIONS:
        found |= _pattern_names(scope.child_by_field_name("parameters"))
        found |= _pattern_names(scope.child_by_field_name("parameter"))
    if scope.type == "catch_clause":
        found |= _pattern_names(scope.child_by_field_name("parameter"))
    if scope.type == "for_in_statement":
        found |= _pattern_names(scope.child_by_field_name("left"))
    children = scope.named_children
    if scope.type == "switch_body":
        children = [item for case in children for item in case.named_children]
    for child in children:
        item = child
        if child.type == "export_statement":
            item = child.child_by_field_name("declaration") or child
        if item.type in {"lexical_declaration", "variable_declaration"}:
            for part in item.named_children:
                found |= _pattern_names(part.child_by_field_name("name"))
        elif item.type in DECLARATIONS:
            found |= {text_of(item.child_by_field_name("name"))}
        elif item.type == "import_statement":
            for part in item.named_children:
                if part.type == "import_clause":
                    found |= _pattern_names(part)
    return found


class _Reader:
    def __init__(self, root: Node, path: str) -> None:
        self.root = root
        self.path = path
        self.found: list[Use] = []
        self.scopes: dict[int, set[str]] = {}
        self.library = self._library_names()
        self.library |= self._other_names_of_it()

    def refuse(self, node: Node, message: str) -> None:
        self.found.append(Use(line_of(node), message, message))

    def _is_declared(self, node: Node, name: str) -> bool:
        scope = node.parent
        while scope is not None:
            if scope.type in SCOPES:
                if scope.id not in self.scopes:
                    self.scopes[scope.id] = _bound_in(scope)
                if name in self.scopes[scope.id]:
                    return True
            scope = scope.parent
        return False

    def _library_names(self) -> set[str]:
        """Names that this file imports from Node: changing a part of them changes Node."""
        found: set[str] = set()
        for node in self.root.named_children:
            source = text_of(node.child_by_field_name("source"))[1:-1]
            if node.type == "import_statement" and not source.startswith("."):
                for part in node.named_children:
                    if part.type == "import_clause":
                        found |= _pattern_names(part)
        return found

    def _other_names_of_it(self) -> set[str]:
        """`const all = Array.prototype`: a change of `all` changes the language."""
        found: set[str] = set()
        for node in walk(self.root):
            name = node.child_by_field_name("name")
            if node.type != "variable_declarator" or name is None or name.type != "identifier":
                continue
            root, _ = _root_of(node.child_by_field_name("value"))
            if root is None:
                continue
            start = text_of(root)
            foreign = start in self.library | found or not self._is_declared(root, start)
            if _is_prototype(root) or (root.type == "identifier" and foreign):
                found.add(text_of(name))
        return found

    def read(self) -> list[Use]:
        for node in walk(self.root):
            if node.type in {"import_statement", "export_statement"}:
                self._source(node)
            elif node.type in NAMES:
                self._name(node)
            elif node.type == "call_expression":
                self._call(node)
            elif node.type == "meta_property" and "import" in text_of(node):
                self.refuse(node, "uses import.meta")
            elif node.type in {"assignment_expression", "augmented_assignment_expression"}:
                self._change(node, node.child_by_field_name("left"))
            elif node.type == "update_expression" or (
                node.type == "unary_expression" and text_of(node).startswith("delete")
            ):
                self._change(node, node.child_by_field_name("argument"))
        return self.found

    def _source(self, node: Node) -> None:
        written = node.child_by_field_name("source")
        if written is None:
            return
        name = text_of(written)[1:-1]
        if "\\" in name:
            self.refuse(node, "hides the name of an import")
        elif name.startswith("."):
            target = posixpath.normpath(posixpath.join(posixpath.dirname(self.path), name))
            if target.startswith("..") or TEST_FOLDERS & set(target.split("/")):
                self.refuse(node, f"imports {name}, which is not a file of the task's code")
        elif (name if name.startswith("node:") else f"node:{name}") not in SAFE_MODULES:
            self.refuse(node, f"imports {name}, which is not on the list of plain modules")

    def _name(self, node: Node) -> None:
        name, parent = text_of(node), node.parent
        if "\\" in name:
            self.refuse(node, "hides a name behind an escape")
        elif name in REFUSED_NAMES and not self._is_declared(node, name):
            self.refuse(node, f"uses {name}")
        elif name in {"globalThis", "console"} and not self._is_declared(node, name):
            part = _plain_member(node, parent)
            if part is None or part in REFUSED_NAMES or part.startswith("_"):
                self.refuse(node, f"uses {name} for more than a named, plain part")

    def _call(self, node: Node) -> None:
        called = node.child_by_field_name("function")
        if called is not None and called.type == "import":
            self.refuse(node, "imports a module while it runs")
            return
        if called is None or called.type != "member_expression":
            return
        arguments = node.child_by_field_name("arguments")
        first = arguments.named_children[0] if arguments and arguments.named_children else None
        if text_of(called.child_by_field_name("property")) in CHANGERS and first is not None:
            self._change(node, first, whole=True)

    def _change(self, node: Node, target: Node | None, whole: bool = False) -> None:
        """Refuses a change of something that this file did not make: the language or Node."""
        root, steps = _root_of(target)
        if root is None or (steps == 0 and not whole):
            return
        if _is_prototype(root) or "__proto__" in _steps_of(target):
            self.refuse(node, "changes a prototype that it did not make")
        elif root.type == "identifier":
            name = text_of(root)
            if name in self.library or not self._is_declared(root, name):
                self.refuse(node, f"changes a part of {name}, which is not its own")


def _wrapped(node: Node) -> Node:
    """`a` for `(a)`, `a!`, `a as T` and `<T>a`."""
    return node.named_children[-1 if node.type == "type_assertion" else 0]


def _root_of(node: Node | None) -> tuple[Node | None, int]:
    """`a` and 2 for `(a as any).b[c]`: where a chain of parts starts, and how many it has."""
    steps = 0
    while node is not None:
        if node.type in WRAPPERS:
            node = _wrapped(node)
        elif node.type in PARTS:
            node = node.child_by_field_name("object")
            steps += 1
        else:
            break
    return node, steps


def _steps_of(node: Node | None) -> set[str]:
    """The names of the parts in such a chain."""
    found: set[str] = set()
    while node is not None and node.type in PARTS | WRAPPERS:
        if node.type in PARTS:
            part = node.child_by_field_name("property") or node.child_by_field_name("index")
            found.add(text_of(part).strip("\"'`"))
            node = node.child_by_field_name("object")
        else:
            node = _wrapped(node)
    return found


def _is_prototype(node: Node) -> bool:
    """`Object.getPrototypeOf(x)`"""
    called = node.child_by_field_name("function") if node.type == "call_expression" else None
    return called is not None and "getPrototypeOf" in _steps_of(called)


def _plain_member(node: Node, parent: Node | None) -> str | None:
    if parent is None or parent.type != "member_expression":
        return None
    if parent.child_by_field_name("object") != node:
        return None
    part = text_of(parent.child_by_field_name("property"))
    return part if re.fullmatch(r"\w+", part) else None


def uses(source: bytes, path: str, folder: Path) -> list[Use]:
    """Everything in one TypeScript or JavaScript file that plain code does not need."""
    try:
        text = source.decode("utf-8")
    except UnicodeDecodeError:
        return [Use(1, "encoding", "is not written in UTF-8")]
    language = language_of(path) or "typescript"
    root, broken = parse(Source(path, tuple(text.split("\n")), False), text, language)
    if broken:
        return []  # The stub audit reports a file that does not parse, and the tests fail on it.
    return _Reader(root, path).read()
