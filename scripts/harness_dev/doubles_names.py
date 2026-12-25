"""What the names in one test file of TypeScript mean: which are ours, also under another name,
which hold an object of ours, and which hold something that the test has made itself."""

from __future__ import annotations

import re

from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import line_of, parse, text_of, walk
from tree_sitter import Node

from harness_dev.doubles_ours import Ours, beside

IDENTIFIERS = {"identifier", "type_identifier"}
CASTS = {"as_expression", "satisfies_expression"}
LITERALS = {"arrow_function", "function_expression", "method_definition"}
CLASSES = {"class_declaration", "class", "abstract_class_declaration"}
MADE = {"function_declaration", "generator_function_declaration", *CLASSES}
# These only stand around a value.
AROUND = {"parenthesized_expression", "await_expression", "non_null_expression", *CASTS}
# A type with one of ours somewhere inside of these is another type.
OTHER_TYPES = {"object_type", "conditional_type"}
IMPORTED_TYPE = re.compile(r"""import\(\s*["'`]([^"'`]+)["'`]\s*\)""")
VITEST = {"vi", "vitest"}
MOST_STEPS = 12
# Values that stand in a test as they are.
READY = {"object", "array", "string", "template_string", "number", "true", "false", "null"}


def is_ours(source: str) -> bool:
    """The test kit is made of stand-ins for models and channels, and has tests of its own."""
    if source.startswith("@harness/"):
        return not source.startswith("@harness/testkit")
    return source.startswith(".") and "/src/" in f"{source}/"


