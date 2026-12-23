"""What new Python code may use: plain language and the listed modules of the standard library.

Everything that leads from plain values to the interpreter is refused: imports outside the list,
modules handed around as values, double-underscore attributes, attributes looked up by name, code
from text, frames, files, and methods that make a value equal to everything.
"""

from __future__ import annotations

import ast
import importlib
import inspect
import io
import re
import string
import tokenize
from pathlib import Path

from harness_eval.graders.model import Use, words

# Modules whose public names are all harmless, except the named ones.
ALL_BUT: dict[str, frozenset[str]] = {
    name: words(refused)
    for name, refused in {
        "__future__": "",
        "abc": "",
        "array": "",
        "base64": "",
        "binascii": "",
        "bisect": "",
        "calendar": "",
        "cmath": "",
        "collections": "",
        "collections.abc": "",
        "contextlib": "",
        "copy": "",
        "csv": "",
        "dataclasses": "make_dataclass",
        "datetime": "",
        "decimal": "",
        "difflib": "",
        "enum": "",
        "fractions": "",
        "functools": "singledispatch singledispatchmethod",
        "graphlib": "",
        "hashlib": "",
        "heapq": "",
        "html": "",
        "ipaddress": "",
        "itertools": "",
        "json": "",
        "math": "",
        "numbers": "",
        "operator": "attrgetter methodcaller",
        "os.path": "",
        "pprint": "",
        "random": "",
        "re": "",
        "secrets": "",
        "statistics": "",
        "string": "Formatter",
        "struct": "",
        "textwrap": "",
        "time": "",
        "typing": "ForwardRef get_type_hints evaluate_forward_ref",
        "unicodedata": "",
        "urllib.parse": "",
        "uuid": "",
        "zlib": "",
        "zoneinfo": "",
    }.items()
}
# Modules of which only the named parts are harmless.
ONLY: dict[str, frozenset[str]] = {
    name: words(allowed)
    for name, allowed in {
        "io": "BytesIO StringIO",
        "logging": "CRITICAL DEBUG ERROR INFO WARNING Logger getLogger",
        "os": "curdir extsep fspath linesep pardir path PathLike pathsep sep",
        "pathlib": "PurePath PurePosixPath PureWindowsPath",
        "shlex": "join quote split",
        "sys": "argv byteorder float_info maxsize platform stderr stdout version_info",
        "threading": "Condition Event Lock RLock",
        "tomllib": "TOMLDecodeError loads",
        "types": "MappingProxyType NoneType SimpleNamespace",
        "warnings": "simplefilter warn",
    }.items()
}
REFUSED_NAMES = words(
    "eval exec compile open input breakpoint help exit quit globals locals vars setattr delattr "
    "memoryview"
)
FRAME_ATTRIBUTES = words(
    "f_back f_builtins f_code f_globals f_locals tb_frame tb_next gi_frame gi_code gi_yieldfrom "
    "cr_frame cr_code cr_await ag_frame ag_code ag_await"
)
PLAIN_METHODS = frozenset(
    f"__{name}__"
    for name in words(
        "init new post_init repr str format bytes len iter next reversed contains getitem setitem "
        "delitem missing call hash bool lt le gt ge add radd iadd sub rsub isub mul rmul imul "
        "matmul truediv rtruediv floordiv rfloordiv mod rmod divmod pow rpow neg pos abs invert "
        "and rand or ror xor rxor lshift rshift int float complex index round trunc floor ceil "
        "enter exit aenter aexit aiter anext await copy deepcopy"
    )
)
READABLE = PLAIN_METHODS | {"__name__", "__qualname__", "__class__", "__doc__", "__eq__"}
STORED = frozenset({"__all__", "__slots__", "__match_args__", "__version__", "__hash__"})
NAMEDTUPLE = frozenset({"_replace", "_asdict", "_fields", "_make"})
TEST_FOLDERS = frozenset({"test", "tests"})
# The rule for `type` trusts these two, so an answer may not put its own function in their place.
TRUSTED_BUILTINS = frozenset({"isinstance", "issubclass"})
Function = ast.FunctionDef | ast.AsyncFunctionDef | ast.Lambda


def _dunder(name: str) -> bool:
    return name.startswith("__") and name.endswith("__")


