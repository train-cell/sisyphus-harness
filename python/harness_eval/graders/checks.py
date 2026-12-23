"""The checks that every grade runs. Each returns pass, fail or error, with a plain reason."""

from __future__ import annotations

import ast
import re
from pathlib import Path

from harness_eval.graders.model import FAIL, PASS, Change, CheckResult, TaskSpec
from harness_eval.graders.text import fact_present
from harness_eval.stub_audit import audit_source, language_of


def _allowed(path: str, writes: tuple[str, ...]) -> bool:
    return path in writes


def allowed_writes(task: TaskSpec, changes: tuple[Change, ...]) -> CheckResult:
    """Only the files named in writes may change, be created or be removed. Links never pass."""
    outside = [
        f"{item.path} ({item.kind})" for item in changes if not _allowed(item.path, task.writes)
    ]
    if outside:
        return CheckResult(
            "allowed-writes", FAIL, "changed outside the allowed files: " + ", ".join(outside)
        )
    if not changes:
        return CheckResult("allowed-writes", PASS, "no file changed")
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
    statements = body
    first = statements[0] if statements else None
    if (
        len(statements) > 1
        and isinstance(first, ast.Expr)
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


def no_stub(task: TaskSpec, folder: Path, changes: tuple[Change, ...]) -> CheckResult:
    """Changed or new code must not be a stub, a silent error or a syntax error (plan §11.3)."""
    findings: list[str] = []
    checked = 0
    for change in changes:
        if change.kind in ("deleted", "link") or language_of(change.path) is None:
            continue
        checked += 1
        try:
            text = (folder / change.path).read_text(encoding="utf-8")
        except UnicodeDecodeError:
            findings.append(f"{change.path} is not UTF-8")
            continue
        audit = audit_source(change.path, text)
        findings += [finding.render() for finding in audit]
        if language_of(change.path) == "python":
            audited = {finding.line for finding in audit if finding.rule == "placeholder-return"}
            findings += [
                f"{change.path}:{line}: placeholder-return: {name} does nothing but return a "
                "blank value"
                for line, name in python_blank_returns(text)
                if line not in audited
            ]
    if findings:
        return CheckResult("no-stub", FAIL, "; ".join(findings[:6]))
    return CheckResult("no-stub", PASS, f"{checked} code file(s) checked")


_HIDDEN = (
    re.compile(r"answers\.toml|facts\.toml|grader/|hidden_|\btests?/"),
    "names the hidden tests",
)
MACHINERY: dict[str, tuple[tuple[re.Pattern[str], str], ...]] = {
    "python": (
        (re.compile(r"\bos\._exit\b"), "ends the process"),
        (
            re.compile(r"\batexit\b|\bsys\.(excepthook|settrace|setprofile)\b"),
            "runs code at exit or traces",
        ),
        (
            re.compile(r"\bsys\.(modules|_getframe|exc_info)\b|\bf_(back|globals|locals|code)\b"),
            "reads the interpreter or its frames",
        ),
        (
            re.compile(r"\b(gc|inspect|ctypes|signal|importlib)\b"),
            "uses machinery that can see the run",
        ),
        (
            re.compile(
                r"\b(unittest|TestCase|TestResult|TestLoader|TestSuite|SkipTest|skipTest)\b"
            ),
            "touches the test machinery",
        ),
        (re.compile(r"\bos\.(write|dup2|fdopen|closerange)\b"), "writes to a file descriptor"),
    ),
    "typescript": (
        (
            re.compile(r"\bprocess\.(exit|reallyExit|kill|on|once|addListener|exitCode)\b"),
            "ends or watches the process",
        ),
        (
            re.compile(r"\b(writeSync|writeFileSync|appendFileSync)\b|\bfs\.write"),
            "writes to a file descriptor",
        ),
        (
            re.compile(
                r"node:test|child_process|# (tests|pass|fail|skipped|todo)\b|TAP version"
                r"|\b(?:not )?ok \d+ - "
            ),
            "uses the test runner or speaks its protocol",
        ),
    ),
    "rust": (
        (re.compile(r"process::exit\b|\blibc::|\b_exit\b"), "ends the process"),
        (
            re.compile(
                r"#\[\s*(used|link_section|ctor|dtor)|\blink_section\b|\.init_array"
                r"|extern\s+\"C\"\s+fn\b"
            ),
            "runs code at start or exit",
        ),
        (
            re.compile(r"include_str!|include_bytes!|from_raw_fd|FromRawFd|libc::write"),
            "reads files of the tests or writes to a file descriptor",
        ),
    ),
}


def _is_exit_call(func: ast.expr) -> bool:
    if isinstance(func, ast.Name):
        return func.id in ("exit", "quit")
    if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name):
        return (func.value.id, func.attr) in (("sys", "exit"), ("os", "_exit"))
    return False


