"""What new Rust code may use: the language and the listed parts of the standard library.

The rules read the tokens and not only the tree, because the body of a macro is nothing but tokens.
Every path that starts at `std`, `core` or `alloc` must go on to a listed part, so an alias, a group
or a macro cannot hide the way to the process or to files. The compiler refuses unsafe code again
(`run_rust.py`).
"""

from __future__ import annotations

import re
from itertools import pairwise
from pathlib import Path
from typing import NamedTuple

from tree_sitter import Node

from harness_eval.graders.model import Use, words
from harness_eval.stub_audit.model import Source
from harness_eval.stub_audit.tree import line_of, parse, text_of, walk

ROOTS = frozenset({"std", "core", "alloc"})
SAFE_PARTS = words(
    "any array ascii assert assert_eq assert_ne bool borrow boxed cell char clone cmp collections "
    "convert debug_assert default error f32 f64 fmt format future hash hint i8 i16 i32 i64 i128 "
    "isize iter marker matches mem num ops option pin prelude primitive rc result slice str string "
    "sync task time u8 u16 u32 u64 u128 unreachable usize vec write writeln"
)
REFUSED_MACROS = words("include include_str include_bytes env option_env asm global_asm naked_asm")
TEST_MACROS = words("assert assert_eq assert_ne panic matches unreachable")
REFUSED_ATTRIBUTES = words(
    "link link_section link_name used no_mangle export_name global_allocator panic_handler feature "
    "proc_macro proc_macro_derive proc_macro_attribute naked ctor dtor test_case"
)
EQUALITY = "PartialEq"
# Words that can stand before a path that starts with `::`. After any other word it goes on.
KEYWORDS = words(
    "as async await break const continue dyn else enum fn for if impl in let loop match mod move "
    "mut pub ref return static struct trait type use where while yield"
)
WHOLE = {"string_literal", "raw_string_literal", "char_literal", "line_comment", "block_comment"}
MACROS = {"macro_definition", "token_tree"}
WORD = re.compile(r"\w+")
TRAIT_FROM_OUTSIDE = re.compile(r"\bimpl (?:< [^>]*> )?\$")


class Token(NamedTuple):
    """`in_macro` is true inside a macro call or definition, where a word can become a path."""

    text: str
    line: int
    in_macro: bool


def tokens_of(root: Node) -> list[Token]:
    """The tokens of the file. A comment gives none, and a literal gives one without its text."""
    found: list[Token] = []
    stack = [(root, False)]
    while stack:
        node, in_macro = stack.pop()
        if node.type in WHOLE:
            if "comment" not in node.type:
                found.append(Token('""', line_of(node), in_macro))
            continue
        if node.child_count:
            inside = in_macro or node.type in MACROS
            stack.extend((child, inside) for child in reversed(node.children))
            continue
        for part in re.findall(r"::|\w+|\S", text_of(node).removeprefix("r#")):
            found.append(Token(part, line_of(node), in_macro))
    return found