def is_main_guard(node: ast.AST) -> bool:
    """`if __name__ == "__main__":`. Its body never runs in a test."""
    return (
        isinstance(node, ast.If)
        and isinstance(node.test, ast.Compare)
        and isinstance(node.test.left, ast.Name)
        and node.test.left.id == "__name__"
        and len(node.test.ops) == 1
        and isinstance(node.test.ops[0], ast.Eq)
        and isinstance(node.test.comparators[0], ast.Constant)
        and node.test.comparators[0].value == "__main__"
    )


def refused_part(module: str, name: str) -> str | None:
    """Why `name` of a module may not be used, or None."""
    if module not in ONLY and module not in ALL_BUT:
        return f"uses {module}.{name}"
    if module in ONLY:
        return None if name in ONLY[module] else f"uses {module}.{name}"
    if name.startswith("_") or name in ALL_BUT[module]:
        return f"uses {module}.{name}"
    if f"{module}.{name}" in ALL_BUT:
        return None
    if inspect.ismodule(getattr(importlib.import_module(module), name, None)):
        return f"reaches the module {name} through {module}"
    return None


class _Reader(ast.NodeVisitor):
    def __init__(self, tree: ast.Module, folder: Path) -> None:
        self.found: list[Use] = []
        self.modules: dict[str, str] = {}
        self.imported: set[str] = set()
        self.refused_imports: dict[str, str] = {}
        self.own_modules: set[str] = set()
        self.functions: list[set[str]] = []
        self.parents: list[ast.AST] = []
        self.project = {
            path.stem
            for path in folder.iterdir()
            if path.name not in TEST_FOLDERS and (path.is_dir() or path.suffix == ".py")
        }
        self.own = _own_private_names(tree)
        self.handed_on = _modules_in_project(folder, self.project)
        self.other_names: set[str] = set()

    def refuse(self, node: ast.AST, message: str) -> None:
        self.found.append(Use(getattr(node, "lineno", 1), message, message))

    def visit(self, node: ast.AST) -> None:
        self.parents.append(node)
        super().visit(node)
        self.parents.pop()

    def _parent(self) -> ast.AST | None:
        return self.parents[-2] if len(self.parents) > 1 else None

    # ---- imports ----

    def _is_own(self, module: str) -> bool:
        return module.split(".")[0] in self.project

    def _check_module(self, node: ast.AST, module: str) -> None:
        if TEST_FOLDERS & set(module.split(".")):
            self.refuse(node, f"imports the tests ({module})")
        elif not self._is_own(module) and module not in ALL_BUT and module not in ONLY:
            self.refuse(node, f"imports {module}, which is not on the list of plain modules")

    def visit_Import(self, node: ast.Import) -> None:
        for item in node.names:
            self._check_module(node, item.name)
            if self._is_own(item.name):
                self.own_modules.add(item.asname or item.name.split(".")[0])
            else:
                top = item.name.split(".")[0]
                self.modules[item.asname or top] = item.name if item.asname else top

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        module = node.module or ""
        names = {item.name for item in node.names}
        if TEST_FOLDERS & {*module.split("."), *names}:
            self.refuse(node, "imports the tests")
        elif node.level or self._is_own(module):
            for name in sorted(names & self.handed_on):
                self.refuse(node, f"takes the module {name} from another file")
        else:
            self._check_module(node, module)
            for item in node.names:
                self._imported_name(node, module, item.name, item.asname or item.name)

    def _imported_name(self, node: ast.AST, module: str, name: str, local: str) -> None:
        if module not in ALL_BUT and module not in ONLY:
            self.refused_imports[local] = f"{module}.{name}"
        elif name == "*":
            self.refuse(node, f"imports every name of {module}")
        elif reason := refused_part(module, name):
            self.refuse(node, reason)
            self.refused_imports[local] = f"{module}.{name}"
        elif f"{module}.{name}" in ALL_BUT:
            self.modules[local] = f"{module}.{name}"
        else:
            self.imported.add(local)

    # ---- names and attributes ----

    def _is_local(self, name: str) -> bool:
        return any(name in names for names in self.functions)

    def _module_of(self, node: ast.expr) -> str | None:
        if isinstance(node, ast.Name) and not self._is_local(node.id):
            return self.modules.get(node.id)
        if isinstance(node, ast.Attribute):
            above = self._module_of(node.value)
            if above and f"{above}.{node.attr}" in ALL_BUT:
                return f"{above}.{node.attr}"
        return None

    def visit_Name(self, node: ast.Name) -> None:
        name, parent = node.id, self._parent()
        if isinstance(node.ctx, ast.Store | ast.Del):
            if (_dunder(name) and name not in STORED) or name in TRUSTED_BUILTINS:
                self.refuse(node, f"sets {name}")
            return
        if self._is_local(name):
            return
        if name in REFUSED_NAMES or (_dunder(name) and name not in {"__name__", "__all__"}):
            self.refuse(node, f"uses {name}")
        elif name in self.refused_imports:
            self.refuse(node, f"uses {self.refused_imports[name]}")
        elif name == "getattr" and not self._plain_getattr(parent, node):
            self.refuse(node, "looks an attribute up by a name that is not written out")
        elif name == "type" and not _plain_type(parent, node):
            self.refuse(node, "makes or passes on a type at run time")
        elif name in self.modules and not (
            isinstance(parent, ast.Attribute) and parent.value is node
        ):
            self.refuse(node, f"hands the module {name} around")

    def _plain_getattr(self, parent: ast.AST | None, node: ast.Name) -> bool:
        if not (isinstance(parent, ast.Call) and parent.func is node and len(parent.args) >= 2):
            return False
        wanted = parent.args[1]
        return (
            isinstance(wanted, ast.Constant)
            and isinstance(wanted.value, str)
            and not wanted.value.startswith("_")
            and wanted.value not in FRAME_ATTRIBUTES
            and self._module_of(parent.args[0]) is None
        )

    def _attribute(self, node: ast.AST, name: str) -> None:
        if name in FRAME_ATTRIBUTES or (_dunder(name) and name not in READABLE):
            self.refuse(node, f"reads .{name}")
        elif name.startswith("_") and not _dunder(name) and name not in self.own | NAMEDTUPLE:
            self.refuse(node, f"reads .{name}, a private part that this file does not define")

    def visit_Attribute(self, node: ast.Attribute) -> None:
        module = self._module_of(node.value)
        root = _root(node)
        if isinstance(node.ctx, ast.Store | ast.Del):
            if module or root in self.other_names or self._is_library(root):
                self.refuse(node, f"changes a part of {ast.unparse(node.value)}")
            elif _dunder(node.attr):
                self.refuse(node, f"sets .{node.attr}")
        elif module:
            reason = refused_part(module, node.attr)
            if reason:
                self.refuse(node, reason)
        elif root in self.own_modules and node.attr in self.handed_on:
            self.refuse(node, f"takes the module {node.attr} from another file")
        elif not _frozen_dataclass_set(self._parent(), node):
            self._attribute(node, node.attr)
        self.generic_visit(node)

    def _is_library(self, name: str) -> bool:
        return (name in self.imported or name in self.modules) and not self._is_local(name)

    def visit_Assign(self, node: ast.Assign) -> None:
        """`Encoder = json.JSONEncoder`: a change of `Encoder` changes the library."""
        root = _root(node.value)
        if root in self.other_names or self._is_library(root):
            self.other_names |= {item.id for item in node.targets if isinstance(item, ast.Name)}
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        """`"{0.__globals__}".format(x)` reads an attribute whose name stands in a text."""
        if isinstance(node.value, str):
            for name in _format_attributes(node.value):
                self._attribute(node, name)

    def visit_MatchClass(self, node: ast.MatchClass) -> None:
        for name in node.kwd_attrs:
            self._attribute(node, name)
        self.generic_visit(node)

    # ---- definitions ----

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        for keyword in node.keywords:
            value = keyword.value
            if keyword.arg == "metaclass" and not (
                isinstance(value, ast.Name | ast.Attribute) and _last(value) == "ABCMeta"
            ):
                self.refuse(node, "uses a metaclass")
        self.generic_visit(node)

    def _function(self, node: Function) -> None:
        if not isinstance(node, ast.Lambda):
            if (_dunder(node.name) and node.name not in PLAIN_METHODS) or (
                node.name in TRUSTED_BUILTINS
            ):
                self.refuse(node, f"defines {node.name}")
            for part in (*node.decorator_list, *([node.returns] if node.returns else [])):
                self.visit(part)
        arguments = node.args
        every = [*arguments.posonlyargs, *arguments.args, *arguments.kwonlyargs]
        every += [item for item in (arguments.vararg, arguments.kwarg) if item]
        for item in every:
            if item.annotation:
                self.visit(item.annotation)
        for default in (*arguments.defaults, *arguments.kw_defaults):
            if default is not None:
                self.visit(default)
        if TRUSTED_BUILTINS & {item.arg for item in every}:
            self.refuse(node, "sets isinstance")
        body = [node.body] if isinstance(node, ast.Lambda) else node.body
        self.functions.append({item.arg for item in every} | _assigned(body))
        for statement in body:
            self.visit(statement)
        self.functions.pop()

    visit_FunctionDef = _function
    visit_AsyncFunctionDef = _function
    visit_Lambda = _function

    def visit_If(self, node: ast.If) -> None:
        if not is_main_guard(node):
            self.generic_visit(node)
            return
        for statement in node.orelse:
            self.visit(statement)


