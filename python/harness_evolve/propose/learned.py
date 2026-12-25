"""What a person has taught becomes a proposal (plan §9.2, §10.1, H14 P3).

The learning (`packages/runtime/src/learning`) writes a rule or a skill after a correction or a hard
task, tries it twice, and leaves it in the store as a version that waits. `lessons.json` beside the
text has each lesson with its test. Here a version that waits gets its contract, its trial and its
place among the candidates. One lesson is one change.

The lines of a lesson are written by our own code. The steps of a skill from a hard task are
commands that a model chose, so that exact model stands in the proposal and needs its level (J3).

A rule waits only for the yes of its person. A skill is more than lines that a person can judge, so
it goes through the gate (`runs.is_taught`).
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_protocol.canonical import canonical_json
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import CHANGE, FAILURE, Case, Occasion
from harness_evolve.observe.record import Json
from harness_evolve.observe.reproduce import Reproduction, Tries
from harness_evolve.propose.one import TWO_CHANGES
from harness_evolve.propose.operators import Draft, say
from harness_evolve.propose.part import (
    EDITED,
    FILE_OF,
    RULE,
    Part,
    listed,
    part_of,
    version_files,
)
from harness_evolve.propose.proposal import LESSON, NoProposal, Proposal, Proposer, none_for
from harness_evolve.propose.runs import GONE, REPLACED, is_taught, make_room
from harness_evolve.propose.writer import SECTIONS, Model
from harness_evolve.switches import CORRECTIONS, PROPOSE, is_on

LESSONS: Final = "lessons.json"
FORMAT: Final = 1
PREFIXES: Final = ("rule.learned-", "skill.")
# What a skill says above its lessons (`packages/runtime/src/learning/draft.ts`).
HEADINGS: Final = frozenset(
    {
        *SECTIONS,
        "What is said here goes before everything above.",
        "Ό,τι λέει εδώ προηγείται από όλα τα παραπάνω.",
    }
)
# Why the learning has changed a text, when that can mean that an old line went for the new one.
REPLACES: Final = frozenset({"says_the_opposite", "same_subject"})
_NAME: Final = re.compile(r"([0-9a-f]{64})\.json")
_SOURCE: Final = re.compile(r"session://([^/]+)/(\d+)/([^/]+)")
_GREEK: Final = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]")
SWITCHED_OFF: Final = (
    "{switch} is off, so nothing is proposed",
    "το {switch} είναι κλειστό, οπότε δεν προτείνεται τίποτα",
)
_NOBODY: Final = (
    "nobody knows exactly which model wrote its steps",
    "δεν είναι γνωστό ποιο ακριβώς μοντέλο έγραψε τα βήματα",
)
_COUNTS: Final = ("input_uncached_tokens", "input_cached_tokens", "output_tokens")
EVENTS: Final = 500


@dataclass(frozen=True, slots=True)
class Lesson:
    # As it stands in the file.
    kept: Json

    @property
    def test_id(self) -> str:
        return str(self.kept["test"]["test_id"])

    @property
    def line(self) -> str:
        return str(self.kept["line"])

    @property
    def source(self) -> str:
        return str(self.kept["source"])

    @property
    def is_from_work(self) -> bool:
        """It came out of a hard task, and no person has said it."""
        return any(one["kind"] == "works_at_once" for one in self.kept["test"]["expects"])

    @property
    def language(self) -> str:
        return "el" if _GREEK.search(self.line) else "en"

    @property
    def key(self) -> str:
        return canonical_json(self.kept)


@dataclass(frozen=True, slots=True)
class Waiting:
    """One lesson that waits, as a change of one part."""

    lesson: Lesson
    draft: Draft
    # The store has this very version already.
    is_staged: bool


def propose_learned(
    proposer: Proposer, system: KernelClient, app_home: Path
) -> list[tuple[str, Proposal | NoProposal]]:
    """Every lesson that waits and that nobody has decided about, by the ID of its part."""
    found: list[tuple[str, Proposal | NoProposal]] = []
    for artifact_id, current in listed(system):
        if not artifact_id.startswith(PREFIXES):
            continue
        try:
            waiting = _next(system, app_home, proposer, artifact_id, current)
        except EvolveFailure as problem:
            if problem.code not in (EDITED, TWO_CHANGES):
                raise
            code = "held" if problem.code == EDITED else "unfit"
            found.append((artifact_id, NoProposal(code, problem.message)))
            continue
        if waiting is not None:
            found.append((artifact_id, _propose(proposer, system, waiting)))
    return found


def case_of(artifact_id: str, lesson: Lesson) -> str:
    """Two projects can teach the same thing, also in one skill. Each lesson has its own trials."""
    place = "\n".join((artifact_id, str(lesson.kept["project_id"])))
    return f"{lesson.test_id}-{hashlib.sha256(place.encode()).hexdigest()[:12]}"


def _propose(proposer: Proposer, system: KernelClient, waiting: Waiting) -> Proposal | NoProposal:
    lesson = waiting.lesson
    # What the person said needs `learn on`; a lesson from a hard task needs the proposals. One
    # whose switch is off keeps none of the others back.
    switch = PROPOSE if lesson.is_from_work else CORRECTIONS
    if not is_on(system, switch):
        code = "proposals_off" if lesson.is_from_work else "learning_off"
        return NoProposal(code, say(SWITCHED_OFF, lesson.language).format(switch=switch))
    task = task_of(system, lesson)
    case = _case(system, case_of(waiting.draft.part.artifact_id, lesson), lesson, task)
    authors: list[Json] = []
    if lesson.is_from_work:
        models = authors_in(task)
        if not models:
            return none_for(case, "level", say(_NOBODY, lesson.language))
        for model in models:
            level = system.call("ability.level", model.named())
            if level["level"] < 1:
                return none_for(case, "level", level["text"])
        authors = [model.named() for model in models]
    # The learning has tried it already: without the text it went wrong, and with it, it went right.
    shown = Reproduction(case.case_id, True, None, (Tries(lesson.test_id, 0, 1, 0),))
    return proposer.keep_one(
        case, shown, waiting.draft, authors, is_staged=waiting.is_staged, switch=switch
    )


def _case(system: KernelClient, case_id: str, lesson: Lesson, runs: Iterable[str]) -> Case:
    """A lesson has its own cluster. It is one task, and it is about a result that was wrong."""
    return Case(
        case_id=case_id,
        kind=FAILURE,
        cause=LESSON,
        at=None,
        model_id=None,
        project_type=None,
        language=lesson.language,
        next_step=CHANGE,
        occasions=tuple(_occasion(system, lesson, run_id) for run_id in runs)
        or (_occasion(system, lesson, None),),
        independent=1,
        of_tasks=1,
        slowed=0,
    )


def _occasion(system: KernelClient, lesson: Lesson, run_id: str | None) -> Occasion:
    """What a run of the task has used. Nobody knows it when its record is gone."""
    receipt = None
    if run_id is not None:
        receipt = system.call("run.receipt", {"run_id": run_id})["receipt"]
    usage: Json = {} if receipt is None else receipt["usage"]
    counts = [usage.get(name) for name in _COUNTS]
    return Occasion(
        task_id=lesson.test_id,
        run_id=run_id or "",
        seq=0,
        conversation="",
        request_of=run_id or "",
        ended_utc="",
        project_id=str(lesson.kept["project_id"]),
        code=None,
        tokens=None if None in counts else sum(count for count in counts if count is not None),
        cost_usd=usage.get("cost_usd"),
        wall_ms=None,
    )


# ---------- which version ----------


def _next(
    system: KernelClient, app_home: Path, proposer: Proposer, artifact_id: str, current: str | None
) -> Waiting | None:
    """The oldest lesson that nobody has decided about. One part has one open candidate, so the next
    one gets its turn after that."""
    tried: set[str] = set()
    refused: list[Json] = []
    waits: Json | None = None
    for one in proposer.candidates_of(artifact_id):
        candidate = one["candidate"]
        if one.get("is_untried"):
            # Nobody has decided about it, for example because another version came into use first.
            continue
        if candidate["status"] not in GONE and candidate["status"] != "promoted":
            waits = candidate
            continue
        tried.add(candidate["candidate_sha256"])
        if candidate["status"] in GONE:
            refused.append(candidate)
    versions = [
        one
        for one in _manifests(system, app_home, artifact_id)
        if one["origin"]["kind"] == "harness"
        and any(file["path"] == LESSONS for file in one["files"])
    ]
    if not versions:
        return None
    part = part_of(system, app_home, artifact_id, versions[0]["kind"])
    known = {lesson.key for lesson in lessons_in(part.files)}
    newer = [one for one in versions if _number(one) > _number(part) or not part.is_in_use]
    if not newer:
        return None
    # A later correction can take an earlier one back. Then the earlier one is not in the newest.
    wanted = {lesson.key for lesson in lessons_in(version_files(app_home, newer[-1]))}
    if waits is not None:
        taught = [] if not is_taught(waits) else _taught_by(app_home, versions, waits)
        if not taught or any(lesson.key in wanted for lesson in taught):
            return None
        # The last word of the person counts, and nobody has said yes to the one before it.
        make_room(system, waits["candidate_id"], REPLACED)
    # The same words said again after a no are a new lesson, with a source of its own.
    gone = {one.key for candidate in refused for one in _taught_by(app_home, versions, candidate)}
    several: Waiting | None = None
    for manifest in newer:
        if manifest["sha256"] in tried or manifest["sha256"] == current:
            continue
        files = version_files(app_home, manifest)
        new = [lesson for lesson in lessons_in(files) if lesson.key not in known]
        if any(lesson.key not in wanted for lesson in new):
            continue
        fresh = [one for one in new if one.key not in gone]
        if not fresh:
            continue
        if len(new) == 1:
            _only_its_line(part.files, files, fresh[0])
            return Waiting(fresh[0], _draft(part, files, fresh[0]), True)
        several = _without(part, files, new, fresh) or several
    if several is not None and several.draft.sha256 in tried:
        return None
    return several


def _taught_by(app_home: Path, versions: list[Json], candidate: Json) -> list[Lesson]:
    """The lesson that this candidate was made for. None when its version does not read any more:
    then nothing in the store says it either."""
    for manifest in versions:
        if manifest["sha256"] != candidate["candidate_sha256"]:
            continue
        try:
            lessons = lessons_in(version_files(app_home, manifest))
        except EvolveFailure:
            # intentionally ignored: a version that is decided or replaced stops no other lesson
            return []
        case = candidate["cluster_id"]
        return [one for one in lessons if case_of(candidate["artifact_id"], one) == case]
    return []


def _without(
    part: Part, files: Mapping[str, bytes], new: list[Lesson], fresh: list[Lesson]
) -> Waiting | None:
    """The version with the oldest open lesson only. The others in it were refused, or their turn
    comes when this one is decided."""
    first = fresh[0]
    left = dict(files)
    main = FILE_OF[part.kind]
    took = _took(lessons_in(part.files), lessons_in(files))
    for lesson in new:
        if lesson is first:
            continue
        # A lesson that does not come gives the one that it has replaced its place back.
        back = took.get(lesson.key)
        kept = []
        for one in lessons_in(left):
            if one.key != lesson.key:
                kept.append(one.kept)
            elif back is not None:
                kept.append(back.kept)
        left[LESSONS] = f"{canonical_json({'format': FORMAT, 'lessons': kept})}\n".encode()
        lines = left[main].decode().splitlines(keepends=True)
        gone = next((n for n, line in enumerate(lines) if _says(line, lesson)), None)
        had = part.text.splitlines(keepends=True)
        old = [] if back is None else [line for line in had if _says(line, back)][:1]
        if gone is None or (back is not None and not old):
            raise EvolveFailure(TWO_CHANGES, f"{part.artifact_id}: a line has no lesson")
        left[main] = "".join([*lines[:gone], *old, *lines[gone + 1 :]]).encode()
    _only_its_line(part.files, left, first)
    return Waiting(first, _draft(part, left, first), False)


def _took(before: list[Lesson], after: list[Lesson]) -> dict[str, Lesson]:
    """Which lesson of now each new one has replaced. The learning puts a new one in the place of
    the old one, or at the end. When the places do not say it for certain, nobody guesses."""
    stay = {one.key for one in before} & {one.key for one in after}
    gaps, new_gaps = _gaps(before, stay), _gaps(after, stay)
    found: dict[str, Lesson] = {}
    for went, came in zip(gaps, new_gaps, strict=False):
        if not went:
            continue
        if len(went) > 1 or not came or came[0].kept.get("why") not in REPLACES:
            raise EvolveFailure(TWO_CHANGES, "nobody can tell which lesson went for which one")
        found[came[0].key] = went[0]
    return found


def _gaps(lessons: list[Lesson], stay: set[str]) -> list[list[Lesson]]:
    """The lessons between those that stay."""
    found: list[list[Lesson]] = [[]]
    for one in lessons:
        if one.key in stay:
            found.append([])
        else:
            found[-1].append(one)
    return found


def _draft(part: Part, files: Mapping[str, bytes], lesson: Lesson) -> Draft:
    # A line of about four letters for each token stands in the prompt of every session.
    return Draft(part, dict(files), lesson.line, len(lesson.line) // 4 + 1)


def _says(line: str, lesson: Lesson) -> bool:
    """As the learning writes it. A skill serves every project, so there the line names its own."""
    project = lesson.kept["project_id"]
    return line.strip() in {
        f"- {lesson.line}",
        f"- Στο project `{project}`: {lesson.line}",
        f"- In the project `{project}`: {lesson.line}",
    }


def _only_its_line(before: Mapping[str, bytes], after: Mapping[str, bytes], lesson: Lesson) -> None:
    """The lessons say what has changed, and the text has to say the same. The line of a lesson that
    went may go for the new one, and all other lines stay as they are, in their order."""
    if not before:
        # A new rule is a head and its one line. A new skill is the lesson as a whole.
        body = after.get(FILE_OF[RULE], b"").decode("utf-8", "replace").split("\n---\n", 1)[-1]
        if any(line.strip() and not _says(line, lesson) for line in body.splitlines()):
            raise EvolveFailure(TWO_CHANGES, f"{FILE_OF[RULE]}: more than the lesson says")
        return
    keys = {one.key for one in lessons_in(after)}
    gone = [one for one in lessons_in(before) if one.key not in keys]
    if len(gone) > 1:
        raise EvolveFailure(TWO_CHANGES, f"{LESSONS}: {len(gone)} lessons go away for one")
    for path in sorted({*before, *after} - {LESSONS}):
        old, new = (files.get(path, b"").decode("utf-8", "replace") for files in (before, after))
        if old == new:
            continue
        was = [line for line in old.splitlines() if line.strip()]
        now = [line for line in new.splitlines() if line.strip()]
        stays = [line for line in was if not any(_says(line, one) for one in gone)]
        said = [line for line in now if _says(line, lesson)]
        others = [line for line in now if line not in said]
        if not HEADINGS.intersection(was):
            # The first lesson of a skill brings its section with it.
            others = [line for line in others if line not in HEADINGS]
        if len(said) != 1 or others != stays:
            raise EvolveFailure(TWO_CHANGES, f"{path}: more changes than the lesson says")


# ---------- the store ----------


def lessons_in(files: Mapping[str, bytes]) -> list[Lesson]:
    if LESSONS not in files:
        return []
    try:
        found = json.loads(files[LESSONS])
        if found["format"] != FORMAT:
            raise ValueError(found["format"])
        lessons = [Lesson(one) for one in found["lessons"]]
        for lesson in lessons:
            _ = (lesson.test_id, lesson.line, lesson.source, lesson.is_from_work)
    except (ValueError, KeyError, TypeError):
        raise EvolveFailure("ERR_LESSONS", f"a {LESSONS} in the store cannot be read") from None
    return lessons


def _manifests(system: KernelClient, app_home: Path, artifact_id: str) -> list[Json]:
    """The oldest first. The kernel lists artifacts and not their versions, so the names come from
    the folder, and the kernel reads each manifest."""
    folder = app_home / "store" / "artifacts" / artifact_id / "manifests"
    names = [_NAME.fullmatch(path.name) for path in folder.iterdir()] if folder.is_dir() else []
    found: list[Json] = [
        system.call("store.get_manifest", {"artifact_id": artifact_id, "sha256": name[1]})
        for name in names
        if name is not None
    ]
    return sorted(found, key=lambda one: (_number(one), one["sha256"]))


def _number(one: Json | Part) -> tuple[int, ...]:
    version = one.version if isinstance(one, Part) else str(one["version"])
    return tuple(int(number) for number in version.split("-")[0].split("."))


# ---------- the task that taught it ----------


def task_of(system: KernelClient, lesson: Lesson) -> dict[str, list[Json]]:
    """The runs of the task that taught the lesson, each with what it has written down. A run that
    took over stands below the one that a person asked for. Helpers have conversations of their own
    and are not here: the run that leads them asks no model, so it names none, and then nobody
    knows who wrote the steps."""
    source = _SOURCE.fullmatch(lesson.source)
    if source is None:
        return {}
    talk, _, entry = source.groups()
    runs = system.call("run.list", {"session_id": talk, "limit": EVENTS})["runs"]
    events = {run["run_id"]: _status(system, run["run_id"]) for run in runs}
    found = {
        run_id
        for run_id, said in events.items()
        if any(event.get("entry_id") == entry for event in said)
    }
    while more := {run["run_id"] for run in runs if run["parent_run_id"] in found} - found:
        found |= more
    return {run_id: events[run_id] for run_id in sorted(found)}


def authors_in(task: Mapping[str, list[Json]]) -> list[Model]:
    """The exact models that worked in the task. Empty when one of them is not known exactly."""
    models: list[Model] = []
    for said in task.values():
        setups = [event for event in said if event.get("phase") == "setup"]
        for setup in setups:
            provider, _, model = str(setup.get("model", "")).partition("/")
            version = setup.get("model_version")
            if not (provider and model and version):
                return []
            one = Model(provider, model, str(version), setup.get("model_quantization"))
            if one not in models:
                models.append(one)
        if not setups:
            return []
    return models


def _status(system: KernelClient, run_id: str) -> list[Json]:
    """The events of the kind `status` of a run."""
    found: list[Json] = []
    after = 0
    while True:
        ask: Json = {"run_id": run_id, "after_seq": after, "limit": EVENTS}
        try:
            page: Any = system.call("run.events", ask)
        except KernelError as problem:
            if problem.code == "ERR_NOT_FOUND":
                return found
            raise
        found += [one["payload"] for one in page["events"] if one["event_type"] == "status"]
        if page["last_seq"] <= after or page["last_seq"] >= page["head_seq"]:
            return found
        after = page["last_seq"]
