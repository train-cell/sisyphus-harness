"""Stand-ins in TypeScript tests: mocks of vitest, objects and classes in the form of a part of
ours, and methods that are written over."""

from __future__ import annotations

import re

from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import line_of, parse, text_of, walk
from tree_sitter import Node

from harness_dev.doubles import OURS, OUTSIDE, PRETENDS, TestFile
from harness_dev.doubles_names import (
    CASTS,
    CLASSES,
    IDENTIFIERS,
    LITERALS,
    MADE,
    MOST_STEPS,
    Names,
    asks,
    given_back,
    is_ours,
    members_of,
    methods_of,
)
from harness_dev.doubles_ours import Ours

MODULE_MOCKS = {"mock", "doMock", "importMock", "mockObject"}
FAKES = {"stubGlobal", "fn"}
# What a spy of vitest is told to do in the place of the real thing.
REPLACES = re.compile(r"mock(?!Clear$|Reset$|Restore$|Name$)[A-Z]\w*|withImplementation")
WRITES_OVER = {
    *("Object.defineProperty", "Object.defineProperties", "Object.setPrototypeOf"),
    *("Object.create", "Reflect.set", "Reflect.defineProperty"),
}
# Names under which our code is given its parts. An object of functions there is another part.
PARTS = {
    *("kernel", "client", "system", "owner", "store", "record", "journal", "gate", "host"),
    *("checks", "runner", "hands", "judge", "counter", "snapshots", "handoffs", "evidence"),
    *("recheck", "registry", "desk", "memory", "ledger", "sandbox", "approver", "command"),
    *("hooks", "guard", "worker", "clock", "provider", "adapter", "skills", "shelf", "probation"),
    *("finder", "servers", "triage", "stage", "board", "rooms", "sessions", "room"),
    *("call", "broker", "worktrees", "permission", "workshop", "crew", "pipeline", "tree"),
}
MEMBERS = {"member_expression", "subscript_expression"}
# Where something begins that can have a comment of its own, apart from statements.
BEGINS = {"pair", "method_definition", "public_field_definition"}
LISTENS = re.compile(r"on[A-Z]\w*")
FIELDS = {"required_parameter", "optional_parameter", "public_field_definition"}


def read(file: TestFile, text: str, ours: Ours) -> None:
    language = "typescript" if file.path.endswith("ts") else "tsx"
    root, broken = parse(Source(file.path, tuple(file.lines), True), text, language)
    if broken:
        raise ValueError(f"{file.path}: {broken[0].message}")
    _Reader(file, root, ours).read()


