"""Stand-ins in Python tests: what monkeypatch or a plain assignment puts into a module, mocks of
the standard library, and classes that are made from one of ours or have the members of one."""

from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from typing import TypeGuard

from harness_dev.doubles import LIMIT, OURS, OUTSIDE, PRETENDS, TestFile
from harness_dev.doubles_ours import Ours

# Only the patcher of pytest has methods with these names, whatever a test calls it.
PATCHES = {
    "setattr": ("target", "name", "value"),
    "setitem": ("dic", "name", "value"),
    "delattr": ("target", "name", ""),
    "delitem": ("dic", "name", ""),
}
# The methods that write into a table: `vars(module).update(f=other)`.
WRITES = {"update", "setdefault", "pop", "popitem", "clear", "__setitem__", "__delitem__"}
OUR_PACKAGES = re.compile(r"(?:harness_\w+|scripts|conftest)(?:\.|$)")
NUMBER = re.compile(
    r"_?[A-Z][A-Z0-9_]*(?:LIMIT|MAX|MIN|SECONDS|BYTES|ENTRIES|WAIT|DRAWS|LINE|PROCESSES|WAITING|_S)"
    r"[A-Z0-9_]*|(?:MAX|MIN)_[A-Z0-9_]+"
)
SCRIPTED = re.compile(r"_?Scripted\w*")
MOCKS = {"unittest.mock", "mock", "pytest_mock"}
# What a test writes down itself. Everything else that it holds comes from somewhere.
WRITTEN = (
    *(ast.Constant, ast.JoinedStr, ast.Dict, ast.List, ast.Set, ast.Tuple),
    *(ast.DictComp, ast.ListComp, ast.SetComp, ast.Lambda),
)
FUNCTIONS = ast.FunctionDef | ast.AsyncFunctionDef


def read(file: TestFile, text: str, ours: Ours) -> None:
    _Reader(file, ast.parse(text, file.path), ours).read()


