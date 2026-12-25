"""A1 (plan §11.5): a skill that is missed for requests in other words. Every ready change that the
engine has for it is measured on requests that nobody looked at, in Greek and in English.

The chooser, the words behind the kernel and the changes are the ones of the program. No model is
asked: a skill is chosen by phrases. The requests were written before the first measurement.
"""

from __future__ import annotations

import difflib
import hashlib
import re
import shutil
import tomllib
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final

from harness_evolve.observe.cases import CHANGE, FAILURE, Case
from harness_evolve.observe.diagnose import FAILED_VERIFICATION
from harness_evolve.propose.operators import Draft, Phrases, drafts_for, with_phrases
from harness_evolve.propose.part import FILE_OF, SKILL, Part
from harness_memory.curator import Catalog, Chooser, Sources, Words
from harness_protocol.client.client import KernelClient

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, kernel_binary, serving
from harness_experiments.pilot.learning import Bench
from harness_experiments.pilot.person import Json

FILE: Final = ROOT / "evals" / "contracts" / "suite_a" / "skills.toml"
DEFAULTS: Final = ROOT / "defaults" / "skills"
MISSED: Final = "fix-failing-test"
LANGUAGES: Final = ("el", "en")
UNSEEN, PROTECTED = "unseen", "protected"
PARTS: Final = frozenset({"seen", UNSEEN, PROTECTED})
OF_A_REQUEST: Final = frozenset({"part", "family", "language", "text", "skill"})
# A change that has to be refused: it is better on the unseen requests, and it takes others that
# were right before. If nothing could be refused here, the rule would say nothing.
TOO_WIDE: Final = Phrases(
    ("every check that fails", "κάθε έλεγχο που αποτυγχάνει"),
    ("a check fails",),
    ("ένας έλεγχος αποτυγχάνει",),
)
# Only the lines that say when the skill fits may change.
_FITS: Final = re.compile(r"^  (?:triggers-(?:en|el)|not-for): ")


@dataclass(frozen=True, slots=True)
class Request:
    part: str
    family: str
    language: str
    text: str
    # The right one, or "" when none is.
    skill: str


@dataclass(frozen=True, slots=True)
class Fit:
    """How well the choices of one language are. Requests without a right skill count as well: a
    skill that is chosen for them is a wrong choice."""

    requests: int
    chosen: int
    wanted: int
    right: int

    @property
    def f1(self) -> float:
        """2PR / (P + R) without the detour, so that nothing is divided by zero."""
        both = self.chosen + self.wanted
        return 2 * self.right / both if both else 1.0

    @property
    def shown(self) -> Json:
        precision = self.right / self.chosen if self.chosen else None
        recall = self.right / self.wanted if self.wanted else None
        return {**asdict(self), "precision": precision, "recall": recall, "f1": self.f1}


def load_requests(file: Path = FILE) -> tuple[Request, ...]:
    try:
        rows: Any = tomllib.loads(file.read_text(encoding="utf-8")).get("request")
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as problem:
        raise _wrong(f"cannot be read: {problem}") from problem
    if not isinstance(rows, list) or not rows:
        raise _wrong("has no requests")
    for row in rows:
        if set(row) != OF_A_REQUEST or row["part"] not in PARTS or row["language"] not in LANGUAGES:
            raise _wrong(f"a request is not complete: {row}")
    requests = tuple(Request(**row) for row in rows)
    parts_of: dict[str, set[str]] = {}
    for one in requests:
        parts_of.setdefault(one.family, set()).add(one.part)
    if any(len(parts) > 1 for parts in parts_of.values()):
        raise _wrong("has a family in two parts, so what is unseen would be known")
    return requests


def fit_of(requests: Sequence[Request], chosen: Sequence[str]) -> Fit:
    pairs = [(one.skill, name) for one, name in zip(requests, chosen, strict=True)]
    return Fit(
        requests=len(pairs),
        chosen=sum(name != "" for _, name in pairs),
        wanted=sum(wanted != "" for wanted, _ in pairs),
        right=sum(wanted == name != "" for wanted, name in pairs),
    )


