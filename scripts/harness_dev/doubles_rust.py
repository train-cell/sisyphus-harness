"""Stand-ins in Rust tests: a type of the test that does the work of one of our traits, a library
of mocks, and code that is another one while it is tested."""

from __future__ import annotations

import re

from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.rust_rules import spots
from harness_eval.stub_audit.tree import line_of, parse, text_of
from tree_sitter import Node

from harness_dev.doubles import OURS, PRETENDS, TestFile
from harness_dev.doubles_ours import Ours

MOCKS = re.compile(r"\b(?:mockall|mockito|automock|faux|unimock|mock_derive)\b")
# The program that people start does another thing here than the one that is tested.
ANOTHER = re.compile(r"\bcfg\w*\s*\(.*\bnot\s*\(\s*test\b|\bcfg!\s*\(.*\btest\b", re.DOTALL)

# `use harness_x::Journal as Book;`
RENAMED = re.compile(r"\b(\w+)\s+as\s+(\w+)\s*[,;}]")
FOR_TESTS = re.compile(r"#\[\s*cfg\s*\(\s*(?:(?:all|any)\s*\(\s*)?test\b")


def _is_for_tests(node: Node) -> bool:
    """`#[cfg(test)]` above one item that stands in no module for tests."""
    above = node.prev_named_sibling
    while above is not None and above.type in {"attribute_item", "line_comment"}:
        if FOR_TESTS.match(text_of(above)):
            return True
        above = above.prev_named_sibling
    return False


def read(file: TestFile, text: str, ours: Ours) -> None:
    root, broken = parse(Source(file.path, tuple(file.lines), True), text, "rust")
    if broken:
        raise ValueError(f"{file.path}: {broken[0].message}")
    is_test = re.match(r"crates/[^/]+/tests/", file.path) is not None

    def add(node: Node, form: str, what: str) -> None:
        file.add((line_of(node), node.end_point[0] + 1), form, OURS, what)

    others = {alias: name for name, alias in RENAMED.findall(text)}
    for node, in_test, _ in spots(root, is_test):
        said = text_of(node)
        if node.type in {"attribute_item", "macro_invocation"} and ANOTHER.match(
            said.lstrip("#[ ")
        ):
            add(node, "another program", said)
        elif not (in_test or _is_for_tests(node)):
            continue
        elif node.type in {"use_declaration", "attribute_item"} and MOCKS.search(said):
            add(node, "mock", said)
        elif node.type == "impl_item":
            trait = re.match(r"[\w:]*", text_of(node.child_by_field_name("trait")))
            name = trait.group(0).rpartition("::")[2] if trait is not None else ""
            if others.get(name, name) in ours.traits:
                add(node, "impl", f"{text_of(node.child_by_field_name('type'))} for {name}")
        elif node.type in {"struct_item", "function_item"}:
            name = text_of(node.child_by_field_name("name"))
            if PRETENDS.fullmatch(name):
                add(node, "named", name)