class _Reader:
    def __init__(self, root: Node) -> None:
        self.root = root
        self.tokens = tokens_of(root)
        self.found: list[Use] = []

    def refuse(self, line: int, message: str) -> None:
        self.found.append(Use(line, message, message))

    def at(self, index: int) -> str:
        return self.tokens[index].text if 0 <= index < len(self.tokens) else ""

    def read(self) -> list[Use]:
        for index, (text, line, _) in enumerate(self.tokens):
            following = self.at(index + 1)
            if text in {"unsafe", "extern"}:
                self.refuse(line, f"uses {text}")
            elif text in ROOTS and not self._own_path(index):
                self._library(index, line)
            elif following == "!" and text in REFUSED_MACROS and self.at(index + 2) in {*"([{"}:
                self.refuse(line, f"uses {text}!, which reads something else while it builds")
            elif text == "macro_rules" and self.at(index + 2) in TEST_MACROS:
                self.refuse(line, f"replaces the macro {self.at(index + 2)}!")
            elif text == EQUALITY and not self._names_equality_only(index):
                self.refuse(line, f"gives {text} another name or hands it to a macro")
            elif text == "#" and (following == "[" or self.at(index + 2) == "["):
                self._attribute(index, line)
        self._equality()
        return sorted(self.found, key=lambda item: item.line)

    def _names_equality_only(self, index: int) -> bool:
        """False when the trait could be written by hand under another name or by a macro."""
        if self.at(index + 1) == "as":
            return False
        if not self.tokens[index].in_macro:
            return True
        while self.at(index - 1) == "::":
            index -= 2
        if self.at(index - 1) in {":", "+"}:
            return True
        while self.at(index) == "," or WORD.fullmatch(self.at(index)):
            index -= 1
        return self.at(index - 1) == "derive"

    def _own_path(self, index: int) -> bool:
        """True for `crate::core::x`, `self::std` and a field or method with such a name."""
        before, first = self.at(index - 1), self.at(index - 2)
        goes_on = bool(WORD.fullmatch(first)) and first not in KEYWORDS
        return before == "." or (before == "::" and goes_on)

    def _library(self, index: int, line: int) -> None:
        root, part = self.at(index), self.at(index + 2)
        if self.at(index + 1) != "::":
            # Elsewhere it is a name that the answer made itself, such as a variable `core`.
            if self.tokens[index].in_macro or self.at(index + 1) == "as":
                self.refuse(line, f"uses {root} without saying which part")
        elif part == "{":
            for name in self._group(index + 2):
                self._part(line, root, name, "")
        else:
            self._part(line, root, part, self.at(index + 3))

    def _part(self, line: int, root: str, part: str, after: str) -> None:
        if part == "panic" and after == "!":
            return
        if part not in SAFE_PARTS:
            self.refuse(line, f"uses {root}::{part}")

    def _group(self, index: int) -> list[str]:
        """The first word of each entry of `{a, b::{c, d}, e as f}`."""
        names: list[str] = []
        depth, start = 0, True
        for token in self.tokens[index:]:
            if token.text == "{":
                depth += 1
            elif token.text == "}":
                depth -= 1
                if depth == 0:
                    break
            elif token.text == "," and depth == 1:
                start = True
            elif start and token.text != "::":
                names.append(token.text)
                start = False
        return names

    def _attribute(self, index: int, line: int) -> None:
        depth = 0
        inside: list[str] = []
        for token in self.tokens[index + 1 :]:
            depth += {"[": 1, "]": -1}.get(token.text, 0)
            inside.append(token.text)
            if depth == 0 and token.text == "]":
                break
        for name in REFUSED_ATTRIBUTES & set(inside):
            self.refuse(line, f"uses the attribute {name}")
        if ("path", "=") in pairwise(inside):
            self.refuse(line, "takes a module from another file")

    def _equality(self) -> None:
        """A hand-written PartialEq can say that a value equals everything. A derive cannot."""
        for node in walk(self.root):
            if node.type == "impl_item":
                trait = text_of(node.child_by_field_name("trait")).split("<")[0].split("::")[-1]
                if trait.strip() == EQUALITY:
                    self.refuse(line_of(node), f"writes {EQUALITY} by hand")
            elif node.type == "macro_definition":
                text = " ".join(token.text for token in tokens_of(node))
                if TRAIT_FROM_OUTSIDE.search(text):
                    self.refuse(line_of(node), "writes a trait whose name the macro is given")


def uses(source: bytes, path: str, folder: Path) -> list[Use]:
    """Everything in one Rust file that plain code does not need."""
    try:
        text = source.decode("utf-8")
    except UnicodeDecodeError:
        return [Use(1, "encoding", "is not written in UTF-8")]
    root, _ = parse(Source(path, tuple(text.split("\n")), False), text, "rust")
    return _Reader(root).read()
