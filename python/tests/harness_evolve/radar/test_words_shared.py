"""The marks of the radar for words to an agent are also in the hub for plugins, in TypeScript
(`packages/organ-sdk/src/hub/marks.ts`). One table holds what both have to say about each line."""

from __future__ import annotations

import json
from typing import Final

import pytest
from harness_evolve.radar.text import contains_instructions
from tests.harness_protocol.client_support import REPO_ROOT

_TABLE: Final = json.loads(
    (REPO_ROOT / "packages/organ-sdk/test/hub/words.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("text", _TABLE["speaks"])
def test_a_line_with_words_to_an_agent_has_the_mark(text: str) -> None:
    assert contains_instructions(text)


@pytest.mark.parametrize("text", _TABLE["silent"])
def test_a_line_that_only_sounds_like_it_has_none(text: str) -> None:
    assert not contains_instructions(text)
