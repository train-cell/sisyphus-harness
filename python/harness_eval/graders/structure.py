"""The structure check of a refactor: a helper is really called, and a named part stays as it was.

Both rules read the syntax tree, so a name in a comment or a text is nothing. A helper that is
handed over (`rows.map(line)`) counts as called, and so does a call from another function of the
same file that the caller reaches: the rule asks for the use of a helper, not for one style.
"""

from __future__ import annotations

import ast
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from tree_sitter import Node

from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, TaskSpec
from harness_eval.stub_audit import language_of
from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import parse, text_of, walk

NAME = "structure"
NAMED = {
    "function_declaration",
    "generator_function_declaration",
    "method_definition",
    "class_declaration",
    "abstract_class_declaration",
    "interface_declaration",
    "type_alias_declaration",
    "enum_declaration",
    "variable_declarator",
    "public_field_definition",
    "function_item",
    "function_signature_item",
    "struct_item",
    "enum_item",
    "trait_item",
    "type_item",
    "const_item",
    "static_item",
    "mod_item",
    "macro_definition",
}
CALLS = {"call_expression", "new_expression"}
CLOSERS = {")", "]", "}", ">"}
Shape = tuple[object, ...]


@dataclass(frozen=True)
class Part:
    """A named definition. `path` is its name after the names of what holds it."""

    path: tuple[str, ...]
    shape: object
    called: Counter[str]


class DoesNotParse(ValueError):
    """The file of the answer cannot be read as code."""


# ---- Python ----


def _python_parts(node: ast.AST, above: tuple[str, ...]) -> Iterator[Part]:
    for child in ast.iter_child_nodes(node):
        path = above
        if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            path = (*above, child.name)
            yield Part(path, ast.dump(child), _python_calls(child))
        elif isinstance(child, ast.Assign | ast.AnnAssign):
            targets = child.targets if isinstance(child, ast.Assign) else [child.target]
            for target in targets:
                if isinstance(target, ast.Name):
                    yield Part((*above, target.id), ast.dump(child), _python_calls(child))
        yield from _python_parts(child, path)


def _python_name(node: ast.expr) -> str:
    return node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", "")


def _python_calls(node: ast.AST) -> Counter[str]:
    found: Counter[str] = Counter()
    for item in ast.walk(node):
        if isinstance(item, ast.Call):
            handed_over = [*item.args, *(keyword.value for keyword in item.keywords)]
            found.update(map(_python_name, (item.func, *handed_over)))
    return found


# ---- TypeScript and Rust ----


def _is_comment(node: Node) -> bool:
    return "comment" in node.type


def _shape(node: Node, is_rust: bool) -> Shape:
    """The tokens in their places, without comments, trailing commas and TypeScript semicolons."""
    children = [child for child in node.children if not _is_comment(child)]
    if not children:
        return (node.type, text_of(node))
    kept = []
    for index, child in enumerate(children):
        following = children[index + 1].type if index + 1 < len(children) else ""
        if child.type == "," and following in CLOSERS:
            continue
        if not is_rust and child.type == ";":
            continue
        kept.append(_shape(child, is_rust))
    return (node.type, *kept)


def _attributes(node: Node, is_rust: bool) -> list[Shape]:
    """The attributes above a Rust definition, such as its derives."""
    found = []
    above = node.prev_sibling
    while above is not None and (_is_comment(above) or above.type == "attribute_item"):
        if above.type == "attribute_item":
            found.append(_shape(above, is_rust))
        above = above.prev_sibling
    return found


def _last_name(node: Node | None) -> str:
    """The name of a call: `line`, `this.line`, `Row::line` and `line::<T>` are all `line`."""
    if node is None:
        return ""
    for field in ("property", "field", "name", "function"):
        inner = node.child_by_field_name(field)
        if inner is not None:
            return _last_name(inner)
    return text_of(node) if node.type.endswith("identifier") else ""


