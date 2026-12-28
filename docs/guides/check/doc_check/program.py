"""What the program of this tree says about itself."""

from __future__ import annotations

import re
from pathlib import Path

from doc_check.home import execute, new_home, remove_home

ROOT = Path(__file__).resolve().parents[4]
BIN = ROOT / "packages" / "cli" / "src" / "bin.ts"


def program_help() -> str:
    """The help of the program of this tree, in a home of its own."""
    home = new_home(ROOT / ".cache" / "check")
    try:
        result = execute(["node", str(BIN), "--help"], home, 120.0)
    finally:
        remove_home(home)
    assert result.exit_code == 0, result.output
    return result.output


def program_commands(help_text: str) -> list[str]:
    """The names of all commands that the help lists."""
    listing = help_text.split("Exit codes")[0]
    names: list[str] = []
    for line in listing.splitlines():
        found = re.match(r"^  (\S[^\n]*?)\s{2,}\S", line)
        if found and not line.startswith("  --"):
            names.append(found.group(1).strip())
    return names
