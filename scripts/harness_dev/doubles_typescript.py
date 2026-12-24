"""Stand-ins in TypeScript tests: mocks of vitest, objects and classes in the form of a part of
ours, and methods that are written over."""

from __future__ import annotations

import re

from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import line_of, parse, text_of, walk
from tree_sitter import Node

from harness_dev.doubles import OURS, OUTSIDE, TestFile

MODULE_MOCKS = {"mock", "doMock"}
REPLACES = re.compile(r"mock(?:Implementation|ReturnValue|ResolvedValue|RejectedValue)(?:Once)?")
FUNCTIONS = {"arrow_function", "function_expression", "method_definition"}
CASTS = {"as_expression", "satisfies_expression"}
# Names under which our code is given its parts. An object of functions there is another part.
PARTS = {
    *("kernel", "client", "system", "owner", "store", "record", "journal", "gate", "host"),
    *("checks", "runner", "hands", "judge", "counter", "snapshots", "handoffs", "evidence"),
    *("recheck", "registry", "desk", "memory", "ledger", "sandbox", "approver", "command"),
    "call",
}


def read(file: TestFile, text: str) -> None:
    language = "tsx" if file.path.endswith(".tsx") else "typescript"
    root, broken = parse(Source(file.path, tuple(file.lines), True), text, language)
    if broken:
        raise ValueError(f"{file.path}: {broken[0].message}")
    _Reader(file, root).read()


class _Reader:
    def __init__(self, file: TestFile, root: Node) -> None:
        self.file = file
        self.root = root
        # What a name that is imported here comes from.
        self.sources = _imports(root)
        self.objects: dict[str, Node] = {}
        self.begins: dict[str, int] = {}

    def read(self) -> None:
        for node in walk(self.root):
            if node.type == "variable_declarator":
                name, value = node.child_by_field_name("name"), node.child_by_field_name("value")
                if name is not None and value is not None and _acts(value) is not None:
                    self.objects[text_of(name)] = value
                    self.begins[text_of(name)] = line_of(node)
        self._look(self.root, self.root)

    def _look(self, root: Node, _statement: Node) -> None:
        stack: list[tuple[Node, Node]] = [(root, root)]
        while stack:
            node, statement = stack.pop()
            if node.type.endswith(("_statement", "_declaration")) or node.type == "pair":
                statement = node
            self._judge(node, statement)
            stack.extend((child, statement) for child in reversed(node.children))

    def _judge(self, node: Node, statement: Node) -> None:
        if node.type == "call_expression":
            self._call(node, statement)
        elif node.type in {"class_declaration", "class", "abstract_class_declaration"}:
            self._class(node)
        elif node.type == "variable_declarator":
            self._typed(node, node.child_by_field_name("value"), statement)
        elif node.type in FUNCTIONS | {"function_declaration"}:
            self._returns(node, statement)
        elif node.type in CASTS:
            self._cast(node, statement)
        elif node.type == "pair":
            self._part(node)
        elif node.type == "assignment_expression":
            self._written_over(node, statement)

    def _add(self, node: Node, at: Node, form: str, kind: str, what: str, outer: int = 0) -> None:
        first = min(line_of(node), line_of(at)) if at.type != "program" else line_of(node)
        self.file.add(first, node.end_point[0] + 1, form, kind, what, outer=outer)

    def _call(self, node: Node, statement: Node) -> None:
        called = node.child_by_field_name("function")
        if called is None or called.type != "member_expression":
            return
        owner = text_of(called.child_by_field_name("object"))
        name = text_of(called.child_by_field_name("property"))
        words = node.child_by_field_name("arguments")
        if owner == "vi" and name in MODULE_MOCKS and words is not None:
            target = text_of(words.named_children[0]).strip("\"'`") if words.named_children else ""
            self._add(node, statement, "module", _kind_of(target), target)
        elif owner == "vi" and name in {"stubGlobal", "fn"}:
            self._add(node, statement, name, OUTSIDE, text_of(words))
        elif REPLACES.fullmatch(name):
            self._add(node, statement, "method", self._kind_in(owner), text_of(called))

    def _class(self, node: Node) -> None:
        for child in node.children:
            if child.type != "class_heritage":
                continue
            for part in child.named_children:
                names = [text_of(item) for item in walk(part) if item.type in _NAMES]
                ours = [name for name in names if self._is_ours(name)]
                if not ours or ours[0].endswith("Error"):
                    continue
                name = text_of(node.child_by_field_name("name")) or "class"
                self._add(node, node, part.type.split("_")[0], OURS, f"{name} for {ours[0]}")
                return
        body = node.child_by_field_name("body")
        members = body.named_children if body is not None else []
        if any(
            item.type == "method_definition" and text_of(item.child_by_field_name("name")) == "call"
            for item in members
        ):
            # The door of the kernel, whatever the class is named.
            name = text_of(node.child_by_field_name("name")) or "class"
            self._add(node, node, "class", OURS, name)

    def _typed(self, node: Node, value: Node | None, statement: Node) -> None:
        said = node.child_by_field_name("type")
        if said is None or value is None or _acts(value) is None:
            return
        self._if_ours(node, said, statement, text_of(node.child_by_field_name("name")))

    def _returns(self, node: Node, statement: Node) -> None:
        said, body = node.child_by_field_name("return_type"), node.child_by_field_name("body")
        if said is None or body is None:
            return
        given = _given_back(body)
        if given is not None and _acts(given) == "object":
            outer = min(line_of(node), line_of(statement))
            self._if_ours(given, said, given, "gives back an object", outer)

    def _cast(self, node: Node, statement: Node) -> None:
        value, said = node.named_children[0], node.named_children[-1]
        while value.type in {*CASTS, "parenthesized_expression"}:
            value = value.named_children[0]
        outer = 0
        if value.type == "identifier":
            outer = self.begins.get(text_of(value), 0)
            value = self.objects.get(text_of(value), value)
        if _acts(value) is not None:
            self._if_ours(node, said, statement, "a cast", outer)

    def _if_ours(self, node: Node, said: Node, statement: Node, name: str, outer: int = 0) -> None:
        ours = [text_of(item) for item in walk(said) if item.type in _NAMES]
        found = next((one for one in ours if self._is_ours(one)), None)
        if found is not None:
            self._add(node, statement, "object", OURS, f"{name} for {found}", outer)

    def _part(self, node: Node) -> None:
        key, value = node.child_by_field_name("key"), node.child_by_field_name("value")
        if key is None or value is None or text_of(key) not in PARTS:
            return
        if _acts(value) is not None and not _only_gives(value):
            self._add(node, node, "part", OURS, f"{text_of(key)}: {text_of(value)}")

    def _written_over(self, node: Node, statement: Node) -> None:
        left = node.child_by_field_name("left")
        if left is None or left.type != "member_expression":
            return
        target = text_of(left)
        base = target.split(".", 1)[0]
        if ".prototype." in target or base == "globalThis":
            self._add(node, statement, "written over", self._kind_in(target), target)

    def _is_ours(self, name: str) -> bool:
        return _kind_of(self.sources.get(name, "")) == OURS

    def _kind_in(self, text: str) -> str:
        words = re.findall(r"[A-Za-z_$][\w$]*", text)
        return OURS if any(self._is_ours(word) for word in words) else OUTSIDE


