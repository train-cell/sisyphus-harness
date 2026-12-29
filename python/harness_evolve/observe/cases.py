"""What fails again and again (plan §10.1 step 2, H10 "Rank"). Two independent failures with one
cause open a case, and so do two missing abilities of one kind and three repeats of the same work.
A short form of an output that was not enough for a model in two tasks opens one too (plan §8.4).

Independent means another conversation and another request. A person who asks for the same thing
five times has one problem, and so has a conversation in which everything goes wrong.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, Final

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock, utc_text
from harness_evolve.observe.diagnose import (
    CAPABILITY_GAP,
    CONTEXT_LOSS,
    MISSING_INPUT,
    PERMISSION_DENIED,
    UNKNOWN,
)
from harness_evolve.observe.observer import FORM, REAL_WORK, WINDOW, recent
from harness_evolve.observe.record import Json
from harness_evolve.switches import OBSERVE, PROPOSE, is_on

FAILURE: Final = "failure"
GAP: Final = "gap"
REPEAT: Final = "repeat"
FILTER: Final = "filter"
# From how many independent occasions on something is a case.
ENOUGH: Final = {FAILURE: 2, GAP: 2, REPEAT: 3, FILTER: 2}
# What stands in such a case as its cause, and as `at` the name of the short form.
HIDDEN: Final = "hidden_output"
# The learning was not sure that it was a correction (`packages/runtime/src/learning/learned.ts`).
UNCLEAR: Final = "unclear_correction"

# What may follow. Only `change` leads to a candidate for something that is in use.
CHANGE: Final = "change"
# The input is looked for before a model is asked. A skill cannot make a file appear.
CHECK_INPUT: Final = "check_input"
# Say what was refused and why. More rights are never asked for.
EXPLAIN: Final = "explain"
GROW: Final = "grow"
# The steps of the runs can become a skill (`/learn`).
LEARN: Final = "learn"
# A switch is measured with this model, or its person switches it off. No other text cures it.
MEASURE: Final = "measure"
AFTER_A_FAILURE: Final = {MISSING_INPUT: CHECK_INPUT, PERMISSION_DENIED: EXPLAIN}


@dataclass(frozen=True, slots=True)
class Occasion:
    """One task in which it happened."""

    task_id: str
    run_id: str
    seq: int
    conversation: str
    request_of: str
    ended_utc: str
    project_id: str | None
    code: str | None
    # None is unknown, never zero.
    tokens: int | None
    cost_usd: float | None
    wall_ms: int | None


@dataclass(frozen=True, slots=True)
class Case:
    # The same weakness has the same ID in every look. It is the `cluster_id` of its candidates.
    case_id: str
    kind: str
    cause: str
    # A tool, a kind of check, the reason of the end, the missing ability, or the first run that did
    # the work.
    at: str | None
    # None for a missing ability and for repeated work: they do not depend on the model.
    model_id: str | None
    project_type: str | None
    language: str | None
    next_step: str
    occasions: tuple[Occasion, ...]
    # So many of them are independent of each other.
    independent: int
    # Tasks of the same kind in the same time: how many there were, and how many of them got over
    # the same trouble.
    of_tasks: int
    slowed: int


@dataclass(frozen=True, slots=True)
class Overview:
    is_on: bool = True
    cases: tuple[Case, ...] = ()
    # Seen, and not often enough.
    watched: int = 0
    # Failures whose cause nobody can tell from the codes, and among them bugs of the harness.
    unknown: int = 0
    own_faults: int = 0
    # Events that could not be read. Nothing is guessed about them.
    unreadable: int = 0
    # There were more events than one look reads, so the oldest are missing.
    is_cut: bool = False


@dataclass(frozen=True, slots=True)
class _Task:
    """How a task ended, or an ability that it missed."""

    kind: str
    origin: str
    cause: str | None
    gap: str | None
    model_id: str
    project_type: str | None
    language: str | None
    at: str | None
    work_of: str | None
    compactions: int
    is_own_fault: bool
    troubles: tuple[str, ...]
    filters: tuple[str, ...]
    occasion: Occasion


def open_cases(system: KernelClient, clock: Clock) -> Overview:
    """The cases of the last 30 days, the ones with most occasions first."""
    if not (is_on(system, OBSERVE) or is_on(system, PROPOSE)):
        return Overview(is_on=False)
    since = clock.now() - WINDOW
    events: list[Json] = []
    is_cut = False
    for kind in ("task_done", "task_fail", "capability_gap", "user_correction"):
        found, is_kind_cut = recent(system, kind, utc_text(since))
        is_cut = is_cut or is_kind_cut
        events += found
    return cases_in(events, since, is_cut=is_cut)


def tasks_of(system: KernelClient, clock: Clock, model_id: str) -> tuple[Occasion, ...]:
    """The real tasks of a model in the last 30 days, the oldest first. A task counts once, with
    the last run of it. What the observer has not read yet is not among them."""
    return tuple(one.occasion for one in _ended(system, clock, model_id))


def asked_by_a_person(system: KernelClient, clock: Clock) -> list[tuple[Occasion, ...]]:
    """What a person has asked for in the last 30 days, and what ended well: together the tasks of
    one project that were asked for in the same words, the oldest first. Only the first task of a
    conversation is among them, because a later one can mean what was said before it."""
    ended = _ended(system, clock)
    first: dict[str, int] = {}
    for one in ended:
        first.setdefault(one.occasion.conversation, one.occasion.seq)
    groups: dict[tuple[str | None, str], list[Occasion]] = {}
    for one in ended:
        task = one.occasion
        is_first = first[task.conversation] == task.seq
        if one.kind == "task_done" and one.origin == "user" and is_first:
            groups.setdefault((task.project_id, task.request_of), []).append(task)
    return [tuple(group) for group in groups.values()]


def _ended(system: KernelClient, clock: Clock, model_id: str | None = None) -> list[_Task]:
    """The real tasks of one model, or of all of them. Each counts once, with the last run of it."""
    since = clock.now() - WINDOW
    found: dict[str, _Task] = {}
    for kind in ("task_done", "task_fail"):
        events, _ = recent(system, kind, utc_text(since))
        for event in events:
            facts = event["metadata"]
            is_ours = event["origin_id"] in REAL_WORK and isinstance(facts, dict)
            if not is_ours or facts.get("form") != FORM:
                continue
            if model_id is not None and event["model_id"] != model_id:
                continue
            task = _read(event)
            if task is None or task.occasion.ended_utc < utc_text(since):
                continue
            known = found.get(task.occasion.task_id)
            if known is None or known.occasion.seq < task.occasion.seq:
                found[task.occasion.task_id] = task
    return sorted(found.values(), key=lambda one: one.occasion.seq)


def cases_in(events: Iterable[Json], since: datetime, *, is_cut: bool = False) -> Overview:
    tasks: dict[tuple[str, str | None, str], _Task] = {}
    corrections: set[tuple[str, str]] = set()
    unreadable = 0
    for event in events:
        facts = event["metadata"]
        if event["origin_id"] not in REAL_WORK or not isinstance(facts, dict):
            continue
        if event["kind"] == "user_correction":
            if facts.get("way") == "correction" and event["failure_class"] != UNCLEAR:
                corrections.add((event["session_hash"], event["ts_utc"]))
            continue
        if facts.get("form") != FORM:
            # Others write telemetry too: the hooks, the learning and the command line.
            continue
        task = _read(event)
        if task is None:
            unreadable += 1
        # A look after a long time finds old runs. What counts is when they ended.
        elif task.occasion.ended_utc >= utc_text(since):
            # One task counts once. When it was taken over after a first look, the last run counts.
            place = ("gap" if task.gap else "end", task.gap, task.occasion.task_id)
            known = tasks.get(place)
            if known is None or known.occasion.seq < task.occasion.seq:
                tasks[place] = task
    _lost(tasks, corrections)
    ends = [task for task in tasks.values() if task.gap is None]
    failed = [task for task in ends if task.kind == "task_fail"]
    groups: dict[tuple[str | None, ...], list[_Task]] = {}
    for task in tasks.values():
        for key in _keys(task):
            groups.setdefault(key, []).append(task)
    cases = []
    for key, group in groups.items():
        case = _case(key, group, ends)
        if case.independent >= ENOUGH[case.kind]:
            cases.append(case)
    cases.sort(key=lambda case: (-case.independent, -len(case.occasions), case.case_id))
    return Overview(
        cases=tuple(cases),
        watched=len(groups) - len(cases),
        unknown=sum(task.cause == UNKNOWN for task in failed),
        own_faults=sum(task.is_own_fault for task in failed),
        unreadable=unreadable,
        is_cut=is_cut,
    )


def _lost(
    tasks: dict[tuple[str, str | None, str], _Task], corrections: Iterable[tuple[str, str]]
) -> None:
    """A task that ended well, and that the person has corrected after the conversation was made
    shorter, has lost something there. Every other correction becomes a rule or a skill (plan §9.2),
    so it opens no case."""
    for conversation, said_utc in corrections:
        talk = sorted(
            (
                (place, task)
                for place, task in tasks.items()
                if task.gap is None
                and task.occasion.conversation == conversation
                and task.occasion.ended_utc <= said_utc
            ),
            key=lambda one: one[1].occasion.seq,
        )
        # The last one is the task in which the person has said it.
        before = talk[:-1]
        if before and any(task.compactions for _, task in before):
            place, task = before[-1]
            if task.kind == "task_done":
                tasks[place] = replace(task, kind="task_fail", cause=CONTEXT_LOSS, at="correction")


def _keys(task: _Task) -> Iterator[tuple[str | None, ...]]:
    # It shows also in a task that ended well. Which form cuts too much depends on the model.
    for name in task.filters:
        yield (FILTER, HIDDEN, name, task.model_id, None, None)
    if task.gap is not None:
        yield (GAP, CAPABILITY_GAP, task.gap, None, None, None)
    elif task.kind == "task_fail":
        # A missing ability is grouped by itself, and nobody can do anything about an unknown cause.
        if task.cause not in (CAPABILITY_GAP, UNKNOWN):
            yield (FAILURE, task.cause, task.at, task.model_id, task.project_type, task.language)
    elif task.work_of is not None and task.origin != "cron_run":
        # A job repeats its work by itself. That is what it is for.
        yield (REPEAT, "repeated_work", task.work_of, None, None, None)


def _case(key: tuple[str | None, ...], group: Sequence[_Task], ends: Sequence[_Task]) -> Case:
    kind, cause, at, model_id, project_type, language = key
    assert kind is not None and cause is not None
    about = (model_id, project_type, language)

    def is_alike(task: _Task) -> bool:
        if kind == FILTER:
            return task.model_id == model_id
        return kind != FAILURE or (task.model_id, task.project_type, task.language) == about

    alike = [task for task in ends if is_alike(task)]
    occasions = sorted((task.occasion for task in group), key=lambda one: one.seq)
    if kind == REPEAT:
        # The same work is asked for in the same words, so only the conversations have to differ.
        independent = len({one.conversation for one in occasions})
    else:
        independent = _independent([(one.conversation, one.request_of) for one in occasions])
    follows = {GAP: GROW, REPEAT: LEARN, FILTER: MEASURE}.get(kind) or AFTER_A_FAILURE.get(
        cause, CHANGE
    )
    text = json.dumps(key, ensure_ascii=False)
    return Case(
        case_id=f"case-{hashlib.sha256(text.encode()).hexdigest()[:32]}",
        kind=kind,
        cause=cause,
        at=at,
        model_id=model_id,
        project_type=project_type,
        language=language,
        next_step=follows,
        occasions=tuple(occasions),
        independent=independent,
        of_tasks=len(alike),
        slowed=sum(cause in task.troubles for task in alike if task.kind == "task_done"),
    )


def _independent(pairs: Sequence[tuple[str, str]]) -> int:
    """The most occasions of which no two share a conversation or a request. This is a matching of
    conversations with requests: taking them one after the other can miss some."""
    requests: dict[str, list[str]] = {}
    for conversation, request in pairs:
        requests.setdefault(conversation, []).append(request)
    taken: dict[str, str] = {}

    def place(conversation: str, tried: set[str]) -> bool:
        for request in requests[conversation]:
            if request in tried:
                continue
            tried.add(request)
            if request not in taken or place(taken[request], tried):
                taken[request] = conversation
                return True
        return False

    return sum(place(conversation, set()) for conversation in requests)


def _read(event: Json) -> _Task | None:
    """None when a member is missing or of another type."""
    facts = event["metadata"]
    try:
        return _Task(
            kind=event["kind"],
            origin=event["origin_id"],
            cause=event["failure_class"],
            gap=event["gap_signature"],
            model_id=event["model_id"],
            project_type=_text(facts["project_type"]),
            language=_text(facts["language"]),
            at=_text(facts.get("at")),
            work_of=_text(facts.get("work_of")),
            compactions=_must(facts.get("compactions", 0), int),
            is_own_fault=facts.get("is_own_fault") is True,
            troubles=tuple(_must(facts.get("troubles", []), list)),
            filters=tuple(_named(facts.get("asked_filters", []))),
            occasion=Occasion(
                task_id=_must(facts["task_id"], str),
                run_id=_must(facts["run_id"], str),
                seq=_must(facts["seq"], int),
                conversation=event["session_hash"],
                request_of=_must(facts["request_of"], str),
                ended_utc=_must(facts["ended_utc"], str),
                project_id=event["project_id"],
                code=_text(facts.get("code")),
                tokens=facts.get("tokens"),
                cost_usd=facts.get("cost_usd"),
                wall_ms=event["wall_ms"],
            ),
        )
    except (KeyError, TypeError):
        # intentionally ignored: the caller counts it as unreadable
        return None


def _named(told: Any) -> Iterator[str]:
    """A form that nobody can name is no case: nobody could look at it."""
    for one in _must(told, list):
        if (name := _must(one["filter"], str)) != "other":
            yield name


def _must(value: Any, kind: type) -> Any:
    if not isinstance(value, kind):
        raise TypeError(kind.__name__)
    return value


def _text(value: Any) -> str | None:
    return None if value is None else _must(value, str)