class _Reader:
    def __init__(self, file: TestFile, tree: ast.Module, ours: Ours) -> None:
        self.file = file
        self.nodes = list(ast.walk(tree))
        self.ours = ours
        # What a name comes from: `run` from `harness_eval.arena.run`, under every other name too.
        self.sources: dict[str, str] = {}
        # The functions of this file, and a method of the patcher that has a name of its own.
        self.functions = {node.name for node in self.nodes if isinstance(node, FUNCTIONS)}
        self.classes = {node.name for node in self.nodes if isinstance(node, ast.ClassDef)}
        self.patches: dict[str, str] = {}
        # Variables that hold an object of one of our classes.
        self.real: set[str] = set()
        # What a function writes into without knowing it: only its callers say what that is.
        self.unknown = {id(inner) for node in self.nodes for inner in self._of_callers(node)}

    def read(self) -> None:
        for node in self.nodes:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    whole = alias.name if alias.asname else alias.name.split(".")[0]
                    self.sources[alias.asname or whole] = whole
                    self._mocks(node, alias.name)
            elif isinstance(node, ast.ImportFrom) and node.module is not None:
                for alias in node.names:
                    self.sources[alias.asname or alias.name] = self._origin(node.module, alias.name)
                    self._mocks(node, f"{node.module}.{alias.name}")
        # A name can be given on: `b = a` after `a = run`.
        for _ in range(3):
            for node in self.nodes:
                if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
                    self._renamed(node.targets[0].id, node.value)
        for node in self.nodes:
            if isinstance(node, ast.Call):
                self._call(node)
            elif isinstance(node, ast.ClassDef):
                self._class(node)
            elif isinstance(node, FUNCTIONS):
                self._function(node)
            elif isinstance(node, ast.Assign | ast.AnnAssign | ast.AugAssign | ast.Delete):
                self._assign(node)

    def _origin(self, module: str, name: str, step: int = 0) -> str:
        """Where a name really comes from when a helper of the tests has it from us."""
        if not module.startswith("tests.") or step == 5:
            return f"{module}.{name}"
        for folder in ("python", "scripts"):
            text = self.ours.read(f"{folder}/{module.replace('.', '/')}.py")
            for node in ast.walk(ast.parse(text)) if text is not None else []:
                if isinstance(node, ast.ImportFrom) and node.module is not None:
                    for alias in node.names:
                        if (alias.asname or alias.name) == name:
                            return self._origin(node.module, alias.name, step + 1)
                elif isinstance(node, ast.Import):
                    for alias in node.names:
                        if alias.asname == name:
                            return alias.name
        return f"{module}.{name}"

    def _renamed(self, name: str, value: ast.expr) -> None:
        if (module := _module_in(value)) is not None:
            self.sources[name] = module
        elif isinstance(value, ast.Name | ast.Attribute):
            if isinstance(value, ast.Attribute) and value.attr in PATCHES:
                self.patches[name] = value.attr
            elif self._is_ours(value):
                self.sources[name] = self._full(value)
        elif _is_table(value) and self._is_ours(value):
            self.sources[name] = f"{self._full(value)}.__dict__"
        elif isinstance(value, ast.Call) and self._is_ours(value.func):
            self.real.add(name)

    def _add(
        self,
        node: ast.stmt | ast.expr,
        form: str,
        kind: str,
        what: str,
        given: ast.AST | None = None,
    ) -> None:
        """`given` is what stands in, when that can be seen here."""
        last = node.end_lineno or node.lineno
        marks = node.decorator_list if isinstance(node, ast.ClassDef | FUNCTIONS) else []
        outer = min((mark.lineno for mark in marks), default=node.lineno)
        can_ask = given is None or self._asks(given)
        lines = (node.lineno, last)
        self.file.add(lines, form, kind, what, outer=(outer,), asks=can_ask)

    def _asks(self, given: ast.AST) -> bool:
        """Whether this function or class can hand something on, because it calls somebody."""
        if isinstance(given, ast.Name):
            same = [n for n in self.nodes if isinstance(n, FUNCTIONS) and n.name == given.id]
            return not same or any(self._asks(function) for function in same)
        if isinstance(given, ast.Constant):
            return False
        is_code = isinstance(given, ast.Lambda | ast.ClassDef | FUNCTIONS)
        return not is_code or any(isinstance(node, ast.Call) for node in ast.walk(given))

    def _mocks(self, node: ast.stmt | ast.expr, name: str) -> None:
        if any(name == mock or name.startswith(f"{mock}.") for mock in MOCKS):
            self._add(node, "mock", OURS, name)

    # What is put into something of ours

    def _call(self, node: ast.Call) -> None:
        function, words = node.func, node.args
        name = function.attr if isinstance(function, ast.Attribute) else ast.unparse(function)
        if name in {"import_module", "__import__"} and words:
            self._mocks(node, ast.unparse(words[0]).strip("'\""))
        elif isinstance(function, ast.Attribute) and name in PATCHES:
            self._patch(node, name)
        elif name in self.patches:
            self._patch(node, self.patches[name])
        elif name in {"setattr", "delattr", "__setattr__", "__delattr__"} and len(words) > 1:
            if self._can_be_ours(words[0]):
                self._add(node, "setattr", OURS, f"{self._full(words[0])}.{_said(words[1])}")
        elif isinstance(function, ast.Attribute) and name in WRITES:
            if self._is_table_of_ours(function.value, node):
                self._add(node, "table", OURS, f"{self._full(function.value)}.{name}")
        elif name == "SimpleNamespace":
            acting = [word.arg for word in node.keywords if self._acts(word.value)]
            if acting:
                self._add(node, "namespace", OURS, ", ".join(str(one) for one in acting))
        elif name == "type" and len(words) == 3 and isinstance(words[1], ast.Tuple):
            ours = next((base for base in words[1].elts if self._is_ours(base)), None)
            if ours is not None:
                self._add(node, "class", OURS, f"{_said(words[0])} from {self._full(ours)}")

    def _patch(self, node: ast.Call, form: str) -> None:
        given = dict(zip(PATCHES[form], node.args, strict=False))
        given |= {word.arg: word.value for word in node.keywords if word.arg is not None}
        first, name, value = (given.get(word) for word in PATCHES[form])
        if first is None:
            return
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            target, value = first.value, name if value is None else value
        else:
            if self._is_of_the_test(first):
                return
            said = _said(name) if name is not None else ""
            is_text = isinstance(name, ast.Constant)
            target = f"{self._full(first)}.{said}" if is_text else f"{self._full(first)}[{said}]"
            if target.startswith("sys.modules."):
                target = target.removeprefix("sys.modules.")
        kind = OURS if OUR_PACKAGES.match(target) else OUTSIDE
        if form == "setattr" and (self._is_number(target, value) or _is_same(target, value)):
            kind = LIMIT
        self._add(node, form, kind, target, value)

    def _assign(self, node: ast.Assign | ast.AnnAssign | ast.AugAssign | ast.Delete) -> None:
        """`module.name = value` is a patch that nobody takes back."""
        given = node.targets if isinstance(node, ast.Assign | ast.Delete) else [node.target]
        value = None if isinstance(node, ast.Delete) else node.value
        for target in (one for many in given for one in _single(many)):
            if not isinstance(target, ast.Attribute | ast.Subscript):
                continue
            said = ast.unparse(target)
            if re.match(r"sys\.modules\[.(?:harness_|scripts)", said):
                self._add(node, "assignment", OURS, said)
            elif self._is_ours(target.value):
                self._add(node, "assignment", OURS, self._full(target))
            elif value is not None and self._is_put(target, value):
                self._add(node, "assignment", OURS, said, value)
            elif value is None or not self._acts(value):
                continue
            elif self._is_real(target.value) or (
                isinstance(target, ast.Attribute) and not self._is_of_the_test(target)
            ):
                self._add(node, "assignment", OURS, said, value)

    # What stands in the place of something of ours

    def _class(self, node: ast.ClassDef) -> None:
        ours = next((base for base in node.bases if self._is_ours(base)), None)
        methods = {item.name for item in node.body if isinstance(item, FUNCTIONS)}
        if ours is not None and not ast.unparse(ours).endswith(("Error", "Exception")):
            self._add(node, "class", OURS, f"{node.name} from {self._full(ours)}", node)
        elif PRETENDS.fullmatch(node.name) or SCRIPTED.fullmatch(node.name) or _answers_calls(node):
            self._add(node, "class", OURS, node.name, node)
        elif found := self.ours.protocol(methods):
            self._add(node, "members", OURS, f"{node.name}: what {found} has", node)

    def _function(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        if PRETENDS.fullmatch(node.name):
            self._add(node, "named", OURS, node.name)
        words = [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]
        if any(word.arg == "mocker" for word in words):
            self._add(node, "mock", OURS, "mocker")

    # What a word means

    def _of_callers(self, node: ast.AST) -> Iterator[ast.Name]:
        """The parameters of a function wherever it uses them. One with a class of the test as its
        type holds nothing of ours."""
        if not isinstance(node, FUNCTIONS | ast.Lambda):
            return
        words = [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]
        names = {word.arg for word in words if not self._has_type_of_the_test(word)}
        for inner in ast.walk(node):
            if isinstance(inner, ast.Name) and inner.id in names - {"self", "cls"}:
                yield inner

    def _has_type_of_the_test(self, word: ast.arg) -> bool:
        said = ast.unparse(word.annotation) if word.annotation is not None else ""
        return any(name in self.classes for name in re.findall(r"\w+", said))

    def _can_be_ours(self, owner: ast.expr) -> bool:
        is_unknown = id(_root_of(owner)) in self.unknown
        return is_unknown or self._is_ours(owner) or self._is_real(owner)

    def _is_put(self, target: ast.Attribute | ast.Subscript, value: ast.expr) -> bool:
        """A helper that puts what its caller gives it into what its caller gives it."""
        owner = target.value
        is_name = isinstance(target, ast.Attribute) or _is_table(owner)
        is_name = is_name or self._full(owner).endswith(".__dict__")
        return is_name and {id(_root_of(owner)), id(value)} <= self.unknown

    def _is_table_of_ours(self, owner: ast.expr, call: ast.Call) -> bool:
        """The names of a module, a class or an object, and a table that has a name in capitals.
        Something of ours with another name can have a method that is called `update` too."""
        full = self._full(owner)
        if _is_table(owner) or full.endswith(".__dict__"):
            given = [word.value for word in call.keywords]
            for word in call.args:
                given += word.values if isinstance(word, ast.Dict) else []
            is_code = any(self._acts(value) for value in given)
            return self._can_be_ours(owner) or (is_code and not self._is_of_the_test(owner))
        return self._is_ours(owner) and full.rpartition(".")[2].isupper()

    def _full(self, owner: ast.expr) -> str:
        if _is_table(owner):
            return self._full(owner.args[0])
        base, dot, rest = ast.unparse(owner).partition(".")
        return f"{self.sources.get(base, base)}{dot}{rest}"

    def _is_ours(self, owner: ast.expr) -> bool:
        root = _root(owner)
        return root in self.sources and OUR_PACKAGES.match(self._full(owner)) is not None

    def _is_real(self, owner: ast.expr) -> bool:
        return _root(owner) in self.real

    def _is_of_the_test(self, owner: ast.expr) -> bool:
        """Tables and classes that the tests have made themselves are no part of the program. What
        a fixture or a helper has given them can be one: `client = kernel.system()`."""
        root = _root(owner)
        if root in self.sources:
            return self.sources[root].startswith("tests.")
        return root in {"self", "cls", *self.classes} or any(
            isinstance(target, ast.Name) and target.id == root and self._is_written(node)
            for node in self.nodes
            for target in _targets(node)
        )

    def _is_written(self, node: ast.AST) -> bool:
        value = getattr(node, "value", None)
        if isinstance(value, ast.Call):
            return ast.unparse(value.func) in {"dict", "list", "set", *self.classes}
        return isinstance(value, WRITTEN)

    def _acts(self, value: ast.expr) -> bool:
        return isinstance(value, ast.Lambda) or ast.unparse(value) in self.functions

    def _is_number(self, target: str, value: ast.expr | None) -> bool:
        return _is_number(target, value) and not self._is_switch(target)

    def _is_switch(self, target: str) -> bool:
        """Whether our own value is a yes or a no. A number in its place turns something off."""
        module, _, name = target.rpartition(".")
        for path in (f"{module.replace('.', '/')}.py", f"{module.replace('.', '/')}/__init__.py"):
            for folder in ("python", "scripts"):
                text = self.ours.read(f"{folder}/{path}")
                for node in ast.parse(text).body if text is not None else []:
                    if any(ast.unparse(one) == name for one in _targets(node)):
                        given = getattr(node, "value", None)
                        return isinstance(given, ast.Constant) and isinstance(given.value, bool)
        return False


def _module_in(value: ast.expr) -> str | None:
    """`importlib.import_module("harness_eval.arena")` and `sys.modules["harness_eval.arena"]`."""
    name = None
    if isinstance(value, ast.Call) and value.args:
        if ast.unparse(value.func).rpartition(".")[2] in {"import_module", "__import__"}:
            name = value.args[0]
    elif isinstance(value, ast.Subscript) and ast.unparse(value.value) == "sys.modules":
        name = value.slice
    return name.value if isinstance(name, ast.Constant) and isinstance(name.value, str) else None


def _said(word: ast.expr) -> str:
    return str(word.value) if isinstance(word, ast.Constant) else ast.unparse(word)


def _is_table(owner: ast.expr) -> TypeGuard[ast.Call]:
    """`vars(module)`"""
    return isinstance(owner, ast.Call) and ast.unparse(owner.func) == "vars" and bool(owner.args)


def _root(owner: ast.expr) -> str:
    """The first word: `run` of `run.TABLE["a"]` and of `vars(run)`."""
    root = _root_of(owner)
    return root.id if isinstance(root, ast.Name) else ""


def _root_of(owner: ast.expr) -> ast.expr:
    while True:
        if isinstance(owner, ast.Attribute | ast.Subscript):
            owner = owner.value
        elif _is_table(owner):
            owner = owner.args[0]
        else:
            return owner


def _single(target: ast.expr) -> Iterator[ast.expr]:
    if isinstance(target, ast.Tuple | ast.List):
        for one in target.elts:
            yield from _single(one)
    else:
        yield target


def _targets(node: ast.AST) -> list[ast.expr]:
    if isinstance(node, ast.Assign):
        return node.targets
    return [node.target] if isinstance(node, ast.AnnAssign) else []


def _answers_calls(node: ast.ClassDef) -> bool:
    """`call(self, method, …)` is the door of the kernel, whatever the class is named."""
    for item in node.body:
        if any(ast.unparse(target) == "call" for target in _targets(item)):
            return True
        if isinstance(item, FUNCTIONS) and item.name == "call":
            words = item.args
            return len(words.args) + len(words.posonlyargs) > 1 or words.vararg is not None
    return False


def _is_same(target: str, value: ast.expr | None) -> bool:
    """The function itself with smaller numbers: `partial(make_record, repetitions=1)`."""
    if not isinstance(value, ast.Call) or not ast.unparse(value.func).endswith("partial"):
        return False
    numbers = (word.value for word in value.keywords)
    return (
        len(value.args) == 1
        and ast.unparse(value.args[0]).rsplit(".", 1)[-1] == target.rsplit(".", 1)[-1]
        and all(isinstance(n, ast.Constant) and isinstance(n.value, int | float) for n in numbers)
    )


def _is_number(target: str, value: ast.expr | None) -> bool:
    name = target.rsplit(".", 1)[-1]
    if value is None or not name.isupper():
        return False
    if isinstance(value, ast.Constant):
        return isinstance(value.value, int | float) and not isinstance(value.value, bool)
    if isinstance(value, ast.BinOp):
        return _is_number(target, value.left) and _is_number(target, value.right)
    if isinstance(value, ast.UnaryOp):
        return _is_number(target, value.operand)
    return isinstance(value, ast.Name) and NUMBER.fullmatch(name) is not None