class Names:
    def __init__(self, path: str, root: Node, ours: Ours) -> None:
        self.path = path
        self._ours = ours
        # What a name that is imported here comes from.
        self.sources: dict[str, str] = {}
        # Types, classes and functions of ours.
        self.ours: set[str] = set()
        # The names of `vi`, and what was taken out of it.
        self.mockers: set[str] = set()
        self.taken: dict[str, str] = {}
        # Every place where a name gets a value, a function or a class in this file.
        self.places: dict[str, list[Node]] = {}
        self._read(root)

    def _read(self, root: Node) -> None:
        nodes = list(walk(root))
        for node in nodes:
            if node.type == "import_statement":
                self._import(node)
            elif node.type == "variable_declarator" or node.type in MADE:
                self.places.setdefault(text_of(node.child_by_field_name("name")), []).append(node)
        for _ in range(MOST_STEPS):
            before = len(self.ours) + len(self.mockers) + len(self.taken)
            for node in nodes:
                self._renamed(node)
            if len(self.ours) + len(self.mockers) + len(self.taken) == before:
                return

    def _import(self, node: Node) -> None:
        source = text_of(node.child_by_field_name("source")).strip("\"'")
        for item in walk(node):
            if item.type == "import_specifier":
                said = text_of(item.child_by_field_name("name"))
                self._comes_from(text_of(item.child_by_field_name("alias")) or said, said, source)
            elif item.type in {"namespace_import", "import_clause"}:
                for child in item.named_children:
                    if child.type == "identifier":
                        self._comes_from(text_of(child), "*", source)

    def _comes_from(self, name: str, said: str, source: str) -> None:
        self.sources[name] = source
        if source == "vitest" and said in VITEST:
            self.mockers.add(name)
        elif source == "vitest" and said == "*":
            self.mockers |= {f"{name}.{one}" for one in VITEST}
        elif is_ours(source) or self._passed_on(self.path, source, said, 0):
            self.ours.add(name)

    def _passed_on(self, path: str, source: str, said: str, step: int) -> bool:
        """Whether a helper of the tests gives this name of ours on to them."""
        if not source.startswith(".") or step == MOST_STEPS:
            return False
        helper = beside(path, source)
        text = self._ours.read(helper)
        if text is None or not helper.endswith((".ts", ".tsx")):
            return False
        language = "tsx" if helper.endswith(".tsx") else "typescript"
        root, _ = parse(Source(helper, (), True), text, language)
        for node in root.named_children:
            origin = text_of(node.child_by_field_name("source")).strip("\"'")
            if node.type != "export_statement" or not origin:
                continue
            clause = next((one for one in node.named_children if one.type == "export_clause"), None)
            for item in clause.named_children if clause is not None else [None]:
                name = said if item is None else text_of(item.child_by_field_name("name"))
                alias = said if item is None else text_of(item.child_by_field_name("alias"))
                if (alias or name) != said:
                    continue
                if (item is not None and is_ours(origin)) or self._passed_on(
                    helper, origin, name, step + 1
                ):
                    return True
        return False

    def _renamed(self, node: Node) -> None:
        """Another name for something of ours, or for the mocker."""
        name = text_of(node.child_by_field_name("name"))
        if node.type == "type_alias_declaration":
            if self.in_type(node.child_by_field_name("value"), through=False):
                self.ours.add(name)
        elif node.type == "interface_declaration":
            clauses = [child for child in node.children if child.type == "extends_type_clause"]
            if any(self.in_type(clause) for clause in clauses):
                self.ours.add(name)
        elif node.type == "variable_declarator":
            self._variable(node, name)

    def _variable(self, node: Node, name: str) -> None:
        pattern, value = node.child_by_field_name("name"), node.child_by_field_name("value")
        said = text_of(value)
        if said in self.mockers and pattern is not None:
            if pattern.type == "identifier":
                self.mockers.add(name)
            for part in pattern.named_children:
                if part.type == "shorthand_property_identifier_pattern":
                    self.taken[text_of(part)] = text_of(part)
                elif part.type == "pair_pattern":
                    own = text_of(part.child_by_field_name("value"))
                    self.taken[own] = text_of(part.child_by_field_name("key"))
        elif value is not None and value.type == "identifier" and said in self.ours:
            self.ours.add(name)
        elif value is not None and value.type == "member_expression":
            owner, _, member = said.rpartition(".")
            if owner in self.mockers:
                self.taken[name] = member

    def type_for(self, acting: tuple[str, Node], said: Node | None) -> str | None:
        """The first name of ours in the type of something that a test has written."""
        makers = [node for node in walk(said) if node.type == "function_type"] if said else []
        if acting[0] == "function" and makers:
            # `[reasons: Reason[], change: (run: Run) => void]` has data of ours beside a function.
            given = (self.in_type(node.child_by_field_name("return_type")) for node in makers)
            return next((name for name in given if name is not None), None)
        return self.in_type(said)

    def in_type(self, said: Node | None, *, through: bool = True) -> str | None:
        """The first name of ours in a type. `through`: also inside of the members of an object."""
        stack = [said]
        while stack:
            node = stack.pop()
            if node is None:
                continue
            if node.type in IDENTIFIERS and text_of(node) in self.ours:
                return text_of(node)
            if node.type == "member_expression":
                found = IMPORTED_TYPE.search(text_of(node))
                if found is not None and is_ours(found.group(1)):
                    return text_of(node.child_by_field_name("property"))
            if node.type == "function_type":
                # What a function is given is made by somebody else.
                stack += [node.child_by_field_name("return_type")] if through else []
            elif through or node.type not in OTHER_TYPES:
                stack.extend(reversed(node.named_children))
        return None

    def place_of(self, name: str, line: int) -> Node | None:
        """Where this name got its value: the last place above. A file can use a name twice."""
        places = self.places.get(name, [])
        above = [place for place in places if line_of(place) <= line]
        found = above or places
        return found[-1] if found else None

    def is_real(self, node: Node | None, step: int = 0) -> bool:
        """Whether this is an object of ours: made by one of our classes or functions."""
        if node is None or step == MOST_STEPS:
            return False
        if node.type in AROUND:
            return self.is_real(node.named_children[0], step + 1)
        if node.type in {"new_expression", "call_expression"}:
            field = "constructor" if node.type == "new_expression" else "function"
            made = node.child_by_field_name(field)
            return made is not None and self.root_of(made) in self.ours
        if node.type == "member_expression" and text_of(node).endswith(".prototype"):
            return self.root_of(node) in self.ours
        if node.type != "identifier":
            return False
        if text_of(node) in self.ours:
            return True
        place = self.place_of(text_of(node), line_of(node))
        if place is None or place.type != "variable_declarator":
            return False
        value = place.child_by_field_name("value")
        is_said = self.in_type(place.child_by_field_name("type"), through=False) is not None
        return is_said or (value is not None and self.is_real(value, step + 1))

    def root_of(self, node: Node) -> str:
        while node.type in {
            "member_expression",
            "subscript_expression",
            "call_expression",
            *AROUND,
        }:
            below = node.child_by_field_name("object") or node.child_by_field_name("function")
            node = below or node.named_children[0]
        return text_of(node)

    def acts(self, value: Node | None, step: int = 0) -> tuple[str, Node] | None:
        """`function` or `object` with the place where the test has written it, and None for data
        and for everything that is made elsewhere."""
        if value is None or step == MOST_STEPS:
            return None
        if value.type in LITERALS | MADE - CLASSES:
            return "function", value
        if value.type == "object":
            return ("object", value) if self.functions_of(value, step) else None
        if value.type in AROUND or value.type == "spread_element":
            return self.acts(value.named_children[0], step + 1)
        if value.type == "type_assertion":
            return self.acts(value.named_children[-1], step + 1)
        if value.type == "array":
            return self._first(value.named_children, step)
        if value.type == "ternary_expression":
            fields = ("consequence", "alternative")
            return self._first([value.child_by_field_name(field) for field in fields], step)
        if value.type == "binary_expression":
            return self._first([value.child_by_field_name(f) for f in ("left", "right")], step)
        if value.type == "identifier":
            place = self.place_of(text_of(value), line_of(value))
            if place is not None and place.type in MADE - CLASSES:
                return "function", place
            if place is None or place.type != "variable_declarator":
                return None
            return self.acts(place.child_by_field_name("value"), step + 1)
        if value.type == "new_expression":
            return self._made(value.child_by_field_name("constructor"))
        if value.type == "call_expression":
            return self._called(value, step)
        return None

    def _first(self, nodes: list[Node] | list[Node | None], step: int) -> tuple[str, Node] | None:
        found = (self.acts(node, step + 1) for node in nodes)
        return next((one for one in found if one is not None), None)

    def _made(self, maker: Node | None) -> tuple[str, Node] | None:
        if maker is None:
            return None
        place = maker if maker.type in CLASSES else self.place_of(text_of(maker), line_of(maker))
        if place is None or place.type not in CLASSES or not methods_of(place):
            return None
        return "object", place

    def _called(self, value: Node, step: int) -> tuple[str, Node] | None:
        """What a function of this file gives back, when nobody says that it is one of ours."""
        called = value.child_by_field_name("function")
        words = value.child_by_field_name("arguments")
        if text_of(called) == "Object.freeze" and words is not None:
            return self._first(words.named_children, step)
        if called is None or called.type != "identifier":
            return None
        place = self.place_of(text_of(called), line_of(called))
        if place is not None and place.type == "variable_declarator":
            place = place.child_by_field_name("value")
        if place is None or place.type not in {*LITERALS, *MADE} - CLASSES:
            return None
        if self.in_type(place.child_by_field_name("return_type")) is not None:
            return None
        given = self._first(given_back(place), step)
        return given if given is not None and given[0] == "object" else None

    def only_gives(self, value: Node) -> bool:
        """`async () => owner` hands over something that is made elsewhere, and does nothing
        itself. An answer that stands ready beside it is one that the function gives."""
        body = value.child_by_field_name("body")
        if body is None or body.type not in {"identifier", "member_expression"}:
            return False
        place = self.place_of(self.root_of(body), line_of(body))
        made = place.child_by_field_name("value") if place is not None else None
        while made is not None and made.type in AROUND:
            made = made.named_children[0]
        return made is None or made.type not in READY

    def lines_of(self, written: Node) -> list[int]:
        """Where the functions begin that this object has only by their names."""
        found = []
        for child in written.named_children if written.type == "object" else []:
            value = child.child_by_field_name("value") if child.type == "pair" else child
            if value is not None and value.type in {"identifier", "shorthand_property_identifier"}:
                place = self.place_of(text_of(value), line_of(value))
                found += [line_of(place)] if place is not None else []
        return found

    def functions_of(self, value: Node, step: int = 0) -> set[str]:
        """The members of an object that are functions which the test has written."""
        found: set[str] = set()
        for child in value.named_children:
            if child.type == "method_definition":
                found.add(text_of(child.child_by_field_name("name")))
            elif child.type == "pair":
                acting = self.acts(child.child_by_field_name("value"), step + 1)
                if acting is not None and acting[0] == "function":
                    found.add(text_of(child.child_by_field_name("key")))
            elif child.type == "shorthand_property_identifier":
                name = text_of(child)
                place = self.place_of(name, line_of(child))
                is_written = place is not None and place.type in MADE - CLASSES
                if place is not None and place.type == "variable_declarator":
                    acting = self.acts(place.child_by_field_name("value"), step + 1)
                    is_written = acting is not None and acting[0] == "function"
                if is_written or name == "call":
                    found.add(name)
        return found


