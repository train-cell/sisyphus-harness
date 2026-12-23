"""Changes the good answer of a code task in one place at a time and lists what no check notices.

Each such change is a wrong answer that would pass, so it is a gap in the hidden tests, or it is no
real change. For the second kind the task says so in `grader/equivalent.toml`. The places come from
the syntax tree and only from lines that the good answer changed. Only the checks of the task judge
a change: the common checks would refuse the odd form of a changed line and hide a missing test.
"""

from __future__ import annotations

import difflib
import re
import shutil
import tempfile
from collections.abc import Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import tree_sitter_python
from tree_sitter import Language, Node, Parser

from harness_eval.graders import runners
from harness_eval.graders.authoring import toml_string
from harness_eval.graders.model import ERROR, PASS, CheckResult, TaskSpec, words
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec_read import fail
from harness_eval.graders.structure import structure_check
from harness_eval.stub_audit import language_of
from harness_eval.stub_audit.tree import line_of, parser_for, text_of

LIMIT_S = 20.0  # A change can make a loop endless. An answer of a task needs less than a second.
OPERATORS = {
    "<": "<=",
    "<=": "<",
    ">": ">=",
    ">=": ">",
    "==": "!=",
    "!=": "==",
    "===": "!==",
    "!==": "===",
    "+": "-",
    "-": "+",
    "*": "/",
    "/": "*",
    "//": "*",
    "%": "*",
    "+=": "-=",
    "-=": "+=",
    "??": "||",
    "..": "..=",
    "..=": "..",
}
OPERATIONS = words(
    "comparison_operator binary_operator augmented_assignment binary_expression "
    "augmented_assignment_expression compound_assignment_expr range_expression"
)
CHOICES = words("boolean_operator binary_expression")
BOTH = words("and or && ||")
INTEGERS = words("integer number integer_literal")
STRINGS = words("string string_literal")
BOOLEANS = {"True": "False", "False": "True", "true": "false", "false": "true"}
CONDITIONAL = words(
    "if_statement elif_clause conditional_expression ternary_expression if_expression"
)
PAIRS = [
    ("min", "max"),
    ("any", "all"),
    ("some", "every"),
    ("first", "last"),
    ("floor", "ceil"),
    ("find", "rfind"),
    ("indexOf", "lastIndexOf"),
    ("startswith", "endswith"),
    ("startsWith", "endsWith"),
    ("starts_with", "ends_with"),
    ("is_ascii_digit", "is_numeric"),
]
OTHER_NAME = {a: b for pair in PAIRS for a, b in (pair, pair[::-1])}
DROPPED = words(
    "strip lstrip rstrip trim trimStart trimEnd trim_start trim_end lower upper casefold "
    "toLowerCase toUpperCase to_lowercase to_uppercase to_ascii_lowercase toSorted toReversed "
    "abs rev"
)
STEPS = words(
    "expression_statement continue_statement break_statement raise_statement throw_statement"
)
NOT_CODE = words(
    "comment line_comment block_comment import_statement import_from_statement type "
    "type_annotation type_arguments type_parameters type_alias_declaration interface_declaration "
    "attribute_item inner_attribute_item use_declaration"
)


@dataclass(frozen=True)
class Mutant:
    """`change` is the old and the new line, as equivalent.toml repeats it."""

    file: str
    line: int
    change: str
    text: str


@dataclass(frozen=True)
class Survivor:
    file: str
    line: int
    change: str
    reason: str | None


@dataclass(frozen=True)
class TaskMutants:
    task_id: str
    changes: int
    survivors: tuple[Survivor, ...]
    stale: tuple[str, ...]
    could_not_run: tuple[str, ...]

    @property
    def passed(self) -> bool:
        open_ = [item for item in self.survivors if item.reason is None]
        return not open_ and not self.stale and not self.could_not_run


# ---- the changes ----


@lru_cache(maxsize=1)
def _python() -> Parser:
    return Parser(Language(tree_sitter_python.language()))


