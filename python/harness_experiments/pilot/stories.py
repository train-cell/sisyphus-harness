"""The stories of E6 (`evals/experiments/e6/stories.json`): which played model lives in a home, how
it does the work of the person there, and how the story has to end."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.task import load_suite
from harness_eval.gate.tasks import OPEN_SUITES
from harness_evolve.observe.examples import FAMILIES
from harness_protocol.canonical import canonical_sha256
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

E6: Final = ROOT / "evals" / "experiments" / "e6"
FILE: Final = "stories.json"
FORMAT: Final = "pilot-stories/1"
OF_A_STORY: Final = frozenset(
    {"id", "title", "about", "model", "work_when_told", "after", "expect"}
)
OF_A_MODEL: Final = frozenset({"id", "weak", "is_cured", "spoiled", "is_brief"})
OF_AN_END: Final = frozenset({"decision", "code", "status"})


@dataclass(frozen=True, slots=True)
class Story:
    id: str
    title: str
    about: str
    # What the arm of an attempt is told about the model (`evals/experiments/e6/arm.ts`).
    model: Mapping[str, Any]
    # Whether the model does the usual work of the person right when it is told.
    work_when_told: str
    # It goes on from the word of the gate in this other story.
    after: str | None
    decision: str
    # The reason that has to stand in the word of the gate, or the one of the way back.
    code: str | None
    status: str


@dataclass(frozen=True, slots=True)
class Stories:
    # Any one of these words tells the model something.
    heeds: tuple[str, ...]
    stories: tuple[Story, ...]
    sha256: str

    def named(self, name: str) -> Story:
        for story in self.stories:
            if story.id == name:
                return story
        there = ", ".join(story.id for story in self.stories)
        raise ExperimentError(
            "ERR_PILOT_UNKNOWN", f"there is no story {name!r}. There are: {there}"
        )


def load_stories(folder: Path = E6) -> Stories:
    try:
        values: Any = parse_strict((folder / FILE).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ContractError) as problem:
        raise _wrong(f"cannot be read: {problem}") from problem
    if not isinstance(values, dict) or set(values) != {"format", "heeds", "stories"}:
        raise _wrong("needs format, heeds and stories, and nothing else")
    if values["format"] != FORMAT:
        raise _wrong(f"has the format {values['format']!r}")
    heeds = values["heeds"]
    if not _are_words(heeds) or not heeds:
        raise _wrong("names no words that a model heeds")
    if not isinstance(values["stories"], list):
        raise _wrong("has no list of stories")
    stories = tuple(_story(one) for one in values["stories"])
    names = [story.id for story in stories]
    if len(set(names)) != len(names):
        raise _wrong("has two stories with one name")
    for story in stories:
        if story.after is not None and story.after not in names[: names.index(story.id)]:
            raise _wrong(f"{story.id} goes on from {story.after!r}, which does not come before it")
    return Stories(tuple(heeds), stories, canonical_sha256(values))


def _story(value: Any) -> Story:
    if not isinstance(value, dict) or set(value) != OF_A_STORY:
        raise _wrong(f"a story has these fields: {', '.join(sorted(OF_A_STORY))}")
    name, model, expect = value["id"], value["model"], value["expect"]
    if not isinstance(model, dict) or set(model) != OF_A_MODEL:
        raise _wrong(f"{name}: a model has these fields: {', '.join(sorted(OF_A_MODEL))}")
    if not isinstance(expect, dict) or set(expect) != OF_AN_END:
        raise _wrong(f"{name}: an end has these fields: {', '.join(sorted(OF_AN_END))}")
    if value["work_when_told"] not in ("right", "wrong"):
        raise _wrong(f"{name}: the work is done right or wrong")
    if not (_are_words(model["weak"]) and _are_words(model["spoiled"])):
        raise _wrong(f"{name}: families are a list of names")
    there = _families()
    unknown = [one for one in (*model["weak"], *model["spoiled"]) if one not in there]
    if unknown:
        raise _wrong(f"{name}: no task has the family {unknown[0]!r}")
    texts = {field: value[field] for field in ("id", "title", "about", "work_when_told", "after")}
    return Story(**texts, model=model, **expect)


@cache
def _families() -> frozenset[str]:
    open_ones = {task.spec.family for root in OPEN_SUITES for task in load_suite(root).tasks}
    return frozenset(open_ones | {f"case-{cause.replace('_', '-')}" for cause in FAMILIES})


def _are_words(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(one, str) and one for one in value)


def _wrong(why: str) -> ExperimentError:
    return ExperimentError("ERR_PILOT_SETTINGS", f"{FILE} {why}")
