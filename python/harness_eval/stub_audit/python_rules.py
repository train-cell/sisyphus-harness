"""Rules for Python, based on the standard library's syntax tree."""

from __future__ import annotations

import ast

from harness_eval.stub_audit.model import Finding

FunctionNode = ast.FunctionDef | ast.AsyncFunctionDef
ABSTRACT = {"abstractmethod", "overload"}


def check(path: str, source: str, *, in_test: bool) -> list[Finding]:
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        return [Finding(path, error.lineno or 1, "syntax", f"does not parse: {error.msg}")]
    findings: list[Finding] = []
    protocols = {
        id(item)
        for node in ast.walk(tree)
        if isinstance(node, ast.ClassDef) and is_protocol(node)
        for item in node.body
    }
    for node in ast.walk(tree):
        if isinstance(node, FunctionNode) and id(node) not in protocols:
            findings += check_function(path, node)
            if in_test:
                findings += check_skips(path, node)
        elif isinstance(node, ast.ExceptHandler):
            findings += check_handler(path, node)
        elif isinstance(node, ast.Raise) and names_missing_code(node):
            findings.append(Finding(path, node.lineno, "missing-code", "raises instead of working"))
        elif isinstance(node, ast.With) and suppresses_everything(node):
            findings.append(
                Finding(path, node.lineno, "silent-error", "suppresses every kind of exception")
            )
    return findings


def is_protocol(node: ast.ClassDef) -> bool:
    return any(ast.unparse(base).split("[")[0].endswith("Protocol") for base in node.bases)


def decorator_names(node: FunctionNode) -> set[str]:
    names: set[str] = set()
    for decorator in node.decorator_list:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        names.add(ast.unparse(target).split(".")[-1])
    return names


def body_without_docstring(node: FunctionNode) -> list[ast.stmt]:
    body = list(node.body)
    first = body[0] if body else None
    if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
        if isinstance(first.value.value, str):
            body = body[1:]
    return body


def is_filler(statement: ast.stmt) -> bool:
    if isinstance(statement, ast.Pass):
        return True
    return isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Constant)


def is_blank_value(value: ast.expr | None) -> bool:
    if value is None:
        return True
    if isinstance(value, ast.Constant):
        return value.value in (None, "", 0, False, True)
    if isinstance(value, ast.Dict):
        return not value.keys
    return isinstance(value, ast.List | ast.Tuple | ast.Set) and not value.elts


def check_function(path: str, node: FunctionNode) -> list[Finding]:
    if decorator_names(node) & ABSTRACT:
        return []
    body = body_without_docstring(node)
    if all(is_filler(statement) for statement in body):
        return [Finding(path, node.lineno, "empty-body", f"function {node.name!r} does nothing")]
    if len(body) == 1 and isinstance(body[0], ast.Return) and is_blank_value(body[0].value):
        arguments = [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]
        names = [item.arg for item in arguments if item.arg not in {"self", "cls"}]
        ignored_on_purpose = names and all(name.startswith("_") for name in names)
        if names and not ignored_on_purpose:
            message = f"function {node.name!r} ignores its input and returns a fixed blank value"
            return [Finding(path, node.lineno, "placeholder-return", message)]
    return []


def check_handler(path: str, node: ast.ExceptHandler) -> list[Finding]:
    if all(is_filler(item) or isinstance(item, ast.Continue) for item in node.body):
        broad = node.type is None or ast.unparse(node.type) in {"Exception", "BaseException"}
        kind = "every error" if broad else "an error"
        return [Finding(path, node.lineno, "silent-error", f"hides {kind} without a trace")]
    return []


def names_missing_code(node: ast.Raise) -> bool:
    target = node.exc.func if isinstance(node.exc, ast.Call) else node.exc
    return isinstance(target, ast.Name) and target.id == "NotImplementedError"


def suppresses_everything(node: ast.With) -> bool:
    for item in node.items:
        call = item.context_expr
        if isinstance(call, ast.Call) and ast.unparse(call.func).endswith("suppress"):
            if any(ast.unparse(arg) in {"Exception", "BaseException"} for arg in call.args):
                return True
    return False


def check_skips(path: str, node: FunctionNode) -> list[Finding]:
    if decorator_names(node) & {"skip", "xfail"}:
        return [Finding(path, node.lineno, "skipped-test", f"test {node.name!r} never runs")]
    return []
