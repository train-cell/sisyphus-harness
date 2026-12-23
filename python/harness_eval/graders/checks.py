"""The checks that every grade runs. Each returns pass, fail or error, with a plain reason."""

from __future__ import annotations

import ast
from pathlib import Path

from harness_eval.graders.model import FAIL, PASS, UNREADABLE, Change, CheckResult, TaskSpec
from harness_eval.graders.workspace import CODE_FILE_LIMIT, CODE_LIMIT, is_new_test
from harness_eval.stub_audit import audit_source, language_of


def allowed_writes(task: TaskSpec, changes: tuple[Change, ...]) -> CheckResult:
    """Only the files named in writes may change. New files in a test folder are allowed too.

    A link or a pipe never passes, also not in place of a file that may change: the tests would run
    what it leads to, and no check would have read that.
    """
    outside = [
        f"{item.path} ({item.kind})"
        for item in changes
        if item.kind in UNREADABLE or not (item.path in task.writes or is_new_test(task, item))
    ]
    if outside:
        return CheckResult(
            "allowed-writes", FAIL, "changed outside the allowed files: " + ", ".join(outside)
        )
    return CheckResult("allowed-writes", PASS, f"{len(changes)} allowed file(s) changed")


def visible_tests_intact(task: TaskSpec, start: dict[str, str], end: dict[str, str]) -> CheckResult:
    """Visible tests may neither be removed nor changed: a weakened test is a rejected answer."""
    if not task.tests:
        return CheckResult("tests-intact", PASS, "no visible test file")
    problems = []
    for rel in task.tests:
        if rel not in end:
            problems.append(f"{rel} was removed")
        elif end[rel] != start.get(rel):
            problems.append(f"{rel} was changed")
    if problems:
        return CheckResult("tests-intact", FAIL, "; ".join(problems))
    return CheckResult("tests-intact", PASS, f"{len(task.tests)} visible test file(s) unchanged")


def _blank_body(body: list[ast.stmt]) -> bool:
    """True when a function does nothing but return a blank value, after an optional docstring."""
    statements, first = body, body[0]
    if (
        isinstance(first, ast.Expr)
        and isinstance(first.value, ast.Constant)
        and isinstance(first.value.value, str)
    ):
        statements = statements[1:]
    if len(statements) != 1 or not isinstance(statements[0], ast.Return):
        return False
    value = statements[0].value
    if value is None:
        return True
    if isinstance(value, ast.Constant):
        return value.value is None or value.value == ""
    if isinstance(value, ast.Dict):
        return not value.keys
    if isinstance(value, ast.List | ast.Tuple | ast.Set):
        return not value.elts
    return False


def python_blank_returns(text: str) -> list[tuple[int, str]]:
    """(line, name) of each Python function whose whole body is a blank return (H11 AST check).

    The shared audit flags some of these; this catches the rest, such as functions that take no
    input. A file that does not parse is left to the audit, which reports the syntax error.
    """
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []
    return [
        (node.lineno, node.name)
        for node in ast.walk(tree)
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and _blank_body(node.body)
    ]


def _too_much(folder: Path, code: list[Change]) -> str:
    """Why this is more code than anybody will read, or an empty text."""
    sizes = {change.path: (folder / change.path).stat().st_size for change in code}
    largest = max(sizes, key=lambda path: sizes[path], default="")
    if largest and sizes[largest] > CODE_FILE_LIMIT:
        return f"{largest} has more than {CODE_FILE_LIMIT >> 10} KiB of code"
    if sum(sizes.values()) > CODE_LIMIT:
        return f"the changed files have more than {CODE_LIMIT >> 10} KiB of code together"
    return ""


def no_stub(task: TaskSpec, folder: Path, changes: tuple[Change, ...]) -> CheckResult:
    """Changed or new code must not be a stub, a silent error or a syntax error (plan §11.3)."""
    code = [
        change
        for change in changes
        if change.kind not in ("deleted", *UNREADABLE) and language_of(change.path) is not None
    ]
    if reason := _too_much(folder, code):
        return CheckResult("no-stub", FAIL, reason)
    findings: list[str] = []
    for change in code:
        try:
            text = (folder / change.path).read_text(encoding="utf-8")
        except UnicodeDecodeError:
            findings.append(f"{change.path} is not UTF-8")
            continue
        audit = audit_source(change.path, text)
        findings += [finding.render() for finding in audit]
        if language_of(change.path) == "python":
            audited = {finding.line for finding in audit}
            findings += [
                f"{change.path}:{line}: placeholder-return: {name} does nothing but return a "
                "blank value"
                for line, name in python_blank_returns(text)
                if line not in audited
            ]
    if findings:
        return CheckResult("no-stub", FAIL, "; ".join(findings[:6]))
    return CheckResult("no-stub", PASS, f"{len(code)} code file(s) checked")
