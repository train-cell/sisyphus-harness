"""Rules for Python, based on the standard library's syntax tree."""

from __future__ import annotations

import ast

from harness_eval.stub_audit.model import Finding, Source

FunctionNode = ast.FunctionDef | ast.AsyncFunctionDef
ABSTRACT = {"abstractmethod", "overload"}
BROAD = {"Exception", "BaseException"}
EMPTY_CALLS = {"set", "dict", "list", "tuple", "frozenset", "str"}
# Python asks for these arguments, and a fixed False is the normal answer.
FIXED_ANSWERS = {"__exit__", "__aexit__"}


def check(file: Source, source: str) -> list[Finding]:
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        return [file.finding(error.lineno or 1, "syntax", f"does not parse: {error.msg}")]
    findings: list[Finding] = []
    bodiless = declarations(tree)
    for node in ast.walk(tree):
        if isinstance(node, FunctionNode) and id(node) not in bodiless:
            findings += check_function(file, node)
        elif isinstance(node, ast.ExceptHandler):
            findings += check_handler(file, node)
        elif isinstance(node, ast.Raise) and id(node) not in bodiless and is_missing_code(node):
            findings.append(file.finding(node.lineno, "missing-code", "raises instead of working"))
        elif isinstance(node, ast.With) and suppresses_everything(node):
            if not file.explains(node.lineno, node.body[0].lineno):
                message = "suppresses every kind of exception"
                findings.append(file.finding(node.lineno, "silent-error", message))
        if file.in_test:
            findings += check_skips(file, node)
    return findings


def declarations(tree: ast.Module) -> set[int]:
    """Functions that must not have a body: in protocols, abstract, or only for the type checker."""
    found: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and is_protocol(node):
            found |= {id(item) for item in node.body}
        elif isinstance(node, FunctionNode) and decorator_names(node) & ABSTRACT:
            found |= {id(item) for item in ast.walk(node)}
        elif isinstance(node, ast.If) and ast.unparse(node.test).endswith("TYPE_CHECKING"):
            found |= {id(item) for statement in node.body for item in ast.walk(statement)}
    return found


def is_protocol(node: ast.ClassDef) -> bool:
    """Only a class that names Protocol itself is one; a class that inherits one has to work."""
    return any(ast.unparse(base).split("[")[0].split(".")[-1] == "Protocol" for base in node.bases)


def decorator_names(node: FunctionNode) -> set[str]:
    names: set[str] = set()
    for decorator in node.decorator_list:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        names.add(ast.unparse(target).split(".")[-1])
    return names


def is_filler(statement: ast.stmt) -> bool:
    """Statements that do no work: pass, a constant, `del argument`, `_ = argument`."""
    if isinstance(statement, ast.Pass):
        return True
    if isinstance(statement, ast.Delete):
        return all(isinstance(target, ast.Name) for target in statement.targets)
    if isinstance(statement, ast.Assign) and isinstance(statement.value, ast.Name):
        return all(isinstance(item, ast.Name) and item.id == "_" for item in statement.targets)
    return isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Constant)


def is_blank_value(value: ast.expr | None) -> bool:
    if value is None:
        return True
    if isinstance(value, ast.Constant):
        return value.value in (None, "", b"", 0, False, True)
    if isinstance(value, ast.Dict):
        return not value.keys
    if isinstance(value, ast.List | ast.Tuple | ast.Set):
        return all(is_blank_value(item) for item in value.elts)
    if isinstance(value, ast.Call) and isinstance(value.func, ast.Name):
        return value.func.id in EMPTY_CALLS and not value.args and not value.keywords
    return False


def has_input(node: FunctionNode) -> bool:
    """An underscore before the name changes nothing: linters ask for it when a name is unused."""
    arguments = node.args
    names = [*arguments.posonlyargs, *arguments.args, *arguments.kwonlyargs]
    names += [item for item in (arguments.vararg, arguments.kwarg) if item]
    return any(item.arg not in {"self", "cls"} for item in names)


def check_function(file: Source, node: FunctionNode) -> list[Finding]:
    # A fake in a test may do nothing. A test may not.
    if file.in_test and not node.name.startswith("test"):
        return []
    if file.explains(node.lineno, node.end_lineno or node.lineno):
        return []
    work = [statement for statement in node.body if not is_filler(statement)]
    if not work:
        return [file.finding(node.lineno, "empty-body", f"function {node.name!r} does nothing")]
    only = work[0] if len(work) == 1 else None
    if isinstance(only, ast.Return) and is_blank_value(only.value) and has_input(node):
        if node.name not in FIXED_ANSWERS:
            message = f"function {node.name!r} ignores its input and returns a fixed blank value"
            return [file.finding(node.lineno, "placeholder-return", message)]
    return []


def is_broad(node: ast.ExceptHandler) -> bool:
    kinds = node.type.elts if isinstance(node.type, ast.Tuple) else [node.type]
    return any(kind is None or ast.unparse(kind) in BROAD for kind in kinds)


def check_handler(file: Source, node: ast.ExceptHandler) -> list[Finding]:
    if file.explains(node.lineno, node.end_lineno or node.lineno):
        return []
    if all(is_filler(item) or isinstance(item, ast.Continue) for item in node.body):
        kind = "every error" if is_broad(node) else "an error"
        return [file.finding(node.lineno, "silent-error", f"hides {kind} without a trace")]
    inside = [item for statement in node.body for item in ast.walk(statement)]
    reacts = any(isinstance(item, ast.Raise | ast.Call) for item in inside)
    uses = any(isinstance(item, ast.Name) and item.id == node.name for item in inside)
    if is_broad(node) and not reacts and not uses:
        message = "catches every error and tells nobody"
        return [file.finding(node.lineno, "silent-error", message)]
    return []


def is_missing_code(node: ast.Raise) -> bool:
    target = node.exc.func if isinstance(node.exc, ast.Call) else node.exc
    return isinstance(target, ast.Name) and target.id == "NotImplementedError"


def suppresses_everything(node: ast.With) -> bool:
    for item in node.items:
        call = item.context_expr
        if isinstance(call, ast.Call) and ast.unparse(call.func).endswith("suppress"):
            if any(ast.unparse(arg) in BROAD for arg in call.args):
                return True
    return False


def check_skips(file: Source, node: ast.AST) -> list[Finding]:
    """Tests that never run. `skipif` and a skip inside an `if` depend on the machine: fine."""
    found: list[Finding] = []
    if isinstance(node, ast.Attribute) and node.attr in {"skip", "xfail"}:
        if ast.unparse(node.value).split(".")[-1] == "mark":
            found.append(file.finding(node.lineno, "skipped-test", f"mark.{node.attr} hides tests"))
    if isinstance(node, FunctionNode | ast.ClassDef):
        for item in node.decorator_list:
            if isinstance(item, ast.Call) and ast.unparse(item.func) in {"unittest.skip", "skip"}:
                message = f"{node.name!r} never runs"
                found.append(file.finding(item.lineno, "skipped-test", message))
    body = node.body if isinstance(node, FunctionNode | ast.Module) else []
    for statement in body:
        if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
            name = ast.unparse(statement.value.func)
            if name in {"pytest.skip", "pytest.xfail", "self.skipTest"}:
                found.append(file.finding(statement.lineno, "skipped-test", f"{name} always runs"))
    return found
