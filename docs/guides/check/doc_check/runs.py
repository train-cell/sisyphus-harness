"""Blocks that are run, and the check of blocks that are only read.

A shell block runs in bash with its command name replaced by the real program. A Python block runs
as a file with the interpreter of this check, a TypeScript or JavaScript one as a module of Node.
Each run has its own temporary home, and on a Mac a wall around it (wall.py). A block fails when its
exit code is not the one it expects, which is 0 unless the marker says `exit=N`. `at=checkout`
starts it in the folder of the repository, for a command that only reads there; its home is a
temporary one all the same.
"""

from __future__ import annotations

import json
import re
import shlex
import sys
import tomllib
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

from doc_check.brand import BRAND, REPO
from doc_check.commands import check_help
from doc_check.home import TEST_KERNEL, RunResult, execute, new_home, remove_home
from doc_check.model import JAVASCRIPT, PYTHON, SHELL, Block
from doc_check.wall import walled

PYTHON_PACKAGES = REPO / "python"
EXIT_MARK = re.compile(r"^exit=(\d+)$")
# What differs from run to run, such as an ID or a time, is written so in a shown line.
DOTS = "…"
TIME_MARK = re.compile(r"^timeout=(\d+(?:\.\d+)?)$")
IN_CHECKOUT = "at=checkout"
# The demo is the slowest block, and it says 600.
MOST_SECONDS = 900
__all__ = ["RunResult", "run_block", "run_script"]


@dataclass(frozen=True)
class Terms:
    """What the marker of a run block says: the exit code, the time it may take, and the place."""

    exit_code: int = 0
    timeout: float | None = None
    at: Path | None = None


def with_program(script: str, program: list[str], command: str) -> str:
    """The script, with the command name as a function of bash that starts the real program.

    So the name works wherever a shell takes a command, and no file has to be made for it.
    """
    return f'{command}() {{ {shlex.join(program)} "$@"; }}\nexport -f {command}\n{script}'


def _in_home(
    cache: Path | None, prepare: Callable[[Path], list[str]], timeout: float, at: Path | None = None
) -> RunResult:
    home = new_home(cache)
    try:
        return execute(walled(prepare(home), home), home, timeout, at, TEST_KERNEL)
    finally:
        remove_home(home)


def run_script(
    script: str,
    program: list[str],
    cache: Path | None,
    timeout: float = 120.0,
    command: str = BRAND["command"],
    at: Path | None = None,
) -> RunResult:
    """Runs a shell script in a new home. Its first failing line ends it."""
    text = with_program(script, program, command)
    return _in_home(cache, lambda _: ["bash", "-e", "-o", "pipefail", "-c", text], timeout, at)


def _load(block: Block) -> object:
    """The value of a JSON or TOML block. Raises the decoder's error when it is not valid."""
    if block.language == "toml":
        return tomllib.loads(block.body)
    return json.loads(block.body)


def _is_json(text: str) -> bool:
    try:
        json.loads(text)
    except json.JSONDecodeError:
        return False
    return True


def _parse_problems(block: Block) -> list[str]:
    """A JSON block is one value, or JSON Lines: one value on each line, as the protocol shows."""
    try:
        _load(block)
    except json.JSONDecodeError as error:
        lines = [line for line in block.body.split("\n") if line.strip()]
        if len(lines) > 1 and all(_is_json(line) for line in lines):
            return []
        return [f"not valid JSON: {error.msg} at line {error.lineno}"]
    except tomllib.TOMLDecodeError as error:
        return [f"not valid TOML: {error}"]
    return []


def _schema_problems(block: Block) -> list[str]:
    try:
        value = _load(block)
    except json.JSONDecodeError as error:
        return [f"not valid JSON: {error.msg} at line {error.lineno}"]
    except tomllib.TOMLDecodeError as error:
        return [f"not valid TOML: {error}"]
    if str(PYTHON_PACKAGES) not in sys.path:
        sys.path.insert(0, str(PYTHON_PACKAGES))
    from harness_protocol.validate import validate

    problem = validate(block.arg, value)
    if problem is None:
        return []
    return [f"not valid as {block.arg}: {problem}"]


def _with_file(name: str, body: str, interpreter: str) -> Callable[[Path], list[str]]:
    def prepare(home: Path) -> list[str]:
        (home / name).write_text(body, encoding="utf-8")
        return [interpreter, str(home / name)]

    return prepare


