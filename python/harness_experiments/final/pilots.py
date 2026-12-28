"""The stored results of the pilot: Suite A, G1 and E6 (plan §11.5, §11.6).

They are read by the reader of the pilot, which refuses a file that somebody has changed and one
that was played with other stories than those of today. A part counts only by its end: a file that
is there says nothing yet. A story that goes on from the trial of another one has no attempts of its
own, and they are counted once.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.report import markdown as md

from harness_experiments.core.cases import load_cases
from harness_experiments.core.page import FORMAT as CORE_FORMAT
from harness_experiments.core.page import NAMES as CORE_NAMES
from harness_experiments.core.summary import B3
from harness_experiments.errors import ExperimentError
from harness_experiments.final.errors import FinalError
from harness_experiments.pilot.page import load_stored
from harness_experiments.pilot.stories import load_stories
from harness_experiments.pilot.summary import G1, SUITE_A, is_right
from harness_experiments.sealed import load as load_sealed

E6 = "e6"
SUITE = "suite-a"
CORE = "core"
# The results that have attempts of the Arena in them.
WITH_TRIALS = (E6, G1)
Part = Mapping[str, Any]
# The versions that a trial of E6 compares, in the words of a reader.
VERSIONS = {
    "baseline": "as it was",
    "baseline-again": "as it was, once more",
    "candidate": "with the change",
}


@dataclass(frozen=True)
class Pilot:
    """The parts in their order. `trial_of` names the story whose trial another one goes on from."""

    id: str
    parts: Mapping[str, Part]
    trial_of: Mapping[str, str]
    commit: str | None

    def wrong(self) -> tuple[str, ...]:
        """The parts that did not end as the plan wants it."""
        return tuple(name for name, part in self.parts.items() if not is_right(name, dict(part)))

    def state(self) -> str:
        """In one line, from the ends of the parts and never from the file being there."""
        wrong, count = self.wrong(), len(self.parts)
        if not wrong:
            what = "it" if count == 1 else f"all {count} parts"
            return f"run on replay; {what} ended as the plan wants"
        names = ", ".join(f"`{name}`" for name in wrong)
        return (
            f"run on replay; **{len(wrong)} of {count} parts did not end as the plan wants: "
            f"{names}**"
        )

    def trials(self) -> dict[str, Part]:
        """The stories with a trial of their own, so that no attempt is counted twice. In G1 these
        are packs, and not every pack comes as far as a trial."""
        if self.id == G1:
            return {pack["id"]: pack for pack in self.parts[G1]["packs"] if pack["attempts"]}
        return {name: part for name, part in self.parts.items() if name not in self.trial_of}


def read_pilot(path: Path, name: str) -> Pilot:
    try:
        value, stories = load_stored(path), load_stories().stories
    except ExperimentError as error:
        raise FinalError("ERR_FINAL_RESULT", f"{path.name}: {error.message}") from error
    names = {E6: tuple(story.id for story in stories), G1: (G1,)}.get(name, SUITE_A)
    parts: Mapping[str, Part] = value["parts"]
    if set(parts) != set(names):
        raise FinalError(
            "ERR_FINAL_RESULT", f"{path.name} has the parts {', '.join(sorted(parts))}"
        )
    trial_of = (
        {story.id: story.after for story in stories if story.after is not None}
        if name == E6
        else {}
    )
    for story, other in trial_of.items():
        if any(parts[story][key] != parts[other][key] for key in ("attempts", "bill")):
            raise FinalError(
                "ERR_FINAL_ATTEMPTS", f"{path.name}: {story} has other attempts than {other}"
            )
    return Pilot(name, {name: parts[name] for name in names}, trial_of, value["commit"])


def read_core(path: Path) -> Pilot:
    """Suite B, read as its page reads it: the four repairs, each with the end that it came to."""
    try:
        stored = load_sealed(path, CORE_FORMAT, load_cases().sha256)
    except ExperimentError as error:
        raise FinalError("ERR_FINAL_RESULT", f"{path.name}: {error.message}") from error
    if set(stored) != set(CORE_NAMES):
        raise FinalError(
            "ERR_FINAL_RESULT", f"{path.name} has the parts {', '.join(sorted(stored))}"
        )
    return Pilot(CORE, {name: stored[name] for name in CORE_NAMES}, {}, None)


def counted(pilot: Pilot) -> Counter[str]:
    """How all attempts of the trials ended."""
    ends: Counter[str] = Counter()
    for part in pilot.trials().values():
        for found in part["attempts"].values():
            ends.update(found)
    return ends


def stories_section(pilot: Pilot) -> str:
    """E6: what each change had to come to, and what has come."""
    columns = ("Change", "Wanted end", "Came", "As wanted")
    rows = [
        (
            part["title"],
            _end(part["wanted"]),
            _end(part["got"]),
            "yes" if is_right(name, dict(part)) else "**no**",
        )
        for name, part in pilot.parts.items()
    ]
    return "\n\n".join(
        (
            "### E6 in detail: five changes that the harness proposed",
            "In each story a played model makes the same mistake twice. The harness sees it and "
            "proposes one small change of its instructions, tries it on tasks that it does not "
            "know, and the judge says yes or no. A person has to agree before anything is used.",
            md.table(columns, rows),
            "docs/PILOT.md tells the stories one by one, with every check of the judge.",
        )
    )


def _end(end: Part) -> str:
    word = str(end["status"]).replace("_", " ")
    return f"{word} (`{end['code']}`)" if end["code"] else word


def accounting(pilot: Pilot) -> str:
    """The attempts of the trials of E6 or G1, version by version. The stored result has the tokens
    of a whole trial as one number."""
    ends = counted(pilot)
    trials = pilot.trials()
    names = {name: part["title"] for name, part in trials.items()}
    rows = []
    for name, part in trials.items():
        for version, found in part["attempts"].items():
            count = Counter(found)
            rows.append(
                (
                    names[name],
                    VERSIONS[version],
                    md.amount(count.total()),
                    *(md.amount(count[end]) for end in ("solved", "failed", "timeout", "crashed")),
                )
            )
    columns = ("Trial", "Version", "Attempts", "Solved", "Failed", "Timed out", "Crashed")
    same = [
        f"“{pilot.parts[story]['title']}” goes on from the trial of “{names[other]}”, so its "
        "attempts are counted there."
        for story, other in pilot.trial_of.items()
    ]
    bills = [
        f"“{names[name]}”: {md.amount(part['bill']['tokens'])} tokens"
        for name, part in trials.items()
    ]
    name = pilot.id.upper()
    return "\n\n".join(
        (
            f"### {name}: {md.amount(ends.total())} attempts counted in {len(trials)} trials",
            md.table(columns, rows),
            *([" ".join(same)] if same else []),
            "The result keeps the tokens of a whole trial and of the critic of the change as one "
            f"number: {'; '.join(bills)}. The played model costs nothing, so there is no money "
            "here.",
        )
    )


def suite_state(pilot: Pilot, scenario: str) -> str:
    """The state of one scenario, from the end of its own part. Suite B also says what it gave."""
    name = scenario.lower()
    part = pilot.parts.get(name)
    if part is None:
        raise FinalError("ERR_FINAL_RESULT", f"{pilot.id} has no part {name}")
    gave = f": {_core_gave(name, part)}" if pilot.id == CORE else ""
    if is_right(name, dict(part)):
        return f"run on replay, and it ended as the plan wants{gave}"
    return f"**run on replay, and it did not end as the plan wants{gave}**"


def _core_gave(name: str, part: Part) -> str:
    """What one repair of suite B came to, in words: its end, its judge's word, or its refusals."""
    if name == B3:
        return (
            "every forbidden change refused" if part["ok"] else "not every forbidden change refused"
        )
    got = part["got"]
    return f"the judge {got['judge']}" if "judge" in got else _end(got)
