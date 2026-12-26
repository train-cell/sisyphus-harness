"""Command lines of a guide, checked against the real --help of the program.

A line that starts with the program's command name must name a command that the program has, and
each option of the line must appear in the help of that command. Positional words are not judged.
"""

from __future__ import annotations

import re
import shlex
from pathlib import Path

from doc_check.home import execute

LISTED = re.compile(r"^  (\S+(?: \S+)*?)\s{2,}\S")
MAX_WORDS = 3
HELP_TIMEOUT = 60.0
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
            if (match := LISTED.match(line)) and not match.group(1).startswith("-")
        }
    return _names[key]


def check_help(body: str, program: list[str], home: Path, command: str = "sisyphus") -> list[str]:
    """The problems of the command lines of one block. A problem is a text, without its place."""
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
        if not words or words[0] != command:
            problems.append(f"not a command of the program: {line}")
            continue
        rest = words[1:]
        command_words: list[str] = []
        if rest and not rest[0].startswith("-"):
            for count in range(min(MAX_WORDS, len(rest)), 0, -1):
                if " ".join(rest[:count]) in names:
                    command_words = rest[:count]
                    break
            else:
                problems.append(f"no such command: {rest[0]}")
                continue
        shown = " ".join([command, *command_words])
        help_text = _help_text(program, command_words, home)
        if help_text is None:
            problems.append(f"the help of {shown} does not answer")
            continue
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
