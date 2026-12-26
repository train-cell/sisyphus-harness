"""Command lines of a guide, checked against the real --help of the program.

A line that starts with the program's command name must name a command that the program has, and
each option of the line must appear in the help of that command. Positional words are not judged.
"""

from __future__ import annotations

import re
import shlex
from pathlib import Path

from doc_check.brand import BRAND
from doc_check.home import execute

LISTED = re.compile(r"^  (\S+(?: \S+)*?)\s{2,}\S")
MAX_WORDS = 3
HELP_TIMEOUT = 60.0
OPERATORS = frozenset({"|", "||", "&&", ";"})
_names: dict[tuple[str, ...], set[str]] = {}


def _help_text(program: list[str], words: list[str], home: Path) -> str | None:
    """The help that the program prints for these words. None when it does not answer."""
    result = execute([*program, *words, "--help"], home, HELP_TIMEOUT)
    if result.timed_out or result.exit_code != 0:
        return None
    return result.output


def _command_names(program: list[str], home: Path) -> set[str]:
    """The command names that the top-level help lists, read once for each program."""
    key = tuple(program)
    if key not in _names:
        text = _help_text(program, [], home) or ""
        _names[key] = {
            match.group(1)
            for line in text.splitlines()
            if (match := LISTED.match(line)) and match.group(1)[0] not in "-0123456789"
        }
    return _names[key]


def _segments(words: list[str]) -> list[list[str]]:
    """The parts of a line between the shell operators: a pipe, `&&`, `||` and `;`."""
    parts: list[list[str]] = [[]]
    for word in words:
        if word in OPERATORS:
            parts.append([])
        else:
            parts[-1].append(word)
    return [part for part in parts if part]


def _check_call(
    words: list[str], program: list[str], home: Path, command: str, names: set[str]
) -> list[str]:
    """The problems of one call of the program: its command name and the options of its help."""
    rest = words[1:]
    command_words: list[str] = []
    if rest and not rest[0].startswith("-"):
        for count in range(min(MAX_WORDS, len(rest)), 0, -1):
            if " ".join(rest[:count]) in names:
                command_words = rest[:count]
                break
        else:
            return [f"no such command: {rest[0]}"]
    shown = " ".join([command, *command_words])
    help_text = _help_text(program, command_words, home)
    if help_text is None:
        return [f"the help of {shown} does not answer"]
    problems: list[str] = []
    for token in rest[len(command_words) :]:
        if not token.startswith("--"):
            continue
        option = token.split("=", 1)[0]
        if option == "--help":
            continue
        pattern = rf"(?<![\w-]){re.escape(option)}(?![\w-])"
        if re.search(pattern, help_text) is None:
            problems.append(f"option {option} is not in the help of {shown}")
    return problems


def check_help(
    body: str, program: list[str], home: Path, command: str = BRAND["command"]
) -> list[str]:
    """The problems of the command lines of one block. A problem is a text, without its place.

    A line with a pipe or `&&` is checked only where the program is named. Any other part of it
    is shell, and it is not judged here. A line where the program is named nowhere is a problem.
    """
    problems: list[str] = []
    names = _command_names(program, home)
    for raw in body.split("\n"):
        line = raw.strip()
        if line.startswith("$ "):
            line = line[2:].strip()
        if not line or line.startswith("#"):
            continue
        try:
            words = shlex.split(line, comments=True)
        except ValueError as error:
            problems.append(f"cannot read the line {line!r}: {error}")
            continue
        parts = _segments(words)
        calls = [part for part in parts if part and part[0] == command]
        if not calls:
            problems.append(f"not a command of the program: {line}")
            continue
        for call in calls:
            problems.extend(_check_call(call, program, home, command, names))
    return problems
