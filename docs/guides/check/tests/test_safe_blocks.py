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
# What only the owner does (R25). A guide shows the command, and nothing here ever starts it.
OWNER_ONLY = {
    "scripts/seal_ring0.sh": "the seal is a decision of the owner",
    "scripts/land.sh": "it changes the main branch",
    "git push": "it publishes",
    "git commit": "it writes under the name of the owner",
    "gh ": "it reaches GitHub",
    "codesign": "it signs with the certificate of the owner",
}
COMMAND = re.compile(rf"\b{BRAND['command']} ((?:[a-z]+(?:-[a-z]+)*)(?: [a-z]+(?:-[a-z]+)*)?)")


def reaches(block: Block) -> list[str]:
    """What this block would do to the person who runs the check."""
    if block.kind != "run":
        return []
    said = {*COMMAND.findall(block.body), *(one for one in OWNER_ONLY if one in block.body)}
    return [
        f"{block.path}:{block.line}: {name}: {why}"
        for name, why in {**NEVER_RUN, **OWNER_ONLY}.items()
        if name in said
    ]


def test_no_block_that_runs_reaches_the_keys_the_models_or_the_money_of_a_person() -> None:
    blocks = [
        block
        for path in markdown_files(ROOT)
        for block in find_blocks(path, (ROOT / path).read_text(encoding="utf-8"))[0]
    ]

    assert sum(block.kind == "run" for block in blocks) > 20
    assert [found for block in blocks for found in reaches(block)] == []


@pytest.mark.parametrize("command", NEVER_RUN)
def test_such_a_command_is_seen_wherever_it_stands(command: str) -> None:
    body = f"cd x && printf k | {BRAND['command']} {command} NAME"
    block = Block("docs/a.md", 3, "bash", body, "run")

    assert reaches(block) == [f"docs/a.md:3: {command}: {NEVER_RUN[command]}"]
    assert reaches(Block("docs/a.md", 3, "bash", body, "help", "why")) == []


@pytest.mark.parametrize("command", OWNER_ONLY)
def test_a_step_of_the_owner_is_seen_too(command: str) -> None:
    block = Block("docs/a.md", 3, "bash", f"true && {command} --now", "run")

    assert reaches(block) == [f"docs/a.md:3: {command}: {OWNER_ONLY[command]}"]


def test_the_page_about_the_seal_says_that_its_command_is_for_the_owner() -> None:
    text = (ROOT / "docs/guides/RING0-REVIEW.md").read_text(encoding="utf-8")
    seals = [
        block
        for block in find_blocks("docs/guides/RING0-REVIEW.md", text)[0]
        if "seal_ring0.sh" in block.body
    ]

    assert "For the owner, to read before `scripts/seal_ring0.sh`" in text
    assert seals and {block.kind for block in seals} == {"reason"}