_NAMES = {"identifier", "type_identifier"}


def _imports(root: Node) -> dict[str, str]:
    found: dict[str, str] = {}
    for node in root.named_children:
        if node.type != "import_statement":
            continue
        source = text_of(node.child_by_field_name("source")).strip("\"'")
        for item in walk(node):
            if item.type == "import_specifier":
                name = item.child_by_field_name("alias") or item.child_by_field_name("name")
                found[text_of(name)] = source
            elif item.type in {"namespace_import", "import_clause"}:
                for child in item.named_children:
                    if child.type == "identifier":
                        found[text_of(child)] = source
    return found


def _kind_of(source: str) -> str:
    """The test kit is made of stand-ins for models and channels, and has tests of its own."""
    if source.startswith("@harness/"):
        return OUTSIDE if source.startswith("@harness/testkit") else OURS
    return OURS if source.startswith(".") and "/src/" in source else OUTSIDE


def _acts(value: Node) -> str | None:
    """`function` for a function, `object` for an object that has one, and None for mere data."""
    if value.type in FUNCTIONS:
        return "function"
    if value.type in {"parenthesized_expression", *CASTS}:
        return _acts(value.named_children[0])
    if value.type != "object":
        return None
    for child in value.named_children:
        if child.type == "method_definition":
            return "object"
        if child.type == "pair":
            inner = child.child_by_field_name("value")
            if inner is not None and _acts(inner) == "function":
                return "object"
        if child.type == "shorthand_property_identifier" and text_of(child) == "call":
            return "object"
    return None


def _only_gives(value: Node) -> bool:
    """`async () => owner` hands over something that is made elsewhere, and does nothing itself."""
    body = value.child_by_field_name("body")
    return body is not None and body.type in {"identifier", "member_expression"}


def _given_back(body: Node) -> Node | None:
    """What a function gives back when that is written down at its end."""
    if body.type == "parenthesized_expression":
        return body.named_children[0]
    if body.type != "statement_block":
        return body
    ends = [child for child in body.named_children if child.type == "return_statement"]
    return ends[-1].named_children[0] if ends and ends[-1].named_children else None