def members_of(value: Node) -> set[str]:
    """The names in an object."""
    named = {"pair": "key", "method_definition": "name"}
    found = {
        text_of(child.child_by_field_name(named[child.type]))
        for child in value.named_children
        if child.type in named
    }
    shorthand = "shorthand_property_identifier"
    return found | {text_of(child) for child in value.named_children if child.type == shorthand}


def methods_of(node: Node, *, with_data: bool = False) -> set[str]:
    """What others can call on an object of this class, or everything that they can read there."""
    body = node.child_by_field_name("body")
    found = set()
    for item in body.named_children if body is not None else []:
        value = item.child_by_field_name("value")
        is_data = with_data and item.type == "public_field_definition"
        is_function = value is not None and value.type in LITERALS
        if item.type == "method_definition" or is_function or is_data:
            found.add(text_of(item.child_by_field_name("name")))
    return {name for name in found if name != "constructor" and not name.startswith("#")}


def asks(written: Node) -> bool:
    """Whether somebody else is called, or gets a part of the work."""
    others = {
        "call_expression",
        "new_expression",
        "spread_element",
        "shorthand_property_identifier",
    }
    return any(node.type in others for node in walk(written))


def given_back(function: Node) -> list[Node]:
    """Everything that a function gives back, without what the functions in it do."""
    body = function.child_by_field_name("body")
    if body is None:
        return []
    if body.type != "statement_block":
        return [body]
    found: list[Node] = []
    stack = [body]
    while stack:
        node = stack.pop()
        if node.type == "return_statement" and node.named_children:
            found.append(node.named_children[0])
        elif node.type not in {*LITERALS, *MADE}:
            stack.extend(reversed(node.named_children))
    return found