def _code(node: Node, wanted: set[int]) -> Iterator[Node]:
    """The nodes that are code and start on one of the wanted lines."""
    if node.type in NOT_CODE:
        return
    if line_of(node) in wanted:
        yield node
    for child in node.children:
        yield from _code(child, wanted)


def _called(node: Node) -> tuple[Node | None, Node | None]:
    """For `a.b.name(...)`: `a.b` and `name`. For `name(...)`: nothing and `name`."""
    function = node.child_by_field_name("function")
    if node.type not in {"call", "call_expression"} or function is None:
        return None, None
    for owner, name in (("object", "attribute"), ("object", "property"), ("value", "field")):
        part = function.child_by_field_name(name)
        if part is not None:
            return function.child_by_field_name(owner), part
    return None, function


def _is_plain_text(node: Node) -> bool:
    """False for a docstring, a text with code inside, the name of a type and similar."""
    parent = node.parent
    inside = {child.type for child in node.named_children}
    docstring = parent is not None and parent.type == "expression_statement"
    a_type = parent is not None and parent.type == "literal_type"
    return not docstring and not a_type and "interpolation" not in inside


def _replacements(node: Node, language: str) -> Iterator[tuple[Node, str]]:
    """What can stand in the place of this node or of one of its parts."""
    text, kind = text_of(node), node.type
    nothing = "pass" if language == "python" else ";"
    if kind in OPERATIONS:
        for child in node.children:
            if not child.is_named and child.type in OPERATORS:
                yield child, OPERATORS[child.type]
    if kind in CHOICES and any(child.type in BOTH for child in node.children):
        yield node, text_of(node.child_by_field_name("left"))
        yield node, text_of(node.child_by_field_name("right"))
    if kind == "not_operator" or (kind == "unary_expression" and text.startswith("!")):
        yield node, text_of(node.named_children[-1])
    if text in BOOLEANS and not node.children:
        yield node, BOOLEANS[text]
    number = re.fullmatch(r"(\d[\d_]*)(_?[iu](?:8|16|32|64|128|size))?", text)
    if kind in INTEGERS and number:
        value = int(number[1].replace("_", ""))
        suffix = f"_{number[2].strip('_')}" if number[2] else ""
        yield node, f"{value + 1}{suffix}"
        if value > 0:
            yield node, f"{value - 1}{suffix}"
    if kind in STRINGS and _is_plain_text(node):
        yield node, '"x"' if len(text) <= 2 else '""'
    if kind in CONDITIONAL:
        condition = _condition(node)
        if condition is not None:
            never = "False" if language == "python" else "false"
            yield condition, f"({never})" if text_of(condition).startswith("(") else never
    owner, name = _called(node)
    if name is not None and text_of(name) in OTHER_NAME:
        yield name, OTHER_NAME[text_of(name)]
    if owner is not None and text_of(name) in DROPPED:
        yield node, text_of(owner)
    if kind in STEPS and not _only_a_value(node):
        yield node, nothing


def _condition(node: Node) -> Node | None:
    if node.type == "conditional_expression":  # Python: `a if condition else b`
        return node.named_children[1]
    found = node.child_by_field_name("condition")
    # `if let` binds a name that its body needs.
    return None if found is None or found.type in {"let_condition", "let_chain"} else found


def _only_a_value(node: Node) -> bool:
    """A docstring, a new variable, or an `if` that Rust also counts as a statement."""
    inside = node.named_children[0] if node.named_children else None
    if node.type != "expression_statement" or inside is None:
        return False
    if inside.type == "assignment":
        left = inside.child_by_field_name("left")
        return left is None or left.type not in {"attribute", "subscript"}
    return inside.type in STRINGS or inside.type in CONDITIONAL or inside.type.endswith("_block")


def _flat(text: str) -> str:
    return " ".join(text.split())


