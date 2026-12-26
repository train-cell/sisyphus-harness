"""The command table and the exit codes of plan H12 against the real program and the command guide.

Every command that the H12 table names must be a command of the program (a command that is not
there yet would have to be marked later in the guide). Every command of the program must be named
in CLI.md. The exit codes that H12 publishes must be the codes of the program, of its help and of
CLI.md.
"""

from __future__ import annotations

import re
from pathlib import Path

from doc_check.brand import BRAND
from doc_check.home import execute, new_home, remove_home

ROOT = Path(__file__).resolve().parents[4]
PLAN = ROOT / "docs" / "PLAN.md"
CLI_GUIDE = ROOT / "docs" / "guides" / "CLI.md"
EXIT_TS = ROOT / "packages" / "cli" / "src" / "exit.ts"
BIN = ROOT / "packages" / "cli" / "src" / "bin.ts"
PLACEHOLDER = re.compile(r"^[A-Z][A-Z0-9_]*$|^-|^\.$")


def h12_section() -> str:
    text = PLAN.read_text(encoding="utf-8")
    start = text.index("### H12 · Command line")
    return text[start : text.index("### H13", start)]


def h12_commands() -> list[str]:
    """The command words of the table column 'CLI contract', without options and placeholders."""
    found: list[str] = []
    for row in h12_section().splitlines():
        if not row.startswith("|") or "User intent" in row or set(row) <= set("|-: "):
            continue
        cells = row.split("|")
        if len(cells) < 4:
            continue
        for snippet in re.findall(r"`([^`]+)`", cells[2]):
            for syntax in snippet.split(" · "):
                words = syntax.split()
                if words[:1] != [BRAND["command"]]:
                    continue
                command: list[str] = []
                for word in words[1:]:
                    if word.startswith("-") or PLACEHOLDER.match(word):
                        break
                    command.append(word)
                found.append(" ".join(command))
    return found


def h12_exit_codes() -> set[int]:
    paragraph = next(line for line in h12_section().splitlines() if "Publish exit codes" in line)
    return {int(code) for code in re.findall(r"\((\d+)\)", paragraph)}


def program_help() -> str:
    home = new_home(ROOT / ".cache" / "check")
    try:
        result = execute(["node", str(BIN), "--help"], home, 120.0)
    finally:
        remove_home(home)
    assert result.exit_code == 0, result.output
    return result.output


def program_commands(help_text: str) -> list[str]:
    listing = help_text.split("Exit codes")[0]
    names: list[str] = []
    for line in listing.splitlines():
        found = re.match(r"^  (\S[^\n]*?)\s{2,}\S", line)
        if found and not line.startswith("  --"):
            names.append(found.group(1).strip())
    return names


def program_exit_codes(help_text: str) -> set[int]:
    block = help_text.split("Exit codes", 1)[1].split("More about", 1)[0]
    return {int(code) for code in re.findall(r"^\s+(\d+)\s{2}", block, re.MULTILINE)}


def exit_ts_codes() -> set[int]:
    block = (
        EXIT_TS.read_text(encoding="utf-8")
        .split("export const EXIT = {", 1)[1]
        .split("} as const", 1)[0]
    )
    return {int(code) for code in re.findall(r"^\s+\w+: (\d+),", block, re.MULTILINE)}


def cli_guide_codes() -> set[int]:
    found = re.findall(r"^\| (\d+) \|", CLI_GUIDE.read_text(encoding="utf-8"), re.MULTILINE)
    return {int(code) for code in found}


def test_every_command_of_the_h12_table_is_a_command_of_the_program() -> None:
    table = h12_commands()
    assert len(table) == 16, table
    commands = set(program_commands(program_help()))
    missing = [command for command in table if command not in commands]
    assert missing == []


def test_every_command_of_the_program_is_named_in_the_cli_guide() -> None:
    guide = CLI_GUIDE.read_text(encoding="utf-8")
    listed = program_commands(program_help())
    assert len(listed) > 80, listed
    missing = [
        command
        for command in listed
        if f"`{command}" not in guide and f"`{BRAND['command']} {command}" not in guide
    ]
    assert missing == []


def test_the_exit_codes_of_h12_are_the_codes_of_the_program_its_help_and_the_guide() -> None:
    published = h12_exit_codes()
    assert published == {0, 1, 2, 3, 4, 5, 6, 7, 130}
    assert exit_ts_codes() == published
    assert program_exit_codes(program_help()) == published
    assert cli_guide_codes() == published
