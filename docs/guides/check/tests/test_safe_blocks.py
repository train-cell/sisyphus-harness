"""No block that the runner really starts can reach a person: their keychain, model or money.

Whoever has followed the guide has a kernel that keeps keys in the keychain of the system. The
temporary home of a block does not change that, so a command that stores or deletes a key may only
be compared with its help. The same goes for a command that asks a model or a program of others.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from doc_check.blocks import find_blocks
from doc_check.brand import BRAND
from doc_check.check import markdown_files
from doc_check.model import Block

ROOT = Path(__file__).resolve().parents[4]
NEVER_RUN = {
    "key set": "it writes into the keychain",
    "key delete": "it deletes from the keychain",
    "gateway hook": "it writes a secret into the keychain",
    "gateway unhook": "it deletes a secret from the keychain",
    "models find": "it asks the model servers of the owner",
    "models check": "it asks a model of the owner",
    "bench model": "it asks a model, which can cost money",
    "external on": "it lets a program of others work",
}
COMMAND = re.compile(rf"\b{BRAND['command']} ((?:[a-z]+(?:-[a-z]+)*)(?: [a-z]+(?:-[a-z]+)*)?)")


def reaches(block: Block) -> list[str]:
    """What this block would do to the person who runs the check."""
    if block.kind != "run":
        return []
    return [
        f"{block.path}:{block.line}: {name}: {why}"
        for found in COMMAND.findall(block.body)
        for name, why in NEVER_RUN.items()
        if found == name
    ]


def test_no_block_that_runs_reaches_the_keys_the_models_or_the_money_of_a_person():
    blocks = [
        block
        for path in markdown_files(ROOT)
        for block in find_blocks(path, (ROOT / path).read_text(encoding="utf-8"))[0]
    ]

    assert sum(block.kind == "run" for block in blocks) > 20
    assert [found for block in blocks for found in reaches(block)] == []


@pytest.mark.parametrize("command", NEVER_RUN)
def test_such_a_command_is_seen_wherever_it_stands(command: str):
    body = f"cd x && printf k | {BRAND['command']} {command} NAME"
    block = Block("docs/a.md", 3, "bash", body, "run")

    assert reaches(block) == [f"docs/a.md:3: {command}: {NEVER_RUN[command]}"]
    assert reaches(Block("docs/a.md", 3, "bash", body, "help", "why")) == []
