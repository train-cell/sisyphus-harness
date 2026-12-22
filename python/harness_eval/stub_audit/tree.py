"""Small helpers around Tree-sitter for the TypeScript and Rust rules."""

from __future__ import annotations

import re
from collections.abc import Iterator
from functools import lru_cache

import tree_sitter_rust
import tree_sitter_typescript
from tree_sitter import Language, Node, Parser

from harness_eval.stub_audit.model import Finding, Source

# Correct code that the pinned grammars do not know yet. The words are blanked before parsing;
# the compilers check the real text.
NEWER_SYNTAX = {
    "rust": re.compile(r"\bsafe(?=\s+(?:fn|static)\b)"),
    "typescript": re.compile(r"(?<=\bexport )type(?=\s*\*)"),
    "tsx": re.compile(r"(?<=\bexport )type(?=\s*\*)"),
}


@lru_cache(maxsize=4)
def parser_for(language: str) -> Parser:
    grammars = {
        "typescript": tree_sitter_typescript.language_typescript,
        "tsx": tree_sitter_typescript.language_tsx,
        "rust": tree_sitter_rust.language,
    }
    return Parser(Language(grammars[language]()))


def parse(file: Source, source: str, language: str) -> tuple[Node, list[Finding]]:
    """The syntax tree, and a finding when a part of the file cannot be read."""
    known = NEWER_SYNTAX[language].sub(lambda match: " " * len(match.group(0)), source)
    root = parser_for(language).parse(known.encode("utf-8")).root_node
    if not root.has_error:
        return root, []
    broken = next((node for node in walk(root) if node.is_error or node.is_missing), root)
    return root, [file.finding(line_of(broken), "syntax", "does not parse")]


def walk(node: Node) -> Iterator[Node]:
    stack = [node]
    while stack:
        current = stack.pop()
        yield current
        stack.extend(reversed(current.children))


def text_of(node: Node | None) -> str:
    return node.text.decode("utf-8", errors="replace") if node and node.text else ""


def line_of(node: Node) -> int:
    return node.start_point[0] + 1


def explained(file: Source, node: Node) -> bool:
    return file.explains(line_of(node), node.end_point[0] + 1)


def statements(block: Node) -> list[Node]:
    return [child for child in block.named_children if "comment" not in child.type]
