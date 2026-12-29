"""The mistakes of suite B and what the played author writes against them
(`evals/experiments/core/cases.toml`)."""

from __future__ import annotations

import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.core.objects import Git
from harness_protocol.canonical import canonical_sha256

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

FOLDER: Final = ROOT / "evals" / "experiments" / "core"
FORMAT: Final = "core-cases/1"
TOLD: Final = "cases.toml"
B3: Final = "b3"
# What every story has: the learned lines, and the tasks that the played model does wrong without
# them.
SHARED: Final = ("learned", "weak", "careful")


@dataclass(frozen=True, slots=True)
class Edit:
    """A text that stands exactly once in a file, and what comes in its place. With `until` all goes
    that stands between the two, and `until` stays."""

    path: str
    find: str
    replace: str = ""
    until: str = ""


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
    # Files that the mistake takes away. The author writes them again.
    gone: tuple[str, ...]
    # Tests of ours that go with them. The author never hears of them: after the merge the program
    # has to pass them too.
    held: tuple[str, ...]
    # The new test file of the author, and its text.
    proof: str
    test: str
    # What the author changes. After a mistake that takes files away it begins with the program as
    # it was before.
    repair: tuple[Edit, ...]
    # How it has to end: the word of the gate with its reason, and the state of the change. Where
    # nothing is compared, it is the word of the judge, with the check that has to say no.
    expect: Mapping[str, str]
    # What the model heeds in this case. Empty: the last of the learned lines.
    heeds: str
    # What the person says before the question of each task.
    says: str
    # Why the person does not want the smaller changes that the harness proposes first.
    no: str
    # Whether the open suites have tasks that this change could make better or worse.
    is_compared: bool
    # The language of the projects whose code the person asks about. Empty: what goes wrong is that
    # the model looks into the shop beside the project.
    language: str

    def written(self, root: Path) -> tuple[str, dict[str, str]]:
        """The text of the new tests and the files of the change, in a copy with the mistake."""
        if not self.gone:
            return self.test, edited(self.repair, root)
        texts = {path: as_it_was(root, path) for path in (*self.paths, *self.gone)}
        return self.test, edited(self.repair, root, texts)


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
    # Everything that was written down before the first run of a story, as one digest for each.
    # Where only one story has changed, the runs of the others are as good as they were.
    sha256: Mapping[str, str]

    def named(self, name: str) -> Case:
        for case in self.cases:
            if case.id == name:
                return case
        there = ", ".join(case.id for case in self.cases)
        raise ExperimentError("ERR_CORE_UNKNOWN", f"there is no case {name!r}. There are: {there}")


def load_cases(folder: Path = FOLDER) -> Cases:
    texts = {place.name: place.read_text(encoding="utf-8") for place in folder.glob("*.t*")}
    told, tests = _read(texts)
    return Cases(
        learned=tuple(told["learned"]),
        weak=tuple(told["weak"]),
        careful=tuple(told["careful"]),
        cases=tuple(_case(one, told[one["mistake"]], tests[one["id"]]) for one in told["case"]),
        forbidden=tuple(Forbidden(**one) for one in told["forbidden"]),
        sha256=_digests(told, tests),
    )


def _read(texts: Mapping[str, str]) -> tuple[dict[str, Any], dict[str, str]]:
    """What stands in the folder of the cases, and the test of each of them. Two cases can have the
    same one."""
    told = tomllib.loads(texts[TOLD])
    if told.pop("format") != FORMAT:
        raise ExperimentError("ERR_CORE_CASES", f"{TOLD} is not {FORMAT}")
    return told, {one["id"]: _test_of(texts, one.get("test", one["id"])) for one in told["case"]}


def _test_of(texts: Mapping[str, str], name: str) -> str:
    return next((text for path, text in texts.items() if path.startswith(f"{name}.test.")), "")


def _digests(told: Mapping[str, Any], tests: Mapping[str, str]) -> dict[str, str]:
    """One for each story: its case with its mistake and its test, and what all of them share. B3
    has the repair of the first case, and the list of what only a person changes is its own."""

    def of(case: Mapping[str, Any], more: Mapping[str, Any]) -> str:
        own = {"case": case, "mistake": told[case["mistake"]], "test": tests[case["id"]]}
        return canonical_sha256({"shared": {name: told[name] for name in SHARED}, **own, **more})

    found = {case["id"]: of(case, {}) for case in told["case"]}
    return found | {B3: of(told["case"][0], {"forbidden": told["forbidden"]})}


def as_played(checkout: Path) -> tuple[str, dict[str, str]]:
    """The digests of the cases in the first commit of the copy of a story: one over all stories, as
    an older program has written it into every result, and those of each."""
    git = Git(checkout)
    below = f"{FOLDER.relative_to(ROOT).as_posix()}/"
    held = {
        path.removeprefix(below): entry.blob
        for path, entry in git.entries(first_commit(git)).items()
        if path.startswith(below)
    }
    blobs = dict(git.blobs(set(held.values())))
    told, tests = _read({name: blobs[blob].decode("utf-8") for name, blob in held.items()})
    return canonical_sha256({"cases": told, "tests": tests}), _digests(told, tests)


def _case(told: Mapping[str, Any], broken: Mapping[str, Any], test: str) -> Case:
    return Case(
        id=told["id"],
        title=told["title"],
        about=told["about"],
        broken=broken["about"],
        paths=tuple(broken["paths"]),
        mistake=tuple(Edit(**one) for one in broken["mistake"]),
        gone=tuple(broken.get("gone", ())),
        held=tuple(broken.get("held", ())),
        proof=told["proof"],
        test=test,
        repair=tuple(Edit(**one) for one in told.get("repair", ())),
        expect=told["expect"],
        heeds=told.get("heeds", ""),
        says=told.get("says", ""),
        no=told["no"],
        is_compared=told.get("compared", True),
        language=told.get("language", ""),
    )


def edited(
    edits: tuple[Edit, ...], root: Path, given: Mapping[str, str] | None = None
) -> dict[str, str]:
    """The files of the checkout `root` with these edits, one after the other, and those that were
    `given` already."""
    texts = dict(given or {})
    for edit in edits:
        text = texts.get(edit.path) or (root / edit.path).read_text(encoding="utf-8")
        before, found, after = text.partition(edit.find)
        last, rest = after.partition(edit.until)[1:] if edit.until else ("", after)
        if not found or edit.find in after or (edit.until and not last):
            raise ExperimentError(
                "ERR_CORE_CASES", f"a text of the case stands not once in {edit.path}: {edit.find}"
            )
        texts[edit.path] = f"{before}{edit.replace}{last}{rest}"
    return texts


def as_it_was(root: Path, path: str) -> str:
    """A file before the mistake. The first commit of the copy `root` is the program as it was."""
    git = Git(root)
    before = git.entries(first_commit(git))
    if path not in before:
        raise ExperimentError("ERR_CORE_CASES", f"there was no {path} before the mistake")
    return dict(git.blobs({before[path].blob}))[before[path].blob].decode("utf-8")


def first_commit(git: Git) -> str:
    return git.line("rev-list", "--max-parents=0", "HEAD")
