"""Code blocks of a guide: their language, their end and their body.

A checked block (bash, sh, ts, py, json, toml) needs a marker on the line directly above its fence:

    <!-- check: run -->        run it in a temporary home
    <!-- check: help -->       each command line against the real --help
    <!-- check: parse -->      only its form (JSON or TOML)
    <!-- check: schema NAME -->  its form and the schema of the type NAME
    <!-- check: reason WHY --> not run, with the reason
"""

from __future__ import annotations

import re

from doc_check.model import CHECKED, Block, Problem, ends_for

KINDS = frozenset({"run", "help", "parse", "schema", "reason"})
OPEN = re.compile(r"^ {0,3}```([^`\s]*)[^`]*$")
CLOSE = re.compile(r"^ {0,3}```\s*$")
MARKER = re.compile(r"^<!--\s*check:\s*(.*?)\s*-->$")


def find_blocks(path: str, text: str) -> tuple[list[Block], list[Problem]]:
    """The checked blocks of one file, and the problems with their ends."""
    lines = text.split("\n")
    blocks: list[Block] = []
    problems: list[Problem] = []
    index = 0
    while index < len(lines):
        opened = OPEN.match(lines[index])
        if opened is None:
            index += 1
            continue
        language = opened.group(1).lower()
        start = index
        closing = start + 1
        while closing < len(lines) and not CLOSE.match(lines[closing]):
            closing += 1
        index = closing + 1
        if language not in CHECKED:
            continue
        body = "\n".join(lines[start + 1 : closing])
        fence = start + 1
        if closing >= len(lines):
            problems.append(Problem(path, fence, "code block is not closed"))
        marker = MARKER.match(lines[start - 1]) if start > 0 else None
        if marker is None:
            problems.append(
                Problem(path, fence, "code block without an end: put a check marker above it")
            )
            continue
        kind, _, arg = marker.group(1).partition(" ")
        arg = arg.strip()
        if kind not in KINDS:
            problems.append(Problem(path, fence, f"unknown check: {kind or 'empty marker'}"))
        elif kind not in ends_for(language):
            problems.append(Problem(path, fence, f"a {language} block cannot have the {kind} end"))
        elif kind == "reason" and not arg:
            problems.append(Problem(path, fence, "reason needs words: say why it is not run"))
        elif kind == "schema" and not arg:
            problems.append(Problem(path, fence, "schema needs the name of its type"))
        else:
            blocks.append(Block(path, fence, language, body, kind, arg))
    return blocks, problems