class _Reader:
    def __init__(self, file: TestFile, root: Node, ours: Ours) -> None:
        self.file = file
        self.root = root
        self.ours = ours
        self.names = Names(file.path, root, ours)
        # What is in the list already: one thing can be a variable, a part and a cast.
        self.told: set[int] = set()

    def read(self) -> None:
        stack: list[tuple[Node, Node]] = [(self.root, self.root)]
        seen: list[tuple[Node, Node]] = []
        while stack:
            node, statement = stack.pop()
            if node.type.endswith(("_statement", "_declaration")) or node.type in BEGINS:
                statement = node
            self._judge(node, statement)
            seen.append((node, statement))
            stack.extend((child, statement) for child in reversed(node.children))
        # Last, because a type or a name says better what it is than its members do.
        for node, statement in seen:
            self._looks_like(node, statement)

    def _judge(self, node: Node, statement: Node) -> None:
        if node.type == "import_statement":
            self._import(node)
        elif node.type == "call_expression":
            self._call(node, statement)
            self._generic(node, statement)
        elif node.type == "new_expression":
            self._proxy(node, statement)
            self._generic(node, statement)
        elif node.type in CLASSES:
            self._class(node)
        elif node.type == "variable_declarator" or node.type in FIELDS:
            self._typed(node, statement)
        elif node.type in LITERALS | MADE:
            self._returns(node, statement)
        elif node.type in CASTS:
            self._cast(node.named_children[0], node.named_children[-1], statement)
        elif node.type == "type_assertion":
            self._cast(node.named_children[-1], node.named_children[0], statement)
        elif node.type in {"pair", "shorthand_property_identifier"}:
            self._part(node, statement)
        elif node.type == "assignment_expression":
            self._written_over(node, statement)

    def _add(
        self, node: Node, at: Node, form: str, kind: str, what: str, *, does_ask: bool = True
    ) -> None:
        first = min(line_of(node), line_of(at)) if at.type != "program" else line_of(node)
        self.file.add((first, node.end_point[0] + 1), form, kind, what, asks=does_ask)

    def _stand_in(self, written: Node, statement: Node, form: str, what: str) -> None:
        """`written` is the object, the function or the class of the test, wherever it is used."""
        if written.id in self.told:
            return
        self.told.add(written.id)
        first = min(line_of(written), line_of(statement))
        end = max(first, written.end_point[0] + 1)
        others = (line_of(written), line_of(statement), *self.names.lines_of(written))
        self.file.add((first, end), form, OURS, what, outer=others, asks=asks(written))

    def _import(self, node: Node) -> None:
        if text_of(node.child_by_field_name("source")).strip("\"'") == "node:test":
            names = {text_of(item) for item in walk(node) if item.type in IDENTIFIERS}
            if "mock" in names:
                self._add(node, node, "mock", OURS, "mock of node:test")

    def _call(self, node: Node, statement: Node) -> None:
        called = node.child_by_field_name("function")
        words = node.child_by_field_name("arguments")
        given = words.named_children if words is not None else []
        if called is None:
            return
        owner, name = self._called(called)
        first = text_of(given[0]) if given else ""
        if owner in self.names.mockers and name in MODULE_MOCKS:
            target = first.strip("\"'`")
            kind = OURS if is_ours(target) else self._kind_in(first)
            self._add(node, statement, "module", kind, target, does_ask=False)
        elif owner in self.names.mockers and name == "replaceProperty":
            self._add(node, statement, "written over", self._kind_in(first), first)
        elif owner in self.names.mockers and name in FAKES:
            self._add(node, statement, name, OUTSIDE, text_of(words), does_ask=False)
        elif REPLACES.fullmatch(name):
            can_ask = any(asks(word) for word in given)
            kind = self._kind_in(owner)
            self._add(node, statement, "method", kind, text_of(called), does_ask=can_ask)
        elif f"{owner}.{name}" in WRITES_OVER:
            self._add(node, statement, "written over", self._kind_in(first), first)
        elif f"{owner}.{name}" == "Object.assign" and given and self.names.is_real(given[0]):
            if any(self.names.acts(word) is not None for word in given[1:]):
                self._add(node, statement, "written over", OURS, first)

    def _called(self, called: Node) -> tuple[str, str]:
        """On what a function is called, and its name, also when it was taken out of `vi`."""
        if called.type == "identifier" and text_of(called) in self.names.taken:
            return next(iter(self.names.mockers)), self.names.taken[text_of(called)]
        owner = text_of(called.child_by_field_name("object"))
        if called.type == "subscript_expression":
            return owner, text_of(called.child_by_field_name("index")).strip("\"'`")
        return owner, text_of(called.child_by_field_name("property"))

    def _proxy(self, node: Node, statement: Node) -> None:
        words = node.child_by_field_name("arguments")
        if text_of(node.child_by_field_name("constructor")) == "Proxy" and words is not None:
            target = text_of(words.named_children[0]) if words.named_children else ""
            self._add(node, statement, "proxy", self._kind_in(target), target)

    def _generic(self, node: Node, statement: Node) -> None:
        """`new Map<string, Gate>([["a", { check }]])`."""
        found = self.names.in_type(node.child_by_field_name("type_arguments"))
        words = node.child_by_field_name("arguments")
        for word in words.named_children if found is not None and words is not None else []:
            acting = self.names.acts(word)
            if acting is not None and acting[0] == "object":
                self._stand_in(acting[1], statement, "object", f"an argument for {found}")

    def _class(self, node: Node) -> None:
        name = text_of(node.child_by_field_name("name")) or "class"
        for child in node.children:
            for part in child.named_children if child.type == "class_heritage" else []:
                named = [text_of(item) for item in walk(part) if item.type in IDENTIFIERS]
                ours = [one for one in named if one in self.names.ours]
                if ours and not ours[0].endswith("Error"):
                    self._stand_in(node, node, part.type.split("_")[0], f"{name} for {ours[0]}")
                    return
        if "call" in methods_of(node):
            # The door of the kernel, whatever the class is named.
            self._stand_in(node, node, "class", name)

    def _typed(self, node: Node, statement: Node) -> None:
        acting = self.names.acts(node.child_by_field_name("value"))
        said = node.child_by_field_name("type")
        found = self.names.type_for(acting, said) if acting is not None else None
        if acting is not None and found is not None and not self.names.only_gives(acting[1]):
            name = node.child_by_field_name("name") or node.child_by_field_name("pattern")
            self._stand_in(acting[1], statement, "object", f"{text_of(name)} for {found}")

    def _returns(self, node: Node, statement: Node) -> None:
        found = self.names.in_type(node.child_by_field_name("return_type"))
        for given in given_back(node) if found is not None else []:
            acting = self.names.acts(given)
            if acting is not None and acting[0] == "object":
                at = statement if line_of(statement) < line_of(node) else node
                self._stand_in(acting[1], at, "object", f"gives back an object for {found}")

    def _cast(self, value: Node, said: Node, statement: Node) -> None:
        acting, found = self.names.acts(value), self.names.in_type(said)
        if acting is not None and found is not None:
            self._stand_in(acting[1], statement, "object", f"a cast for {found}")

    def _part(self, node: Node, statement: Node) -> None:
        is_pair = node.type == "pair"
        key = text_of(node.child_by_field_name("key") if is_pair else node)
        if key not in PARTS:
            return
        value = node.child_by_field_name("value")
        if not is_pair:
            place = self.names.place_of(key, line_of(node))
            is_variable = place is not None and place.type == "variable_declarator"
            value = place.child_by_field_name("value") if place and is_variable else place
        acting = self.names.acts(value)
        if value is not None and acting is not None and not self.names.only_gives(value):
            self._stand_in(acting[1], node, "part", f"{key}: {text_of(value)}")

    def _written_over(self, node: Node, statement: Node) -> None:
        left, right = node.child_by_field_name("left"), node.child_by_field_name("right")
        if left is None:
            return
        target, root = text_of(left), self.names.root_of(left)
        acting = self.names.acts(right)
        if left.type == "identifier":
            place = self.names.place_of(target, line_of(node))
            said = place.child_by_field_name("type") if place is not None else None
            found = self.names.in_type(said)
            if acting is not None and found is not None:
                self._stand_in(acting[1], statement, "object", f"{target} for {found}")
        elif left.type in MEMBERS and (".prototype." in target or root == "globalThis"):
            self._add(node, statement, "written over", self._kind_in(target), target)
        elif left.type in MEMBERS and acting is not None and root != "this":
            place = self.names.place_of(root, line_of(node))
            name = target.rsplit(".", 1)[-1]
            is_real = place is not None and self.names.is_real(place.child_by_field_name("name"))
            is_part = is_real or name in PARTS or self._is_method(name, place)
            if is_part and LISTENS.fullmatch(name) is None:
                can_ask = asks(acting[1])
                self._add(node, statement, "written over", OURS, target, does_ask=can_ask)

    def _is_method(self, name: str, place: Node | None) -> bool:
        """What our classes have, on something that a helper of the tests has made: nobody says
        here of which class it is. What the test has written itself is no part of the program."""
        made = place.child_by_field_name("value") if place is not None else None
        return name in self.ours.methods and self.names.acts(made) is None

    def _looks_like(self, node: Node, statement: Node) -> None:
        """What nobody gives a type or a name, but what our code would take for a part of ours."""
        if node.type == "object":
            functions = self.names.functions_of(node)
            members = members_of(node)
            real = [
                child.named_children[0]
                for child in node.named_children
                if child.type == "spread_element" and self.names.is_real(child.named_children[0])
            ]
            if functions and real:
                self._stand_in(node, statement, "object", f"most of {text_of(real[0])}")
                return
        elif node.type in CLASSES:
            functions, members = methods_of(node), methods_of(node, with_data=True)
        else:
            self._named(node)
            return
        found = self.ours.interface(members, functions) if functions else None
        if found is not None:
            self._stand_in(node, statement, "members", f"what {found} has")
        else:
            self._named(node)

    def _named(self, node: Node) -> None:
        """It says itself that it is not the real thing."""
        name = text_of(node.child_by_field_name("name"))
        is_said = PRETENDS.fullmatch(name) is not None
        if node.type in MADE and is_said:
            self._stand_in(node, node, "named", name)
        elif node.type == "variable_declarator" and (is_said or name in PARTS):
            acting = self.names.acts(node.child_by_field_name("value"))
            above = node.parent.parent if node.parent is not None else None
            # Another file uses it as this part, and there it has only its name.
            is_given_on = above is not None and above.type == "export_statement"
            if acting is not None and (is_said or (is_given_on and acting[0] == "object")):
                self._stand_in(acting[1], node, "named", name)

    def _kind_in(self, text: str, step: int = 0) -> str:
        """Whether something of ours is meant by these words, also through a variable."""
        for word in re.findall(r"[A-Za-z_$][\w$]*", text) if step < MOST_STEPS else []:
            if word in self.names.ours:
                return OURS
            for place in self.names.places.get(word, []):
                value = place.child_by_field_name("value")
                if value is None or value.type in LITERALS or text_of(value) == text:
                    continue
                if self._kind_in(text_of(value)[:500], step + 1) == OURS:
                    return OURS
        return OUTSIDE