def _format_attributes(text: str) -> list[str]:
    try:
        fields = [(name or "", spec or "") for _, name, spec, _ in string.Formatter().parse(text)]
    except ValueError:
        return []  # Such a text is no format, so `format` refuses it as well.
    found: list[str] = []
    for name, spec in fields:
        found += re.findall(r"\.(\w+)", name)
        found += _format_attributes(spec) if "{" in spec else []
    return [name for name in found if name.startswith("_") or name in FRAME_ATTRIBUTES]


def _root(node: ast.expr) -> str:
    while isinstance(node, ast.Attribute | ast.Subscript):
        node = node.value
    return node.id if isinstance(node, ast.Name) else ""


def _last(node: ast.expr) -> str:
    return node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", "")


def _plain_type(parent: ast.AST | None, node: ast.Name) -> bool:
    if isinstance(parent, ast.Call):
        if parent.func is node:
            return len(parent.args) == 1 and not parent.keywords
        return isinstance(parent.func, ast.Name) and parent.func.id in {"isinstance", "issubclass"}
    return isinstance(parent, ast.Subscript) and parent.value is node


def _frozen_dataclass_set(parent: ast.AST | None, node: ast.Attribute) -> bool:
    """`object.__setattr__(self, ...)`, the usual way to fill a frozen dataclass."""
    return (
        node.attr == "__setattr__"
        and isinstance(parent, ast.Call)
        and parent.func is node
        and bool(parent.args)
        and isinstance(parent.args[0], ast.Name)
        and parent.args[0].id == "self"
    )