def changes_of(path: str, before: str, after: str) -> list[Mutant]:
    """Every change in one place of `after`, on a line that `before` did not have."""
    language = language_of(path)
    if language is None:
        return []
    parser = _python() if language == "python" else parser_for(language)
    source = after.encode("utf-8")
    old, new = before.splitlines(), after.splitlines()
    blocks = difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
    wanted = {
        line + 1 for tag, _, _, start, end in blocks if tag != "equal" for line in range(start, end)
    }
    found: dict[bytes, Mutant] = {}
    for node in _code(parser.parse(source).root_node, wanted):
        for target, put in _replacements(node, language):
            start, end = target.start_byte, target.end_byte
            made = source[:start] + put.encode("utf-8") + source[end:]
            if made == source or made in found:
                continue
            first = source.rfind(b"\n", 0, start) + 1
            last = source.find(b"\n", end)
            rest = source[end : last if last >= 0 else len(source)].decode("utf-8")
            line = source[first:end].decode("utf-8") + rest
            changed = source[first:start].decode("utf-8") + put + rest
            text = f"{_flat(line)} => {_flat(changed)}"
            found[made] = Mutant(path, line_of(target), text, made.decode("utf-8"))
    return list(found.values())


# ---- the verdicts ----


def _judge(task: TaskSpec, folder: Path) -> CheckResult:
    result = runners.run_hidden(task, folder, LIMIT_S)
    if result.status == PASS and task.structure is not None:
        return structure_check(task, folder)
    return result


def _one_task(task: TaskSpec, pool: ThreadPoolExecutor) -> TaskMutants:
    with tempfile.TemporaryDirectory(prefix="mutants-") as tmp:
        good = Path(tmp) / "good"
        materialize(task, task.good, good)
        first = _judge(task, good)
        if first.status not in (PASS, ERROR):
            raise fail("ERR_TASK_GOOD_FAILS", f"{task.id}: the good answer fails: {first.detail}")
        found: list[Mutant] = []
        for rel in task.writes:
            start = task.root / "repo" / rel
            if (good / rel).is_file():
                before = start.read_text(encoding="utf-8") if start.is_file() else ""
                found += changes_of(rel, before, (good / rel).read_text(encoding="utf-8"))

        def judge(number: int) -> CheckResult:
            work = Path(tmp) / f"m{number}"
            shutil.copytree(good, work)
            (work / found[number].file).write_text(found[number].text, encoding="utf-8")
            result = _judge(task, work)
            shutil.rmtree(work)
            return result

        results = [first, *pool.map(judge, range(len(found)))]
    errors = dict.fromkeys(item.detail for item in results if item.status == ERROR)
    reasons = {(item.file, item.change): item.reason for item in task.equivalent}
    survivors = tuple(
        Survivor(item.file, item.line, item.change, reasons.get((item.file, item.change)))
        for item, result in zip(found, results[1:], strict=True)
        if result.status == PASS
    )
    used = {(item.file, item.change) for item in survivors}
    stale = tuple(f"{file}: {change}" for file, change in reasons if (file, change) not in used)
    return TaskMutants(task.id, len(found), survivors, stale, tuple(errors))


def mutants_of(tasks: Sequence[TaskSpec], workers: int = 8) -> list[TaskMutants]:
    """The result of every code task. Text tasks have no code to change."""
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        return [_one_task(task, pool) for task in tasks if task.code_language != "none"]


def _quoted(text: str) -> str:
    """A TOML string on one line. Code has many backslashes, so it stands in single quotes."""
    return toml_string(text) if "'" in text else f"'{text}'"


def report(found: TaskMutants) -> str:
    """One line for a task. Under it, an entry for equivalent.toml for each open survivor."""
    explained = sum(item.reason is not None for item in found.survivors)
    lines = [
        f"{'passed' if found.passed else 'FAILED':<8}{found.task_id:<28} {found.changes} changes, "
        f"{len(found.survivors)} not noticed, {explained} explained"
    ]
    for item in found.survivors:
        if item.reason is None:
            lines += [
                f"# {item.file}:{item.line}",
                "[[equivalent]]",
                f"file = {_quoted(item.file)}",
                f"change = {_quoted(item.change)}",
                'reason = ""',
                "",
            ]
    lines += [f"        explains nothing: {item}" for item in found.stale]
    return "\n".join(lines)