class Skills:
    def __init__(self, bench: Bench) -> None:
        self._bench = bench

    def tell(self, requests: Sequence[Request]) -> Json:
        folder = self._bench.out / "skills"
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(parents=True, mode=0o700)
        files = {one.name: one.read_bytes() for one in (DEFAULTS / MISSED).iterdir()}
        part = Part(f"skill.{MISSED}", SKILL, "1.0.0", None, files, is_built_in=True)
        with serving(folder / "home", self._bench.base, kernel_binary()) as (home, system):
            before = _choices(home, DEFAULTS, system, requests)
            ready = [(draft, False) for draft in drafts_for(_missed(), part)]
            tried = [*ready, (with_phrases(part, TOO_WIDE, "en"), True)]
            changes = []
            for number, (draft, has_to_fail) in enumerate(tried, 1):
                skills = folder / f"change-{number}"
                shutil.copytree(DEFAULTS, skills)
                for name, content in draft.files.items():
                    (skills / MISSED / name).write_bytes(content)
                after = _choices(home, skills, system, requests)
                found = judged(requests, before, after, part, draft)
                changes.append({**found, "has_to_fail": has_to_fail})
                word = "passes" if found["passes"] else "is refused"
                self._bench.tell(f"skills: change {number} {word}")
        return {
            "requests_sha256": hashlib.sha256(FILE.read_bytes()).hexdigest(),
            "skill": MISSED,
            "requests": {part: sum(one.part == part for one in requests) for part in sorted(PARTS)},
            "before": _fits(requests, before),
            "changes": changes,
        }


def judged(
    requests: Sequence[Request],
    before: Sequence[str],
    after: Sequence[str],
    part: Part,
    draft: Draft,
) -> Json:
    """The rule of the plan: better in both languages, nothing newly wrong, the rest of the header
    as it was."""
    old, new = _fits(requests, before), _fits(requests, after)
    worse = [
        {"text": one.text, "wants": one.skill, "before": was, "after": now}
        for one, was, now in zip(requests, before, after, strict=True)
        if one.part == PROTECTED and now != was and now != one.skill
    ]
    lines = _changed_lines(part.text, draft.files[FILE_OF[SKILL]].decode())
    why = [f"no better in {name}" for name in LANGUAGES if new[name]["f1"] <= old[name]["f1"]]
    if worse:
        why.append(f"{len(worse)} of the protected requests get worse")
    if any(_FITS.match(line) is None for line in lines):
        why.append("more than the phrases has changed")
    return {
        "change": draft.what,
        "after": new,
        "worse": worse,
        "changed_lines": lines,
        "passes": not why,
        "why": why,
    }


def _choices(
    home: Path, skills: Path, system: KernelClient, requests: Sequence[Request]
) -> list[str]:
    chooser = Chooser(Catalog(Sources(home, skills, system).read(), {}), Words(system))
    return [chooser.choose(one.text).skill.removeprefix("skill.") for one in requests]


def _fits(requests: Sequence[Request], chosen: Sequence[str]) -> Mapping[str, Json]:
    pairs = list(zip(requests, chosen, strict=True))
    found = {}
    for language in LANGUAGES:
        mine = [
            (one, name) for one, name in pairs if (one.part, one.language) == (UNSEEN, language)
        ]
        found[language] = fit_of([one for one, _ in mine], [name for _, name in mine]).shown
    return found


def _changed_lines(before: str, after: str) -> list[str]:
    """Lines that are new or gone, as they stand there. Line ends and spaces count as well."""
    found = difflib.ndiff(before.splitlines(keepends=True), after.splitlines(keepends=True))
    return [line[2:].rstrip("\n") for line in found if line.startswith(("+ ", "- "))]


def _missed() -> Case:
    """The case of the two requests in the part `seen`: the check of the project stayed red, and the
    skill for it was not chosen. The engine looks at its cause and at its language."""
    return Case(
        case_id="case-a1",
        kind=FAILURE,
        cause=FAILED_VERIFICATION,
        at=None,
        model_id=None,
        project_type=None,
        language="en",
        next_step=CHANGE,
        occasions=(),
        independent=2,
        of_tasks=2,
        slowed=0,
    )


def _wrong(why: str) -> ExperimentError:
    return ExperimentError("ERR_PILOT_SETTINGS", f"{FILE.name} {why}")