def _tree_calls(node: Node) -> Counter[str]:
    found: Counter[str] = Counter()
    for item in walk(node):
        if item.type in CALLS:
            function = item.child_by_field_name("function")
            names = [_last_name(function or item.child_by_field_name("constructor"))]
            arguments = item.child_by_field_name("arguments")
            if arguments is not None:
                names += [_last_name(part) for part in arguments.named_children]
            found.update(names)
        elif item.type == "token_tree":
            # Inside a Rust macro there are only tokens: a name and then a group in parentheses.
            for name, group in zip(item.children, item.children[1:], strict=False):
                if text_of(group).startswith("("):
                    found[text_of(name)] += 1
    return found


def _tree_parts(node: Node, above: tuple[str, ...], is_rust: bool) -> Iterator[Part]:
    for child in node.named_children:
        path = above
        if child.type in NAMED:
            path = (*above, text_of(child.child_by_field_name("name")))
            shape = (_shape(child, is_rust), *_attributes(child, is_rust))
            yield Part(path, shape, _tree_calls(child))
        elif child.type == "impl_item":
            path = (*above, text_of(child.child_by_field_name("type")).split("<")[0])
        yield from _tree_parts(child, path, is_rust)


# ---- the rules ----


def parts_of(path: Path, rel: str) -> list[Part]:
    """Every named definition of a code file."""
    language = str(language_of(rel))  # The loader refuses a rule about any other file.
    try:
        source = path.read_text(encoding="utf-8")
        if language == "python":
            return list(_python_parts(ast.parse(source), ()))
    except (SyntaxError, ValueError) as error:
        raise DoesNotParse(f"{rel} does not parse: {error}") from error
    root, broken = parse(Source(rel, tuple(source.split("\n")), False), source, language)
    if broken:
        raise DoesNotParse(f"{rel} does not parse")
    return list(_tree_parts(root, (), language == "rust"))


def _named(parts: list[Part], name: str) -> list[Part]:
    wanted = tuple(name.replace("::", ".").split("."))
    return [part for part in parts if part.path[-len(wanted) :] == wanted]


def _uses(parts: list[Part], caller: str, callee: str) -> int:
    """How often the caller, and what it reaches in the same file, calls the callee."""
    last = callee.replace("::", ".").split(".")[-1]
    waiting = _named(parts, caller)
    seen: set[tuple[str, ...]] = set()
    count = 0
    while waiting:
        part = waiting.pop()
        if part.path in seen or part.path[-1] == last:
            continue
        seen.add(part.path)
        count += part.called[last]
        waiting += [item for item in parts if item.path[-1] in part.called]
    return count


def structure_check(task: TaskSpec, folder: Path) -> CheckResult:
    """Every rule of grader/structure.toml, on the files of the answer."""
    if task.structure is None:
        return CheckResult(NAME, PASS, "no structure rule")
    try:
        wanted = [
            (rule, _named(parts_of(task.root / "repo" / rule.file, rule.file), rule.name))
            for rule in task.structure.unchanged
        ]
    except (OSError, DoesNotParse) as error:
        return CheckResult(NAME, ERROR, f"the start state: {error}")
    problems = [f"the start state has no {rule.name}" for rule, before in wanted if not before]
    if problems:
        return CheckResult(NAME, ERROR, "; ".join(problems))
    try:
        for call in task.structure.calls:
            if not (folder / call.file).is_file():
                problems.append(f"{call.file} is missing")
                continue
            parts = parts_of(folder / call.file, call.file)
            count = _uses(parts, call.caller, call.callee)
            if not _named(parts, call.caller):
                problems.append(f"{call.file} has no {call.caller}")
            elif count < call.at_least:
                problems.append(
                    f"{call.caller} calls {call.callee} {count} time(s), needed {call.at_least}"
                )
        for rule, before in wanted:
            is_there = (folder / rule.file).is_file()
            after = _named(parts_of(folder / rule.file, rule.file), rule.name) if is_there else []
            if [part.shape for part in before] != [part.shape for part in after]:
                problems.append(f"{rule.name} in {rule.file} is not as it was")
    except DoesNotParse as error:
        problems.append(str(error))
    if problems:
        return CheckResult(NAME, FAIL, "; ".join(problems))
    count = len(task.structure.calls) + len(task.structure.unchanged)
    return CheckResult(NAME, PASS, f"{count} structure rule(s) hold")
