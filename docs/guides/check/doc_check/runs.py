"""Blocks that are run, and the check of blocks that are only read.

A shell block runs in bash with its command name replaced by the real program. A Python or
TypeScript block runs as a file with the interpreter of this check and with Node. Each run has its
own temporary home. A block fails when its exit code is not the one it expects, which is 0 unless
the marker says `exit=N`.
"""

from __future__ import annotations

import json
import re
import shlex
import sys
import tomllib
from collections.abc import Callable
from pathlib import Path

from doc_check.commands import check_help
from doc_check.home import RunResult, execute, new_home, remove_home
from doc_check.model import SCRIPT, SHELL, Block

PYTHON_PACKAGES = Path(__file__).resolve().parents[4] / "python"
EXIT_MARK = re.compile(r"^exit=(\d+)$")
__all__ = ["RunResult", "run_block", "run_script"]


def with_program(script: str, program: list[str], command: str) -> str:
    """The script with each line that starts with the command name using the real program."""
    pattern = re.compile(rf"^(\s*(?:\$\s+)?){re.escape(command)}(?=\s|$)", re.MULTILINE)
    return pattern.sub(lambda match: match.group(1) + shlex.join(program), script)


def _in_home(cache: Path, prepare: Callable[[Path], list[str]], timeout: float) -> RunResult:
    home = new_home(cache)
    try:
        return execute(prepare(home), home, timeout)
    finally:
        remove_home(home)


def run_script(
    script: str,
    program: list[str],
    cache: Path,
    timeout: float = 120.0,
    command: str = "sisyphus",
) -> RunResult:
    """Runs a shell script in a new home. Its first failing line ends it."""
    text = with_program(script, program, command)
    return _in_home(cache, lambda _: ["bash", "-e", "-o", "pipefail", "-c", text], timeout)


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

    error = validate(block.arg, value)
    if error is None:
        return []
    return [f"not valid as {block.arg}: {error}"]


def _with_file(name: str, body: str, argv: list[str]) -> Callable[[Path], list[str]]:
    def prepare(home: Path) -> list[str]:
        (home / name).write_text(body, encoding="utf-8")
        return argv

    return prepare


def _expected_exit(arg: str) -> int | None:
    if arg == "":
        return 0
    found = EXIT_MARK.match(arg)
    return int(found.group(1)) if found else None


def run_block(
    block: Block,
    program: list[str],
    cache: Path,
    timeout: float = 120.0,
    command: str = "sisyphus",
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
    expected = _expected_exit(block.arg)
    if expected is None:
        return [f"the exit marker needs a number: exit=N, not {block.arg}"]
    if block.language in SHELL:
        result = run_script(block.body, program, cache, timeout, command)
    elif block.language in SCRIPT and block.language.startswith("py"):
        argv = [sys.executable, "block.py"]
        result = _in_home(cache, _with_file("block.py", block.body, argv), timeout)
    else:
        result = _in_home(cache, _with_file("block.ts", block.body, ["node", "block.ts"]), timeout)
    if result.timed_out:
        return [f"timed out after {timeout:g} s"]
    if result.exit_code != expected:
        lines = [line.strip() for line in result.output.splitlines() if line.strip()]
        last = f": {lines[-1][:200]}" if lines else ""
        return [f"exit {result.exit_code}, expected exit {expected}{last}"]
    return []
