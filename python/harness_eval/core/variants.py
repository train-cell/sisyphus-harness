"""Wrong versions of a change. Tests that notice none of them prove nothing.

Three kinds: the code as it was before, the new and changed functions without anything in them, and
the new lines with one small mistake (`harness_eval.graders.mutants`).
"""

from __future__ import annotations

import difflib
from collections.abc import Iterator
from functools import lru_cache
from typing import Final

import tree_sitter_python
from tree_sitter import Language, Node, Parser

from harness_eval.graders.mutants import Mutant, changes_of
from harness_eval.stub_audit import language_of
from harness_eval.stub_audit.tree import line_of, parser_for, walk_with_parents

# More of them would show little more, and each one costs a start of the tests.
MOST_MISTAKES: Final = 24
FUNCTIONS: Final = {
    "function_definition",
    "function_declaration",
    "generator_function_declaration",
    "method_definition",
    "arrow_function",
    "function_expression",
    "function_item",
}
# What a version says that is the same one in other words.
REMARK: Final = "said once more"
# What stands in the place of a body. Rust has no value that fits everywhere.
EMPTY: Final = {
    "python": "return None",
    "typescript": "{}",
    "tsx": "{}",
    "rust": '{ unimplemented!("nothing is in here") }',
}


@lru_cache(maxsize=1)
def _python() -> Parser:
    return Parser(Language(tree_sitter_python.language()))


def _bodies(root: Node, wanted: set[int]) -> Iterator[Node]:
    """The bodies of the outermost functions in which one of these lines stands."""
    end = -1
    for node, _ in walk_with_parents(root):
        if node.type not in FUNCTIONS or node.start_byte < end:
            continue
        body = node.child_by_field_name("body")
        lines = range(line_of(node), node.end_point[0] + 2)
        if body is not None and not wanted.isdisjoint(lines):
            end = node.end_byte
            yield body


def _new_lines(before: str, after: str) -> set[int]:
    old, new = before.splitlines(), after.splitlines()
    blocks = difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
    return {
        line + 1 for tag, _, _, start, end in blocks if tag != "equal" for line in range(start, end)
    }


def emptied(path: str, before: str, after: str) -> str | None:
    """`after`, where each function with a new line does nothing. Nothing when there is none."""
    language = language_of(path)
    if language is None:
        return None
    parser = _python() if language == "python" else parser_for(language)
    source = after.encode("utf-8")
    bodies = list(_bodies(parser.parse(source).root_node, _new_lines(before, after)))
    for body in reversed(bodies):
        put = EMPTY[language]
        if body.type not in ("block", "statement_block"):
            # `(x) => x + 1`
            put = "undefined"
        source = source[: body.start_byte] + put.encode() + source[body.end_byte :]
    return source.decode("utf-8") if bodies else None


def same(path: str, after: str) -> str | None:
    """`after` with other words for a reader only, in each function and at the end. It does what it
    did, so a test that says no to it has read the code instead of asking it."""
    language = language_of(path)
    if language is None:
        return None
    source = after.encode("utf-8")
    parser = _python() if language == "python" else parser_for(language)
    root = parser.parse(source).root_node
    everywhere = set(range(1, root.end_point[0] + 2))
    for body in reversed(list(_bodies(root, everywhere))):
        if language == "python":
            place, words = body.start_byte, f"# {REMARK}\n{' ' * body.start_point[1]}"
        else:
            is_block = source[body.start_byte : body.start_byte + 1] == b"{"
            place, words = body.start_byte + is_block, f"/* {REMARK} */"
        source = source[:place] + words.encode() + source[place:]
    end = "#" if language == "python" else "//"
    return f"{source.decode('utf-8')}\n{end} {REMARK}\n"


def mistakes(path: str, before: str, after: str) -> list[Mutant]:
    """Some of the small mistakes, from everywhere in the new lines and always the same ones."""
    found = changes_of(path, before, after)
    if len(found) <= MOST_MISTAKES:
        return found
    step = len(found) / MOST_MISTAKES
    return [found[int(number * step)] for number in range(MOST_MISTAKES)]
