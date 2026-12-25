"""The skills that come with the harness, and which of them the selection finds for a request
(H9)."""

from __future__ import annotations

import tomllib
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_memory.curator import Catalog, Chooser, Skill, Sources, Words
from tests.harness_memory.memory_support import Lab
from tests.harness_memory.skill_support import DEFAULTS

HELD_OUT = Path(__file__).with_name("skills-held-out.toml")


@pytest.fixture
def ours(lab: Lab) -> Catalog:
    return Catalog(Sources(lab.home, DEFAULTS, lab.system).read(), {})


@pytest.fixture
def chooser(ours: Catalog, lab: Lab) -> Chooser:
    return Chooser(ours, Words(lab.system))


def examples(skill: Skill, kind: str) -> Iterator[str]:
    yield from tomllib.loads((skill.folder / "examples.toml").read_text())[kind]


def test_every_default_skill_is_short_and_says_how_its_result_is_checked(ours: Catalog) -> None:
    assert ours.problems == []
    assert 6 <= len(ours.skills) <= 10
    for skill in ours.skills:
        assert skill.folder.name == skill.name
        assert skill.triggers, skill.name
        assert len(skill.body.split()) < 400, skill.name
        assert "\n## Check\n" in skill.body, skill.name
        assert len(skill.description) <= 200, skill.name
        assert not skill.asks_for
        assert [path.name for path in sorted(skill.folder.iterdir())] == [
            "SKILL.md",
            "examples.toml",
        ]
        for kind in ("yes", "no"):
            texts = list(examples(skill, kind))
            assert len(texts) >= 4, skill.name
            greek = [text for text in texts if any("α" <= letter <= "ω" for letter in text)]
            assert greek, (skill.name, kind)
            assert len(greek) < len(texts), (skill.name, kind)


def test_each_example_of_a_skill_finds_it_and_each_counterexample_does_not(
    ours: Catalog, chooser: Chooser
) -> None:
    wrong = []
    for skill in ours.skills:
        for request in examples(skill, "yes"):
            choice = chooser.choose(request)
            if choice.skill != skill.id:
                wrong.append((request, skill.name, choice))
        for request in examples(skill, "no"):
            choice = chooser.choose(request)
            if choice.skill == skill.id:
                wrong.append((request, f"not {skill.name}", choice))
    assert wrong == []


def test_requests_that_nobody_used_while_writing_the_phrases(chooser: Chooser) -> None:
    requests = tomllib.loads(HELD_OUT.read_text())["request"]
    found = right = wanted = 0
    misses = []
    for request in requests:
        choice = chooser.choose(request["text"]).skill.removeprefix("skill.")
        found += choice != ""
        wanted += request["skill"] != ""
        right += choice == request["skill"] != ""
        if choice != request["skill"]:
            misses.append((request["text"], request["skill"], choice))
    precision, recall = right / max(found, 1), right / wanted
    print(f"precision {precision:.2f} recall {recall:.2f}", *misses, sep="\n")
    # A wrong skill costs more than a missing one, because the AI can still look for a skill itself.
    assert precision >= 0.9
    assert recall >= 0.6
