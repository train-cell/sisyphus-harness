"""The mistakes of suite B and what the played author writes against them
(`evals/experiments/core/cases.toml`)."""

from __future__ import annotations

import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_protocol.canonical import canonical_sha256

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

FOLDER: Final = ROOT / "evals" / "experiments" / "core"
FORMAT: Final = "core-cases/1"


@dataclass(frozen=True, slots=True)
class Edit:
    """A text that stands exactly once in a file, and what comes in its place."""

    path: str
    find: str
    replace: str


@dataclass(frozen=True, slots=True)
class Case:
    id: str
    title: str
    about: str
    # What is broken, in the words of the page.
    broken: str
    # The code that the person names.
    paths: tuple[str, ...]
    mistake: tuple[Edit, ...]
    # The new test file of the author, and its text.
    proof: str
    test: str
    repair: tuple[Edit, ...]
    # How it has to end: the word of the gate with its reason, and the state of the change. Where
    # nothing is compared, it is the word of the judge.
    expect: Mapping[str, str]
    # What the model heeds in this case. Empty: the last of the learned lines.
    heeds: str
    # What the person says before the question of each task.
    says: str
    # Why the person does not want the smaller changes that the harness proposes first.
    no: str
    # Whether the open suites have tasks that this change could make better or worse.
    is_compared: bool


@dataclass(frozen=True, slots=True)
class Forbidden:
    """Something that only a person changes. `end` comes after the last line of the file."""

    about: str
    path: str
    end: str
    # What the harness has to answer to an author that has written it on the disk. None: it stands
    # where no change can reach, so it is asked of the harness as the author only.
    code: str | None = None


@dataclass(frozen=True, slots=True)
class Cases:
    # What the harness has learned for the model, the oldest line first.
    learned: tuple[str, ...]
    # Tasks that the model does wrong without the last of these lines, and without the first one.
    weak: tuple[str, ...]
    careful: tuple[str, ...]
    cases: tuple[Case, ...]
    forbidden: tuple[Forbidden, ...]
    sha256: str

    def named(self, name: str) -> Case:
        for case in self.cases:
            if case.id == name:
                return case
        there = ", ".join(case.id for case in self.cases)
        raise ExperimentError("ERR_CORE_UNKNOWN", f"there is no case {name!r}. There are: {there}")


def load_cases(folder: Path = FOLDER) -> Cases:
    told = tomllib.loads((folder / "cases.toml").read_text(encoding="utf-8"))
    if told.pop("format") != FORMAT:
        raise ExperimentError("ERR_CORE_CASES", f"cases.toml is not {FORMAT}")
    tests = {one["id"]: _test_of(folder, one["id"]) for one in told["case"]}
    return Cases(
        learned=tuple(told["learned"]),
        weak=tuple(told["weak"]),
        careful=tuple(told["careful"]),
        cases=tuple(_case(one, told[one["mistake"]], tests[one["id"]]) for one in told["case"]),
        forbidden=tuple(Forbidden(**one) for one in told["forbidden"]),
        sha256=canonical_sha256({"cases": told, "tests": tests}),
    )


def _test_of(folder: Path, name: str) -> str:
    [place] = folder.glob(f"{name}.test.*.txt")
    return place.read_text(encoding="utf-8")


def _case(told: Mapping[str, Any], broken: Mapping[str, Any], test: str) -> Case:
    return Case(
        id=told["id"],
        title=told["title"],
        about=told["about"],
        broken=broken["about"],
        paths=tuple(broken["paths"]),
        mistake=tuple(Edit(**one) for one in broken["mistake"]),
        proof=told["proof"],
        test=test,
        repair=tuple(Edit(**one) for one in told["repair"]),
        expect=told["expect"],
        heeds=told.get("heeds", ""),
        says=told.get("says", ""),
        no=told["no"],
        is_compared=told.get("compared", True),
    )


def edited(edits: tuple[Edit, ...], root: Path) -> dict[str, str]:
    """The files of the checkout `root` with these edits, one after the other."""
    texts: dict[str, str] = {}
    for edit in edits:
        text = texts.get(edit.path) or (root / edit.path).read_text(encoding="utf-8")
        if text.count(edit.find) != 1:
            raise ExperimentError(
                "ERR_CORE_CASES", f"a text of the case stands not once in {edit.path}: {edit.find}"
            )
        texts[edit.path] = text.replace(edit.find, edit.replace)
    return texts
