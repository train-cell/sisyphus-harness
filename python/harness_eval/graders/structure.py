"""The structure check of a refactor: a helper is really called, and a named part stays as it was.

Both rules read the syntax tree, so a name in a comment or a text is nothing. A helper that is
handed over (`rows.map(line)`) counts as called, and so does a call from another function of the
same file that the caller reaches: the rule asks for the use of a helper, not for one style.

The arm wrote the code, so each step here takes a time that grows with the size of the file and not
with its square. What a definition looks like is read only when a rule asks for it.
"""

from __future__ import annotations

import ast
from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from tree_sitter import Node

from harness_eval.graders.model import ERROR, FAIL, PASS, CheckResult, TaskSpec
from harness_eval.graders.workspace import CODE_FILE_LIMIT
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
# A part is read again for each part that holds it. No person puts more definitions in each other.
MAX_PARTS_ABOVE = 30
Shape = tuple[object, ...]


class DoesNotParse(ValueError):
    """The file of the answer cannot be read as code."""


@dataclass(frozen=True, eq=False)
class PythonCode:
    node: ast.AST

    @cached_property
    def shape(self) -> object:
        return ast.dump(self.node)

    @cached_property
    def called(self) -> Counter[str]:
        return _python_calls(self.node)


@dataclass(frozen=True, eq=False)
class TreeCode:
    """`attributes` stand above a Rust definition, such as its derives."""

    node: Node
    attributes: tuple[Node, ...]
    is_rust: bool

    @cached_property
    def shape(self) -> object:
        return tuple(_shape(item, self.is_rust) for item in (self.node, *self.attributes))

    @cached_property
    def called(self) -> Counter[str]:
        return _tree_calls(self.node)


@dataclass(frozen=True, eq=False)
class Part:
    """A named definition. `path` is its name after the names of what holds it."""

    path: tuple[str, ...]
    code: PythonCode | TreeCode


def _inside(above: tuple[str, ...], name: str) -> tuple[str, ...]:
    if len(above) >= MAX_PARTS_ABOVE:
        raise DoesNotParse(f"more than {MAX_PARTS_ABOVE} definitions stand in each other")
    return (*above, name)


# ---- Python ----


def _python_parts(node: ast.AST, above: tuple[str, ...]) -> Iterator[Part]:
    for child in ast.iter_child_nodes(node):
        path = above
        if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            path = _inside(above, child.name)
            yield Part(path, PythonCode(child))
        elif isinstance(child, ast.Assign | ast.AnnAssign):
            targets = child.targets if isinstance(child, ast.Assign) else [child.target]
            code = PythonCode(child)
            for target in targets:
                if isinstance(target, ast.Name):
                    yield Part(_inside(above, target.id), code)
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


def _last_name(node: Node | None, known: dict[int, str]) -> str:
    """The name of a call: `line`, `this.line`, `Row::line` and `line::<T>` are all `line`. `known`
    keeps the names by node, because in `f()()()` each call asks for the name of the next one."""
    passed: list[int] = []
    name = ""
    while node is not None:
        if node.id in known:
            name = known[node.id]
            break
        passed.append(node.id)
        fields = ("property", "field", "name", "function")
        inner = next(filter(None, map(node.child_by_field_name, fields)), None)
        if inner is None and node.type.endswith("identifier"):
            name = text_of(node)
        node = inner
    known.update(dict.fromkeys(passed, name))
    return name


def _tree_calls(node: Node) -> Counter[str]:
    found: Counter[str] = Counter()
    known: dict[int, str] = {}
    for item in walk(node):
        if item.type in CALLS:
            function = item.child_by_field_name("function")
            names = [_last_name(function or item.child_by_field_name("constructor"), known)]
            arguments = item.child_by_field_name("arguments")
            if arguments is not None:
                names += [_last_name(part, known) for part in arguments.named_children]
            found.update(names)
        elif item.type == "token_tree":
            # Inside a Rust macro there are only tokens: a name and then a group in parentheses.
            for name, group in zip(item.children, item.children[1:], strict=False):
                if text_of(group).startswith("("):
                    found[text_of(name)] += 1
    return found


def _tree_parts(node: Node, above: tuple[str, ...], is_rust: bool) -> Iterator[Part]:
    attributes: list[Node] = []
    for child in node.children:
        path = above
        if child.type in NAMED:
            path = _inside(above, text_of(child.child_by_field_name("name")))
            yield Part(path, TreeCode(child, tuple(attributes), is_rust))
        elif child.type == "impl_item":
            name = text_of(child.child_by_field_name("type")).split("<")[0]
            path = _inside(above, name)
        if child.type == "attribute_item":
            attributes.append(child)
        elif not _is_comment(child):
            attributes = []
        if child.is_named:
            yield from _tree_parts(child, path, is_rust)


# ---- the rules ----


def parts_of(path: Path, rel: str) -> list[Part]:
    """Every named definition of a code file."""
    language = str(language_of(rel))  # The loader refuses a rule about any other file.
    if path.stat().st_size > CODE_FILE_LIMIT:
        raise DoesNotParse(f"{rel} has more than {CODE_FILE_LIMIT >> 10} KiB")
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
    by_name: dict[str, list[Part]] = {}
    for item in parts:
        by_name.setdefault(item.path[-1], []).append(item)
    seen: set[tuple[str, ...]] = set()
    count = 0
    while waiting:
        part = waiting.pop()
        if part.path in seen or part.path[-1] == last:
            continue
        seen.add(part.path)
        called = part.code.called
        count += called[last]
        for name in called.keys() & by_name.keys():
            waiting += by_name.pop(name)
    return count


def _is_as_before(before: Sequence[Part], after: Sequence[Part]) -> bool:
    """The number first: then no more parts are read than the start state has."""
    return len(before) == len(after) and all(
        old.code.shape == new.code.shape for old, new in zip(before, after, strict=True)
    )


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
    files = {call.file for call in task.structure.calls}
    files |= {rule.file for rule in task.structure.unchanged}
    try:
        found = {
            name: parts_of(folder / name, name)
            for name in sorted(files)
            if (folder / name).is_file()
        }
        for call in task.structure.calls:
            if call.file not in found:
                problems.append(f"{call.file} is missing")
                continue
            parts = found[call.file]
            count = _uses(parts, call.caller, call.callee)
            if not _named(parts, call.caller):
                problems.append(f"{call.file} has no {call.caller}")
            elif count < call.at_least:
                problems.append(
                    f"{call.caller} calls {call.callee} {count} time(s), needed {call.at_least}"
                )
        for rule, before in wanted:
            if not _is_as_before(before, _named(found.get(rule.file, []), rule.name)):
                problems.append(f"{rule.name} in {rule.file} is not as it was")
    except DoesNotParse as error:
        problems.append(str(error))
    if problems:
        return CheckResult(NAME, FAIL, "; ".join(problems))
    count = len(task.structure.calls) + len(task.structure.unchanged)
    return CheckResult(NAME, PASS, f"{count} structure rule(s) hold")
