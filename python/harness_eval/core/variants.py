"""Wrong versions of a change. Tests that notice none of them prove nothing.

Three kinds: the code as it was before, the new and changed functions without anything in them, and
the new lines with one small mistake (`harness_eval.graders.mutants`).
"""

from __future__ import annotations

import difflib
import re
import secrets
from collections.abc import Collection, Iterator
from functools import lru_cache
from itertools import pairwise
from typing import Final

import tree_sitter_python
from tree_sitter import Language, Node, Parser

from harness_eval.graders.mutants import Mutant, changes_of
from harness_eval.stub_audit import language_of
from harness_eval.stub_audit.tree import line_of, parser_for, text_of, walk_with_parents

# More of them would show little more, and each one costs a start of the tests.
MOST_MISTAKES: Final = 24
# Whether `zip` looks at the lengths. The style wants the word, and hardly any test can notice it.
_LENGTHS: Final = re.compile(r"(\bzip\((?:[^()\n]|\([^()\n]*\))*, strict=)(?:True|False)(?=\))")
FUNCTIONS: Final = {
    "function_definition",
    "function_declaration",
    "generator_function_declaration",
    "method_definition",
    "arrow_function",
    "function_expression",
    "function_item",
}
# What stands in the place of a body.
EMPTY: Final = {"python": b"return None", "typescript": b"{}", "tsx": b"{}"}
# Rust has no value that fits everywhere, so there the function ends its test. The old body stays
# behind the end, where nothing reaches it: only from it Rust knows which type a result like
# `impl Iterator` is, and without one the version does not build.
ENDS: Final = b'{ if true { panic!("nothing is in here") } '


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


def new_lines(before: str, after: str) -> set[int]:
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
    bodies = list(_bodies(parser.parse(source).root_node, new_lines(before, after)))
    for body in reversed(bodies):
        old = source[body.start_byte : body.end_byte]
        if language == "rust":
            put = ENDS + old + b" }"
        elif body.type in ("block", "statement_block"):
            put = EMPTY[language]
        else:
            # `(x) => x + 1`
            put = b"undefined"
        source = source[: body.start_byte] + put + source[body.end_byte :]
    return source.decode("utf-8") if bodies else None


def same(path: str, after: str) -> str | None:
    """`after` in other words: in each function a remark and a text that nothing reads, and a remark
    at the end. It does what it did. So a test that says no to it has not asked the code, but knows
    it by its text or by what the compiler has made of it. The words are new ones each time, or a
    test could take them out before it reads."""
    language = language_of(path)
    if language is None:
        return None
    remark = " ".join(secrets.token_hex(4) for _ in range(3))
    source = after.encode("utf-8")
    parser = _python() if language == "python" else parser_for(language)
    root = parser.parse(source).root_node
    everywhere = set(range(1, root.end_point[0] + 2))
    for body in reversed(list(_bodies(root, everywhere))):
        for place, words in _in_other_words(language, body, remark):
            source = source[:place] + words.encode() + source[place:]
    end = "#" if language == "python" else "//"
    return f"{source.decode('utf-8')}\n{end} {remark}\n"


def _in_other_words(language: str, body: Node, remark: str) -> list[tuple[int, str]]:
    """The words for one function with their places, the last one first."""
    text = secrets.token_hex(8)
    begin, first = body.start_byte, _first_step(body)
    if language == "python":
        # On lines of their own, also in `def f(): return 1`.
        line = f"\n{' ' * body.start_point[1]}"
        step = f'_{text} = "{text}"'
        after_words = (first, line + step) if first > begin else (begin, step + line)
        return [after_words, (begin, f"# {remark}{line}")]
    if body.type not in ("block", "statement_block"):
        # `(x) => x + 1` has no room for a step.
        return [(begin, f"/* {remark} */")]
    step = f'let _ = "{text}";' if language == "rust" else f'void "{text}";'
    return [(first if first > begin else begin + 1, step), (begin + 1, f"/* {remark} */")]


def _first_step(body: Node) -> int:
    """Behind what has to stand first in a function: its documentation, or a rule for the compiler.
    The begin of the body when there is none."""
    place = body.start_byte
    for child in body.named_children:
        is_text = child.type == "expression_statement" and child.named_children[0].type == "string"
        is_rule = child.type == "inner_attribute_item"
        if is_text or is_rule or text_of(child).startswith(("//!", "/*!")):
            place = child.end_byte
        elif "comment" not in child.type:
            break
    return place


def lines_of_tests(path: str, after: str) -> set[int]:
    """In Rust a file of the code can hold tests too, in a module of their own. The compiler leaves
    it out of the program."""
    found = set[int]()
    if language_of(path) != "rust":
        return found
    for node, _ in walk_with_parents(parser_for("rust").parse(after.encode("utf-8")).root_node):
        above = node.prev_named_sibling if node.type == "mod_item" else None
        while above is not None and (above.type == "attribute_item" or "comment" in above.type):
            if "".join(text_of(above).split()) == "#[cfg(test)]":
                found.update(range(line_of(node), node.end_point[0] + 2))
            above = above.prev_named_sibling
    return found


def _same_lengths(code: str) -> str:
    return _LENGTHS.sub(r"\1", code)


def mistakes(path: str, before: str, after: str, known: Collection[str] = ()) -> list[Mutant]:
    """Some of the small mistakes, from everywhere in the new lines. When there are too many, a lot
    says which: otherwise somebody could write tests for just those that are asked. `known` are the
    texts of the ones that came before, and none of them comes again."""
    tests, whole = lines_of_tests(path, after), _same_lengths(after)
    found = [
        one
        for one in changes_of(path, before, after)
        if one.line not in tests and _same_lengths(one.text) != whole and one.text not in known
    ]
    if len(found) <= MOST_MISTAKES:
        return found
    ends = [number * len(found) // MOST_MISTAKES for number in range(MOST_MISTAKES + 1)]
    return [secrets.choice(found[start:end]) for start, end in pairwise(ends)]
