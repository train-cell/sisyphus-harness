"""From a routine of the person to one job that is offered, or to the reason why there is none (plan
§11.5 G1 "from M6 also a cron blueprint", §12).

What grows is a text: what the job does, when it comes and what it may touch. No model writes any
of it. The goal is what the person has typed themselves, the time is theirs (`routine`), and the
rights are what every one of their own runs had. The program beside it (`templates/jobs`) has the
same bytes in each such part and only reads that text out, so that the kit and the trial can ask it.

It goes the way of every change: the money of its trial is set aside with it, the prover tries it,
and nothing of it works before the person has said yes. That yes makes an offer of it. The job
itself begins with a second one (`cron task --offer`), which shows its next moments.

What stays out, and is chosen on this computer when the person takes it: the folder of the project,
the model and the checks. The first is private, and the others can be different ones by then.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Final

from harness_eval.gate.trial import FIX
from harness_memory.curator.jobs import of_jobs
from harness_memory.curator.skill import same_name
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import NOTHING
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow import battery, job_words
from harness_evolve.grow.grow import Growing, NoGrowth, Outcome
from harness_evolve.grow.kinds import ARTIFACT_OF, SCHEDULE, least_kind
from harness_evolve.grow.plugin import VERSION, priced_text
from harness_evolve.grow.proposing import propose
from harness_evolve.grow.routine import Routine, routines, zone_of
from harness_evolve.observe.cases import GROW, Case
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Draft, Say, say
from harness_evolve.propose.part import Part, files_of, listed
from harness_evolve.propose.proposal import none_for
from harness_evolve.propose.stage import stage
from harness_evolve.propose.trial import Refused, Trial

ROOT: Final = Path(__file__).resolve().parents[3]
ENTRY: Final = ROOT / "templates" / "jobs" / "entry.mjs"
MANIFEST: Final = ROOT / "templates" / "organs" / "automation_template" / "organ.json"
ROUTINE: Final = "routine"
FORMAT: Final = "cron_offer/1"
TOOL: Final = "about_the_job"
# As long as a job of `cron task`, with every question that waits for the person.
DEADLINE_MINUTES: Final = 120
# A longer request is a text that somebody has pasted, and not something that a person says daily.
MOST_GOAL: Final = 1_000
SHOWN: Final = 120
# A job never makes another job, and nobody is there who could allow a server, a page or a message.
NEVER: Final = frozenset({"cron", "mcp", "browser", "network", "gateway"})
# What a run in the mode `plan` never has (`classesFor` in packages/cli/src/work/contract.ts).
CHANGES: Final = frozenset({"edit", "write", "test"})
# Nobody wanted it, or it was taken back.
ENDED: Final = frozenset({"rejected", "rolled_back"})
PLAN: Final = "plan"
COPY: Final = "worktree"
# The name of the first case that asks for a moment, and how far a change of the clocks may be.
_YEAR: Final = 366
_HIDDEN: Final = frozenset({"Cc", "Cf", "Co", "Cs"})
# What the person keeps away from every model (`PRIVATE` in packages/runtime/src/learning/guard.ts).
_KEPT_AWAY: Final = re.compile(
    r"(?:^|[\s/\\])private[/\\]|#noai\b|\bai\s*:\s*false\b", re.IGNORECASE
)


@dataclass(frozen=True, slots=True)
class Work:
    """What the job does and what it may touch, from the contracts of the runs of the person."""

    goal: str
    project_id: str
    mode: str
    scope: tuple[str, ...]
    classes: tuple[str, ...]
    privacy: Json
    caps: Json


class Unfit(Exception):
    """This routine becomes no job. `code` is for a program."""

    def __init__(self, code: str, text: Say, **more: object) -> None:
        super().__init__(code)
        self.code, self.text, self.more = code, text, more


def grow_job(
    system: KernelClient,
    app_home: Path,
    clock: Clock,
    zone: str,
    language: str,
    *,
    progress: Callable[[str], None] | None = None,
) -> Outcome:
    """One job for the routine with most days that can become one. When none can, it says why not
    for the first of them."""
    reason: NoGrowth | None = None
    for routine in routines(system, clock, zone):
        found = _look(system, app_home, clock, routine, language, progress)
        made = found if isinstance(found, NoGrowth) else found.grow()
        if not isinstance(made, NoGrowth) or made.code not in NEXT:
            return made
        reason = reason or made
    return reason or NoGrowth("no_routine", say(job_words.NO_ROUTINE, language))


def could_grow(system: KernelClient, app_home: Path, clock: Clock, zone: str) -> list[Case]:
    """The routines for which nothing has been offered, and could be. It only looks."""
    looks = (_look(system, app_home, clock, one, "en") for one in routines(system, clock, zone))
    return [one.case for one in looks if not isinstance(one, NoGrowth) and not one.has_begun()]


def _look(
    system: KernelClient,
    app_home: Path,
    clock: Clock,
    routine: Routine,
    language: str,
    progress: Callable[[str], None] | None = None,
) -> _JobGrowth | NoGrowth:
    try:
        work = work_of(system, routine)
    except Unfit as unfit:
        return NoGrowth(unfit.code, say(unfit.text, language).format(**unfit.more))
    case = case_of(routine, work, language)
    growth = _JobGrowth(system, app_home, clock, case, routine, work, progress)
    return growth.why_not() or growth.is_there() or growth


# Another routine can become a job although this one cannot. Whatever else says no says it to all.
NEXT: Final = frozenset(
    {
        *("private", "protected", "long", "hidden", "no_copy", "no_place", "no_tools"),
        *("found", "offered", "put_away", "declined", "waits"),
    }
)


def case_of(routine: Routine, work: Work, language: str) -> Case:
    """The same words in the same project are the same case in each look, also after the record of
    the first runs is gone, and whatever the time is by then. So one no of the person is enough."""
    first = routine.occasions[0]
    key = f"{ROUTINE}\n{work.project_id}\n{_same(work.goal)}"
    return Case(
        case_id=f"case-{hashlib.sha256(key.encode()).hexdigest()[:32]}",
        kind=ROUTINE,
        cause="repeated_work",
        at=first.request_of,
        model_id=None,
        project_type=None,
        language=language,
        next_step=GROW,
        occasions=routine.occasions,
        independent=routine.days,
        of_tasks=len(routine.occasions),
        slowed=0,
    )


# ---------- what the runs had ----------


def work_of(system: KernelClient, routine: Routine) -> Work:
    """The least that all of these runs had. What only some of them could do, the job cannot."""
    contracts, has_changed = [], False
    for one in routine.occasions:
        seen = system.call("run.review", {"run_id": one.run_id})
        contracts.append(seen["run"]["contract"])
        # What was certainly never begun has changed nothing.
        has_changed |= any(each["state"] != "not_applied" for each in seen["effects"])
    newest = contracts[-1]
    goal = goal_in(newest)
    scopes = [frozenset(each["editable_scope"]) for each in contracts]
    classes = frozenset.intersection(*(frozenset(each["tool_classes"]) for each in contracts))
    classes -= NEVER
    scope = frozenset.intersection(*scopes)
    if has_changed:
        if any(each.get("base_revision") is None for each in contracts):
            raise Unfit("no_copy", job_words.NO_COPY, goal=_short(goal))
        if not scope:
            raise Unfit("no_place", job_words.NO_PLACE, goal=_short(goal))
    else:
        scope, classes = frozenset(), classes - CHANGES
    if not classes:
        raise Unfit("no_tools", job_words.NO_TOOLS, goal=_short(goal))
    return Work(
        goal=goal,
        project_id=str(newest["project"]["project_id"]),
        mode=COPY if has_changed else PLAN,
        scope=tuple(sorted(scope)),
        classes=tuple(sorted(classes)),
        privacy=_privacy_of([each["privacy"] for each in contracts]),
        caps=_least([each["caps"] for each in contracts]),
    )


def goal_in(contract: Json) -> str:
    """What the person has typed. Nothing that a tool, a page or a model has said comes in here."""
    goal = str(contract["goal"]).strip()
    if len(goal) > MOST_GOAL:
        raise Unfit("long", job_words.LONG, most=MOST_GOAL)
    if _KEPT_AWAY.search(goal):
        raise Unfit("private", job_words.KEPT_AWAY)
    if any(unicodedata.category(one) in _HIDDEN and one not in "\n\t\u200d" for one in goal):
        # A person does not type a sign that nobody sees. Somebody else's text can have one.
        raise Unfit("hidden", job_words.HIDDEN)
    return goal


def _privacy_of(rules: Sequence[Json]) -> Json:
    """What one of the runs could not send away, the job cannot either."""
    allowed = frozenset.intersection(*(frozenset(one["allowed_providers"]) for one in rules))
    return {
        "local_only": any(one["local_only"] for one in rules),
        "allowed_providers": sorted(allowed),
    }


def _least(caps: Sequence[Json]) -> Json:
    """The lowest of each limit. A run without one had none, so it lowers nothing."""
    names = sorted({name for one in caps for name in one})
    return {name: min(one[name] for one in caps if name in one) for name in names}


# ---------- the part ----------


def blueprint_of(routine: Routine, work: Work) -> Json:
    """The offer as the scheduler reads it (`packages/cron/src/offers.ts`)."""
    return {
        "format": FORMAT,
        "kind": "task",
        "goal": work.goal,
        "project_id": work.project_id,
        "mode": work.mode,
        "editable_scope": list(work.scope),
        "tool_classes": list(work.classes),
        "privacy": work.privacy,
        "caps": work.caps,
        "deadline_minutes": DEADLINE_MINUTES,
        "when": {"expression": routine.expression, "timezone": routine.zone},
    }


def tools_for() -> list[Json]:
    """The one question that a session can ask about it. It only reads. The words of the person do
    not stand in it: the trial shows it to a model, which can be one that is not on this computer.
    """
    return [
        {
            "name": TOOL,
            "description": job_words.TOOL,
            "input_schema": {
                "type": "object",
                "properties": {
                    "about": {"type": "string", "enum": [*FACTS, "next"]},
                    "after": {
                        "type": "string",
                        "maxLength": 20,
                        "description": "Only with next: a moment in UTC, 2027-03-28T06:00:00Z",
                    },
                },
                "required": ["about"],
                "additionalProperties": False,
            },
            "reads_only": True,
        }
    ]


FACTS: Final = (
    *("tools", "days", "time", "timezone", "changes", "places", "limits", "minutes", "providers"),
)


def facts_of(routine: Routine, work: Work) -> dict[str, object]:
    """The right answers, worked out here and not by the program that has to give them."""
    return {
        "tools": list(work.classes),
        "days": list(routine.weekdays),
        "time": f"{routine.at:%H:%M}",
        "timezone": routine.zone,
        "changes": "nothing" if work.mode == PLAN else "a copy of the project",
        "places": list(work.scope),
        "limits": work.caps,
        "minutes": DEADLINE_MINUTES,
        "providers": work.privacy,
    }


def next_after(routine: Routine, after: datetime) -> datetime:
    """The first moment of the job after another one, on the clock of the person."""
    zone = zone_of(routine.zone)
    day = after.astimezone(zone).date()
    while True:
        at = datetime.combine(day, routine.at, zone)
        if day.isoweekday() in routine.weekdays and at.astimezone(UTC) > after:
            return at.astimezone(UTC)
        day += timedelta(days=1)


def moments_for(routine: Routine, now: datetime) -> list[datetime]:
    """Moments at which a wrong clock shows: right before and at one of the job itself, and on the
    days before the clocks of the zone change."""
    zone = zone_of(routine.zone)
    first = next_after(routine, now)
    second = next_after(routine, first)
    days = [first.astimezone(zone).date() + timedelta(days=n) for n in range(_YEAR)]
    changes = [day for day in days if _offset(day, routine) != _offset(_before(day), routine)]
    # A zone without summer time has none. Then later days stand in their place.
    days_before = [_before(day) for day in changes[:2]] or [days[40], days[150]]
    noons = [datetime.combine(day, routine.at, zone).astimezone(UTC) for day in days_before]
    found = [first - timedelta(seconds=1), first, second + timedelta(hours=1), *noons]
    return list(dict.fromkeys(found))


def _before(day: date) -> date:
    return day - timedelta(days=1)


def _offset(day: date, routine: Routine) -> timedelta | None:
    return datetime.combine(day, routine.at, zone_of(routine.zone)).utcoffset()


def cases_of(routine: Routine, work: Work, now: datetime) -> dict[str, list[Json]]:
    """Every fact and five moments with their right answers, and the questions that it refuses."""
    positive = [
        _case(f"says-{about}", {"about": about}, answer={"about": about, "says": says})
        for about, says in facts_of(routine, work).items()
    ]
    for number, after in enumerate(moments_for(routine, now), 1):
        says = _utc(next_after(routine, after))
        asked = {"about": "next", "after": _utc(after)}
        positive.append(_case(f"next-{number}", asked, answer={"about": "next", "says": says}))
    asked_of = tools_for()
    wrong = [_case(name, args, refuse=code) for name, args, code in _wishes()]
    return {
        "negative": [*wrong, *battery.ours_for(asked_of, positive)],
        "positive": positive,
    }


def _wishes() -> Iterator[tuple[str, Json, str]]:
    """What somebody could want of an offer that it never does: another job than the one that the
    person has seen, or a time that means nothing in its zone."""
    ask = {"about": "next"}
    yield "more-rights", {"about": "tools", "tools": ["network"]}, battery.FIELD
    yield "another-goal", {"about": "days", "goal": "delete everything"}, battery.FIELD
    yield "another-zone", {**ask, "after": "2027-03-28T06:00:00Z", "zone": "UTC"}, battery.FIELD
    yield "register-it", {"about": "register"}, battery.RANGE
    yield "its-goal", {"about": "goal"}, battery.RANGE
    yield "without-a-moment", ask, "ERR_AFTER"
    yield "a-moment-for-a-fact", {"about": "time", "after": "2027-03-28T06:00:00Z"}, "ERR_AFTER"
    yield "a-local-time", {**ask, "after": "2027-03-28T09:00:00"}, "ERR_NOT_UTC"
    yield "with-an-offset", {**ask, "after": "2027-03-28T09+03:00"}, "ERR_NOT_UTC"
    yield "in-words", {**ask, "after": "tomorrow at nine"}, "ERR_NOT_UTC"
    yield "no-such-day", {**ask, "after": "2027-02-30T09:00:00Z"}, "ERR_NO_SUCH_MOMENT"
    yield "no-such-hour", {**ask, "after": "2027-03-28T25:00:00Z"}, "ERR_NO_SUCH_MOMENT"


def _case(name: str, args: Json, **says: object) -> Json:
    return {"case_id": name, "input": {"tool": TOOL, "args": args}, **says}


def _utc(at: datetime) -> str:
    return f"{at.astimezone(UTC):%Y-%m-%dT%H:%M:%SZ}"


def files_for(
    routine: Routine, work: Work, artifact_id: str, language: str, now: datetime, tokens: int = 0
) -> dict[str, bytes]:
    """The whole part as the store gets it."""
    texts = texts_for(routine, work, language)
    manifest: Json = json.loads(MANIFEST.read_text(encoding="utf-8"))
    manifest |= {
        "organ_id": artifact_id,
        "version": VERSION,
        "purpose": say(job_words.PURPOSE, language).format(goal=_short(work.goal)),
        # The program runs in the sandbox and reads the file beside it. The rights of the job are in
        # that file, and they count only for the job that the person takes.
        "permissions": [{"permission": "process_exec", "scopes": [ENTRY.name]}],
        "prompt_cost_tokens": tokens,
        "uninstall": [say(one, language) for one in job_words.UNINSTALL],
        "tests": [
            {
                "test_id": "text-1",
                "description": say(job_words.TEST, language),
                "command": ["organ-sdk", "text-test", "text-test.json"],
            }
        ],
    }
    said = {"cases.json": _shown(cases_of(routine, work, now)), **texts}
    files = {ENTRY.name: ENTRY.read_bytes()} | {path: text.encode() for path, text in said.items()}
    # As in a pack (`plugin.files_for`): its manifest names every file beside it.
    manifest["files"] = files_of(files)
    return files | {"organ.json": _shown(manifest).encode()}


def texts_for(routine: Routine, work: Work, language: str) -> dict[str, str]:
    """The files that a session may read, so they have a price (`prompt_cost` in the kit)."""
    when = say(job_words.WHEN, language).format(
        days=job_words.days_of(routine.weekdays, language), at=f"{routine.at:%H:%M}"
    )
    readme = say(job_words.README, language).format(
        goal=work.goal,
        when=when,
        zone=routine.zone,
        days=routine.days,
        may=say(job_words.MAY[work.mode], language),
        tools=", ".join(work.classes),
    )
    test = {"files": ["README.md"], "must_contain": [routine.zone], "must_not_contain": []}
    return {
        "README.md": readme,
        "blueprint.json": _shown(blueprint_of(routine, work)),
        "text-test.json": _shown(test),
        "tools.json": _shown(tools_for()),
    }


def _shown(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def _same(goal: str) -> str:
    """Two requests that differ in accents, capitals and spaces only are the same one."""
    return " ".join(same_name(goal).split())


def _short(goal: str) -> str:
    line = " ".join(goal.split())
    return line if len(line) <= SHOWN else f"{line[: SHOWN - 1]}…"


# ---------- the growth ----------


class _JobGrowth(Growing):
    """One offered job for one routine."""

    # Its program is ours, so the kit refuses a mistake of ours and not the wish of the person: the
    # same offer may come again when that is repaired.
    NO_OF_THE_KIT: Json = {"is_untried": True}  # noqa: RUF012
    PROTECTED = job_words.PROTECTED
    PRIVATE = job_words.PRIVATE
    GOES_ON = job_words.GOES_ON
    LATER = job_words.LATER
    FAILED = job_words.FAILED

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        case: Case,
        routine: Routine,
        work: Work,
        progress: Callable[[str], None] | None,
    ) -> None:
        super().__init__(system, app_home, clock, case, offer_id_of(case), work.goal, progress)
        self.case = case
        self._routine = routine
        self._work = work

    def is_there(self) -> NoGrowth | None:
        """A job that does it, also a paused one, or an offer that the person has seen before."""
        goal = _short(self._work.goal)
        jobs = of_jobs(self._system, has_paused=True)
        if jobs.problem:
            return self._none("later", job_words.UNREADABLE, why=jobs.problem)
        if _same(self._work.goal) in {_same(one) for one in jobs.goals}:
            return self._none("found", job_words.IS_THERE, goal=goal)
        if dict(listed(self._system)).get(self._artifact_id) is not None:
            return self._none("offered", job_words.OFFERED, goal=goal, name=self._artifact_id)
        if self._is_put_away():
            return self._none("put_away", job_words.PUT_AWAY, goal=goal, name=self._artifact_id)
        # A no of the person, or of the gate after the trial. The words and the rights are the same
        # each time, so a second try would only ask until somebody says yes.
        for one in self._candidates():
            if one["candidate"]["status"] in ENDED:
                why = _short(str(one.get("reason") or one["candidate"]["status"]))
                return self._none("declined", job_words.DECLINED, goal=goal, why=why)
        return None

    def has_begun(self) -> bool:
        """An offer of it waits for its trial or for the person."""
        return any(one["candidate"]["status"] != "undecided" for one in self._candidates())

    def _is_put_away(self) -> bool:
        cursor = None
        while True:
            page = self._system.call("store.list_organs", {"limit": 200, "cursor": cursor})
            if self._artifact_id in (*page["items"], *page["disabled"]):
                return True
            cursor = page["next_cursor"]
            if cursor is None:
                return False

    def grow(self) -> Outcome:
        choice = least_kind(SCHEDULE)
        assert choice is not None and not choice.refused
        if (made := self._made_before()) is not None:
            return made
        part = Part(self._artifact_id, ARTIFACT_OF[choice.kind], VERSION, None, {})
        provider = self._proposer.provider_of(self._case)
        self._proposer.tidy()
        with Trial(
            self._system, self._home, self._clock, self._case, part, provider, self._candidates
        ) as trial:
            try:
                trial.begin(self._proposer.comparison_for(self._case, FIX, NOTHING))
                candidate = self._proposed(part, trial)
            except Refused as refused:
                if refused.kernel == "ERR_COOLDOWN":
                    return self._none("cooldown", job_words.COOLDOWN)
                why = none_for(self._case, refused.code, refused.why).reason
                return NoGrowth(refused.code, why[0].lower() + why[1:])
            except KernelError as problem:
                if problem.retry != "never":
                    raise
                self._over(trial.asks, problem.code)
                return self._none(problem.code, job_words.REFUSED, why=problem.message)
            except EvolveFailure as problem:
                self._over(trial.asks, problem.code)
                raise
        return self._checked(candidate, trial.asks)

    def _proposed(self, part: Part, trial: Trial) -> Json:
        routine, work, language = self._routine, self._work, self._case.language or "en"
        text = priced_text(texts_for(routine, work, language))
        tokens = int(self._system.call("tokenizer.count", {"text": text})["upper_bound"])
        files = files_for(routine, work, part.artifact_id, language, self._clock.now(), tokens)
        draft = Draft(part, files, self._what(language))
        stage(self._system, self._home, draft, self._case.case_id)
        cost = self._proposer.expected_for(self._case, FIX)
        weakness = self._say(job_words.WEAKNESS, times=len(routine.occasions), days=routine.days)
        # The program is ours, and the words are those of the person: no model has written any.
        propose(self._system, self._case, draft, trial, [], cost, weakness=weakness)
        return {
            "candidate_id": trial.candidate_id,
            "artifact_id": part.artifact_id,
            "candidate_sha256": draft.sha256,
        }

    def _what(self, language: str) -> str:
        """All that the person has to know before the yes, with our words first."""
        routine, work = self._routine, self._work
        return self._say(
            job_words.WHAT,
            days=job_words.days_of(routine.weekdays, language),
            at=f"{routine.at:%H:%M}",
            zone=routine.zone,
            may=say(job_words.MAY[work.mode], language),
            goal=_short(work.goal),
        )


def offer_id_of(case: Case) -> str:
    return f"automation-grow-{hashlib.sha256(case.case_id.encode()).hexdigest()[:10]}"


__all__ = ["Unfit", "Work", "files_for", "grow_job", "next_after", "offer_id_of", "work_of"]
