"""Stand-ins in Python tests: what monkeypatch or a plain assignment puts into a module, mocks of
the standard library, and classes that are made from one of ours."""

from __future__ import annotations

import ast
import re

from harness_dev.doubles import LIMIT, OURS, OUTSIDE, TestFile

PATCHES = {"setattr", "setitem", "delattr", "delitem"}
OUR_PACKAGES = re.compile(r"(?:harness_(?:eval|memory|protocol|voice|dev)|scripts)(?:\.|$)")
NUMBER = re.compile(
    r"_?[A-Z][A-Z0-9_]*(?:LIMIT|MAX|MIN|SECONDS|BYTES|ENTRIES|WAIT|DRAWS|LINE|PROCESSES|WAITING|_S)"
    r"[A-Z0-9_]*|(?:MAX|MIN)_[A-Z0-9_]+"
)
PRETENDS = re.compile(r"_?(?:Fake|Stub|Mock|Dummy|Scripted|Pretend)\w*")
MOCKS = {"unittest.mock", "mock"}


def read(file: TestFile, text: str) -> None:
    tree = ast.parse(text, file.path)
    _Reader(file, tree).read()


class _Reader:
    def __init__(self, file: TestFile, tree: ast.Module) -> None:
        self.file = file
        self.tree = tree
        # What a name that is imported here comes from.
        self.sources: dict[str, str] = {}
        # Tables and classes that the test file made itself are no part of the program.
        self.own = {
            target.id
            for node in tree.body
            for target in _targets(node)
            if isinstance(target, ast.Name)
        } | {node.name for node in tree.body if isinstance(node, ast.ClassDef)}
        # The names that the patcher of pytest has here.
        self.patchers = {"monkeypatch"}

    def read(self) -> None:
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    name = alias.asname or alias.name.split(".")[0]
                    self.sources[name] = alias.name
                    self._mocks(node, alias.name)
            elif isinstance(node, ast.ImportFrom) and node.module is not None:
                for alias in node.names:
                    self.sources[alias.asname or alias.name] = f"{node.module}.{alias.name}"
                    self._mocks(node, f"{node.module}.{alias.name}")
            elif isinstance(node, ast.arg):
                if node.annotation is not None and "MonkeyPatch" in ast.unparse(node.annotation):
                    self.patchers.add(node.arg)
            elif isinstance(node, ast.withitem) and "MonkeyPatch" in ast.unparse(node.context_expr):
                self.patchers.add(ast.unparse(node.optional_vars) if node.optional_vars else "")
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Call):
                self._call(node)
            elif isinstance(node, ast.ClassDef):
                self._class(node)
            elif isinstance(node, ast.Assign):
                self._assign(node)

    def _add(self, node: ast.stmt | ast.expr, form: str, kind: str, what: str) -> None:
        last = node.end_lineno or node.lineno
        marks = node.decorator_list if isinstance(node, ast.ClassDef) else []
        outer = min((mark.lineno for mark in marks), default=node.lineno)
        self.file.add(node.lineno, last, form, kind, what, outer=outer)

    def _mocks(self, node: ast.stmt, name: str) -> None:
        if any(name == mock or name.startswith(f"{mock}.") for mock in MOCKS):
            self._add(node, "mock", OURS, name)

    def _call(self, node: ast.Call) -> None:
        function = node.func
        if not isinstance(function, ast.Attribute) or function.attr not in PATCHES:
            return
        if ast.unparse(function.value).removeprefix("self.") not in self.patchers:
            return
        words = node.args
        if not words:
            return
        first = words[0]
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            target = first.value
            value = words[1] if len(words) > 1 else None
        else:
            owner = ast.unparse(first)
            if owner in self.own or self.sources.get(owner, "").startswith("tests."):
                return
            name = words[1] if len(words) > 1 else None
            is_text = isinstance(name, ast.Constant)
            said = str(name.value) if isinstance(name, ast.Constant) else ast.unparse(name or first)
            target = f"{self._full(owner)}.{said}" if is_text else f"{self._full(owner)}[{said}]"
            value = words[2] if len(words) > 2 else None
        kind = OURS if OUR_PACKAGES.match(target) else OUTSIDE
        if function.attr == "setattr" and (
            _is_number(target, value) or self._is_same(target, value)
        ):
            kind = LIMIT
        self._add(node, function.attr, kind, target)

    def _is_same(self, target: str, value: ast.expr | None) -> bool:
        """The function itself with smaller numbers: `partial(make_record, repetitions=1)`."""
        if not isinstance(value, ast.Call) or not ast.unparse(value.func).endswith("partial"):
            return False
        numbers = (word.value for word in value.keywords)
        return (
            len(value.args) == 1
            and ast.unparse(value.args[0]).rsplit(".", 1)[-1] == target.rsplit(".", 1)[-1]
            and all(
                isinstance(n, ast.Constant) and isinstance(n.value, int | float) for n in numbers
            )
        )

    def _full(self, owner: str) -> str:
        base, _, rest = owner.partition(".")
        known = self.sources.get(base, base)
        return f"{known}.{rest}" if rest else known

    def _class(self, node: ast.ClassDef) -> None:
        bases = [self._full(ast.unparse(base)) for base in node.bases]
        ours = next((base for base in bases if OUR_PACKAGES.match(base)), None)
        if ours is not None and not ours.endswith(("Error", "Exception")):
            self._add(node, "class", OURS, f"{node.name} from {ours}")
        elif PRETENDS.fullmatch(node.name) or self._answers_calls(node):
            self._add(node, "class", OURS, node.name)

    def _answers_calls(self, node: ast.ClassDef) -> bool:
        """`call(self, method, …)` is the door of the kernel, whatever the class is named."""
        return any(
            isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef)
            and item.name == "call"
            and len(item.args.args) + len(item.args.posonlyargs) > 1
            for item in node.body
        )

    def _assign(self, node: ast.Assign) -> None:
        """`module.name = value` is a patch that nobody takes back."""
        for target in node.targets:
            if not (isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name)):
                continue
            full = self._full(target.value.id)
            if target.value.id in self.sources and OUR_PACKAGES.match(full):
                self._add(node, "assignment", OURS, f"{full}.{target.attr}")


def _targets(node: ast.stmt) -> list[ast.expr]:
    if isinstance(node, ast.Assign):
        return node.targets
    return [node.target] if isinstance(node, ast.AnnAssign) else []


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