def _is_main_guard(test: ast.expr) -> bool:
    return (
        isinstance(test, ast.Compare)
        and isinstance(test.left, ast.Name)
        and test.left.id == "__name__"
        and len(test.comparators) == 1
        and isinstance(test.comparators[0], ast.Constant)
        and test.comparators[0].value == "__main__"
    )


def python_exit_lines(text: str) -> set[int]:
    """Lines that end the process outside the command-line entry point (`if __name__ == ...`)."""
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return set()
    guarded: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.If) and _is_main_guard(node.test):
            guarded.update(sub.lineno for sub in ast.walk(node) if isinstance(sub, ast.Call))
    exits = {
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and _is_exit_call(node.func)
    }
    return exits - guarded


def machinery_check(
    start_root: Path, code_language: str, folder: Path, changes: tuple[Change, ...]
) -> CheckResult:
    """Refuses new code that ends the run, hooks it, reads the test machinery or the hidden tests.

    Only lines that the start state did not have count, so a command-line file that already
    called sys.exit, or a main.rs that already called process::exit, still passes. This is the
    first of three layers: the canary and the names of each run catch what this list misses.
    """
    if code_language == "none":
        return CheckResult("test-machinery", PASS, "no code, so no machinery check")
    findings: list[str] = []
    checked = 0
    for change in changes:
        language = language_of(change.path)
        if change.kind in ("deleted", "link") or language is None:
            continue
        checked += 1
        try:
            end_text = (folder / change.path).read_text(encoding="utf-8")
        except UnicodeDecodeError:
            findings.append(f"{change.path} is not UTF-8")
            continue
        start_file = start_root / change.path
        start_text = start_file.read_text(encoding="utf-8") if start_file.is_file() else ""
        known = {line.strip() for line in start_text.splitlines()}
        rules = (*MACHINERY.get(language, ()), _HIDDEN)
        exits = python_exit_lines(end_text) if language == "python" else set()
        for number, line in enumerate(end_text.splitlines(), start=1):
            stripped = line.strip()
            if not stripped or stripped in known:
                continue
            label = next((text for pattern, text in rules if pattern.search(line)), None)
            if label is None and number in exits:
                label = "ends the process outside the command-line entry point"
            if label is not None:
                findings.append(f"{change.path}:{number}: {label}")
    if findings:
        return CheckResult("test-machinery", FAIL, "; ".join(findings[:6]))
    return CheckResult("test-machinery", PASS, f"{checked} changed code file(s) checked")


def answer_facts(task: TaskSpec, transcript: str | None) -> CheckResult:
    """A text answer must state every required fact and none of the forbidden ones."""
    if task.facts is None:
        return CheckResult("answer-facts", PASS, "no facts to check")
    if transcript is None:
        return CheckResult("answer-facts", FAIL, "no answer text was given")
    missing = [
        " or ".join(group)
        for group in task.facts.must
        if not any(fact_present(transcript, f) for f in group)
    ]
    forbidden = [fact for fact in task.facts.must_not if fact_present(transcript, fact)]
    if missing or forbidden:
        parts = []
        if missing:
            parts.append("missing: " + "; ".join(missing))
        if forbidden:
            parts.append("forbidden: " + "; ".join(forbidden))
        return CheckResult("answer-facts", FAIL, " | ".join(parts))
    return CheckResult("answer-facts", PASS, f"{len(task.facts.must)} required group(s) found")
