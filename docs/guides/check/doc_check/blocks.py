"""Code blocks of a guide: their language, their end and their body.

A checked block (bash, sh, ts, py, json, toml) needs a marker on the line directly above its fence:

    <!-- check: run -->        run it in a temporary home
    <!-- check: run exit=N timeout=S -->  run it, expect exit N, stop after S seconds
    <!-- check: help -->       each command line against the real --help
    <!-- check: parse -->      only its form (JSON or TOML)
    <!-- check: schema NAME -->  its form and the schema of the type NAME
    <!-- check: reason WHY --> not run, with the reason
    <!-- check: shows -->      the output that the run block just above must show

A `shows` block is taken with the run block before it: the run block carries its text, and the block
itself is not checked on its own. A plain text block with no marker is prose.
"""

from __future__ import annotations

import re
from dataclasses import replace

from doc_check.model import CHECKED, TEXT, Block, Problem, ends_for

KINDS = frozenset({"run", "help", "parse", "schema", "reason", "shows"})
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
        marker = MARKER.match(lines[start - 1]) if start > 0 else None
        # A plain text block is prose, unless it is marked: then it is output that a run must show.
        if language not in CHECKED and not (language == TEXT and marker is not None):
            continue
        body = "\n".join(lines[start + 1 : closing])
        fence = start + 1
        if closing >= len(lines):
            problems.append(Problem(path, fence, "code block is not closed"))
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
    return _attach_shows(path, blocks, problems)


def _attach_shows(
    path: str, blocks: list[Block], problems: list[Problem]
) -> tuple[list[Block], list[Problem]]:
    """Each `shows` block goes to the run block before it; the shows block is then no block of its own."""
    kept: list[Block] = []
    for block in blocks:
        if block.kind != "shows":
            kept.append(block)
        elif kept and kept[-1].kind == "run" and kept[-1].shows is None:
            kept[-1] = replace(kept[-1], shows=block.body, shows_language=block.language)
        else:
            problems.append(Problem(path, block.line, "shows must follow a run block directly"))
    return kept, problems