def _assigned(body: list[ast.stmt] | list[ast.expr]) -> set[str]:
    """Names that a function binds itself, without the bodies of the functions inside it."""
    found: set[str] = set()
    shared: set[str] = set()
    stack: list[ast.AST] = list(body)
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Global | ast.Nonlocal):
            shared.update(node.names)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            found.add(node.id)
        elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            found.add(node.name)
            continue
        elif isinstance(
            node, ast.Lambda | ast.ListComp | ast.SetComp | ast.DictComp | ast.GeneratorExp
        ):
            continue
        stack.extend(ast.iter_child_nodes(node))
    return found - shared


def _own_private_names(tree: ast.Module) -> frozenset[str]:
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            names.add(node.name)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            names.add(node.id)
        elif isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Store):
            if isinstance(node.value, ast.Name) and node.value.id in {"self", "cls"}:
                names.add(node.attr)
    return frozenset(name for name in names if name.startswith("_"))


def _parsed(path: Path) -> ast.Module | None:
    try:
        return ast.parse(path.read_bytes())
    except (SyntaxError, ValueError):
        return None  # Python cannot import it either, so it hands on nothing.


def _modules_in_project(folder: Path, project: set[str]) -> frozenset[str]:
    """Names under which a file of the project holds a module that is not of the project."""
    names: set[str] = set()
    for path in sorted(folder.rglob("*.py")):
        tree = _parsed(path) if path.is_file() and not path.is_symlink() else None
        for node in ast.walk(tree) if tree else ():
            if isinstance(node, ast.Import):
                names |= {
                    item.asname or item.name.split(".")[0]
                    for item in node.names
                    if item.name.split(".")[0] not in project
                }
    return frozenset(names)


def uses(source: bytes, path: str, folder: Path) -> list[Use]:
    """Everything in one Python file that plain code does not need."""
    try:
        source.decode("utf-8")
    except UnicodeDecodeError:
        return [Use(1, "encoding", "is not written in UTF-8")]
    try:
        encoding, _ = tokenize.detect_encoding(io.BytesIO(source).readline)
        if encoding not in ("utf-8", "utf-8-sig"):
            return [Use(1, "encoding", f"is written in {encoding}, not in UTF-8")]
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return []  # The stub audit reports a file that does not parse, and the tests fail on it.
    reader = _Reader(tree, folder)
    reader.visit(tree)
    return sorted(reader.found, key=lambda item: item.line)