def terms_of(arg: str) -> Terms | str:
    """The words of the marker, separated by spaces. A word that it does not know comes back."""
    terms = Terms()
    for word in arg.split():
        if found := EXIT_MARK.match(word):
            terms = replace(terms, exit_code=int(found.group(1)))
        elif found := TIME_MARK.match(word):
            terms = replace(terms, timeout=float(found.group(1)))
        elif word == IN_CHECKOUT:
            terms = replace(terms, at=REPO)
        else:
            return word
    return terms


def _contains(actual: object, expected: object) -> bool:
    """Whether the expected JSON value is a part of the actual one: every key shown is there."""
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(
            key in actual and _contains(actual[key], value) for key, value in expected.items()
        )
    if isinstance(expected, list):
        return (
            isinstance(actual, list)
            and len(actual) == len(expected)
            and all(_contains(item, wanted) for item, wanted in zip(actual, expected, strict=True))
        )
    # For Python true is 1.
    return actual == expected and isinstance(actual, bool) == isinstance(expected, bool)


def shows_problems(output: str, shown: str, language: str) -> list[str]:
    """The lines of a shows block must come in the output, in order. JSON must be a part of it."""
    if language == "json":
        try:
            wanted = json.loads(shown)
        except json.JSONDecodeError as error:
            return [f"the shown JSON is not valid: {error.msg}"]
        try:
            actual = json.loads(output)
        except json.JSONDecodeError:
            return ["the output is not JSON, and the guide shows JSON"]
        if _contains(actual, wanted):
            return []
        return [f"the output does not show the JSON: {shown.strip()[:200]}"]
    rest = iter([line.strip() for line in output.splitlines()])
    for line in (line.strip() for line in shown.splitlines()):
        # Dots alone say that lines are left out, which is always allowed.
        if line in ("", DOTS):
            continue
        wanted = re.compile(".*".join(re.escape(part) for part in line.split(DOTS)))
        if not any(wanted.fullmatch(one) for one in rest):
            return [f"the output does not show the line: {line}"]
    return []


def result_problems(block: Block, terms: Terms, result: RunResult, limit: float) -> list[str]:
    """What is wrong with a run: its time, its exit code, or the lines that it does not show."""
    if result.timed_out:
        return [f"timed out after {limit:g} s"]
    if result.exit_code != terms.exit_code:
        lines = [line.strip() for line in result.output.splitlines() if line.strip()]
        last = f": {lines[-1][:200]}" if lines else ""
        return [f"exit {result.exit_code}, expected exit {terms.exit_code}{last}"]
    found = [f"it leaves a program at work: {name[:200]}" for name in result.left]
    if block.shows is not None:
        found += shows_problems(result.output, block.shows, block.shows_language)
    return found


def run_block(
    block: Block,
    program: list[str],
    cache: Path | None,
    timeout: float = 120.0,
    command: str = BRAND["command"],
) -> list[str]:
    """The problems of one checked block. A block with a reason is not run and has none."""
    if block.kind == "reason":
        return []
    if block.kind == "parse":
        return _parse_problems(block)
    if block.kind == "schema":
        return _schema_problems(block)
    if block.kind == "help":
        home = new_home(cache)
        try:
            return check_help(block.body, program, home, command)
        finally:
            remove_home(home)
    terms = terms_of(block.arg)
    if isinstance(terms, str):
        return [f"the marker knows exit=N, timeout=S and {IN_CHECKOUT}, and not {terms}"]
    limit = terms.timeout if terms.timeout is not None else timeout
    if not 1 <= limit <= MOST_SECONDS:
        return [f"a block may take 1 to {MOST_SECONDS} s, and not {limit:.0f}"]
    if block.language in SHELL:
        result = run_script(block.body, program, cache, limit, command, terms.at)
    elif block.language in PYTHON:
        prepare = _with_file("block.py", block.body, sys.executable)
        result = _in_home(cache, prepare, limit, terms.at)
    else:
        name = "block.mjs" if block.language in JAVASCRIPT else "block.ts"
        result = _in_home(cache, _with_file(name, block.body, "node"), limit, terms.at)
    return result_problems(block, terms, result, limit)
