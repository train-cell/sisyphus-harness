"""The head of a skill is read twice: here for whoever uses the skill, and in the kernel for the
question whether a change of it asks for more (`crates/harness-store/src/artifacts/head.rs`)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from harness_memory.curator import skill
from harness_memory.errors import MemoryFailure

DATA = Path(__file__).parents[3] / "crates" / "harness-store" / "tests" / "data" / "heads.json"
CASES: list[dict[str, Any]] = json.loads(DATA.read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_what_the_kernel_reads_in_a_head_is_what_we_read(
    case: dict[str, Any], tmp_path: Path
) -> None:
    folder = tmp_path / "s"
    folder.mkdir()
    (folder / "SKILL.md").write_bytes(case["text"].encode())
    if case["tools"] is None:
        # Nobody uses a skill that we do not read.
        assert case["members"] is None
        with pytest.raises(MemoryFailure):
            skill.read(tmp_path, "s", skill_id="skill.s", source="built-in")
        return
    found = skill.read(tmp_path, "s", skill_id="skill.s", source="built-in")
    assert list(found.asks_for) == case["tools"]
    if (members := case["members"]) is not None:
        assert (found.name, found.description) == (members["name"], members["description"])
        assert set(found.unknown) == set(members) - {
            "name",
            "description",
            "metadata",
            "allowed-tools",
        }
        assert found.triggers == tuple(
            phrase.strip()
            for name in ("triggers-en", "triggers-el")
            for phrase in members.get("metadata", {}).get(name, "").split(";")
            if phrase.strip()
        )
