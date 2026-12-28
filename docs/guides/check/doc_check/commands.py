"""Command lines of a guide, read by the program itself and compared with its --help.

The program says whether it has such a command, and whether it takes these words after it. Nothing
runs. What a word means is not judged: a project or a model that does not exist is an example. Each
long option must stand in the help of its command too, or nobody could look it up.
"""

from __future__ import annotations

import json
import re
import shlex
from pathlib import Path

from doc_check.brand import BRAND
from doc_check.home import execute

READER = Path(__file__).with_name("command_lines.mjs")
HELP_TIMEOUT = 60.0
OPERATORS = frozenset("|&;()")
ASSIGNMENT = re.compile(r"^[A-Za-z_]\w*=")
_helps: dict[tuple[str, ...], str | None] = {}


def _help_text(program: list[str], name: str, home: Path) -> str | None:
    """The help of this command, read once for each program. None when it does not answer."""
    key = (*program, name)
    if key not in _helps:
        result = execute([*program, *name.split(), "--help"], home, HELP_TIMEOUT)
        is_there = not result.timed_out and result.exit_code == 0
        _helps[key] = result.output if is_there else None
    return _helps[key]


def _parts(line: str) -> list[list[str]]:
    """The commands of a line, as a shell takes it apart: at `|`, `&`, `;` and brackets, without
    the variables in front of a command and without the files that it reads or writes."""
    reader = shlex.shlex(line, posix=True, punctuation_chars=True)
    reader.whitespace_split = True
    parts: list[list[str]] = [[]]
    is_file = False
    for word in reader:
        if is_file:
            is_file = False
        elif set(word) & set("<>") and set(word) <= set("<>&|"):
            is_file = True
            if parts[-1] and parts[-1][-1].isdigit() and f"{parts[-1][-1]}{word}" in line:
                parts[-1].pop()
        elif set(word) <= OPERATORS:
            parts.append([])
        elif parts[-1] or ASSIGNMENT.match(word) is None:
            parts[-1].append(word)
    return [part for part in parts if part]


def _lines(body: str) -> list[str]:
    """The lines of a block that a person would type. One that ends with `\\` goes on below."""
    whole = re.sub(r"[ \t]*\\\n[ \t]*", " ", body)
    lines = (line.strip().removeprefix("$ ").strip() for line in whole.split("\n"))
    return [line for line in lines if line and not line.startswith("#")]


def only_the_program(body: str, command: str = BRAND["command"]) -> bool:
    """Whether every line of a block is a call of the program, and nothing else."""
    lines = _lines(body)
    return bool(lines) and all(re.match(rf"{re.escape(command)}(?:\s|$)", line) for line in lines)


def _read(calls: list[list[str]], program: list[str], home: Path) -> list[dict[str, str]]:
    """What the program says about each call: the name of its command, or what is wrong."""
    argv = [program[0], str(READER), str(Path(program[-1]).parent), json.dumps(calls)]
    result = execute(argv, home, HELP_TIMEOUT)
    if result.timed_out or result.exit_code != 0:
        raise RuntimeError(f"the program does not read its commands: {result.output[-400:]}")
    answers: list[dict[str, str]] = json.loads(result.output)
    return answers


def _undocumented(words: list[str], name: str, help_text: str, command: str) -> list[str]:
    options = {word.split("=", 1)[0] for word in words if re.match(r"--\w", word)} - {"--help"}
    return [
        f"option {option} is not in the help of {command} {name}".rstrip()
        for option in sorted(options)
        if re.search(rf"(?<![\w-]){re.escape(option)}(?![\w-])", help_text) is None
    ]


def check_help(
    body: str, program: list[str], home: Path, command: str = BRAND["command"]
) -> list[str]:
    """The problems of the command lines of one block. A problem is a text, without its place.

    A line with a pipe or `&&` is checked only where the program is named. Any other part of it
    is shell, and it is not judged here. A line where the program is named nowhere is a problem.
    """
    problems: list[str] = []
    calls: list[list[str]] = []
    inside = re.compile(rf"(?:[$<>]\(|`)\s*{re.escape(command)}\b")
    for line in _lines(body):
        try:
            parts = _parts(line)
        except ValueError as error:
            problems.append(f"cannot read the line {line!r}: {error}")
            continue
        if any(inside.search(word) for part in parts for word in part):
            problems.append(f"give the call inside of this line a line of its own: {line}")
            continue
        named = [part[1:] for part in parts if part[0] == command]
        if not named:
            problems.append(f"not a command of the program: {line}")
        calls += named
    for words, answer in zip(calls, _read(calls, program, home) if calls else [], strict=True):
        if "problem" in answer:
            problems.append(answer["problem"])
            continue
        help_text = _help_text(program, answer["name"], home)
        if help_text is None:
            problems.append(f"the help of {command} {answer['name']} does not answer")
        else:
            problems.extend(_undocumented(words, answer["name"], help_text, command))
    return problems
