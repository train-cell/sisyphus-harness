"""A tool pack that a person brings (plan §12, addition, §10.3, §16.4): the same way to the gate as
one that the harness has grown.

The yes of the person is for the rights, and it proves nothing. Whether the pack helps shows a
trial, and a trial needs money for all of it before it begins. So the money is set aside here,
together with the proposal, and the night proves it then like every other change, or the person
begins it (`night --candidate`). A pack that no trial could show anything of gets no money: its
examples are its own cases (`prove.ability`), and there have to be enough of them. For a newer
version of a pack that is in use the person names cases that go wrong now and right with it.

Every name comes from the plugin, so after a stop the same call goes on where it was.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Final

from harness_eval.gate.policy import load as load_policy
from harness_eval.gate.size import attempts_of
from harness_eval.gate.trial import FIX
from harness_memory.distill.place import keep
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import NOTHING, Amount, number_of
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.proposing import propose
from harness_evolve.observe.cases import GROW, Case
from harness_evolve.observe.diagnose import CAPABILITY_GAP
from harness_evolve.observe.examples import ENGLISH, GREEK
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import Part, digest_of
from harness_evolve.propose.proposal import Proposer, none_for
from harness_evolve.propose.runs import NOBODY, ON_TRIAL, asks_for, make_room, tidy
from harness_evolve.propose.trial import Refused, Trial, days_of
from harness_evolve.prove.ability import (
    CASES,
    EXAMPLES,
    TOOLS,
    fixed_place,
    task_ids,
    with_cases,
)
from harness_evolve.suites import protected_in, tasks_in
from harness_evolve.switches import PROPOSE, is_on

BROUGHT: Final = "brought"
NO_MONEY: Final = "nothing was set aside for its trial"
WRONG: Final = "ERR_BROUGHT"
LONGEST_REASON: Final = 1000
# How a refusal of the engine is called where the command ends with a code. The kernel has its own.
CODES: Final = {"queued": "ERR_BUDGET", "busy": "ERR_CANDIDATE_OPEN"}


@dataclass(frozen=True, slots=True)
class Brought:
    """What a person brings. The files lie in the home below `candidates`, in a folder of whoever
    calls, and they become the version that the manifest describes."""

    candidate: str
    # As the store takes it.
    manifest: Json
    case_id: str
    language: str
    # Whom the night asks, and the most that a million tokens cost there. None: no model is set up.
    provider_id: str | None
    usd_per_mtok: float
    # What the person reads about the change: from where it comes, and what it may do.
    weakness: str
    change: str
    # The version in use, when this one comes in its place, and the cases that it puts right.
    live: str | None = None
    fixed: tuple[Json, ...] = ()

    @property
    def artifact_id(self) -> str:
        return str(self.manifest["artifact_id"])

    @property
    def sha256(self) -> str:
        return str(self.manifest["sha256"])

    @property
    def case(self) -> Case:
        """What the person wants is the task that is put right, as with a wish (`grow`)."""
        return Case(
            case_id=self.case_id,
            kind=BROUGHT,
            cause=CAPABILITY_GAP,
            at=None,
            model_id=None,
            project_type=None,
            language=self.language,
            next_step=GROW,
            occasions=(),
            independent=1,
            of_tasks=0,
            slowed=0,
        )


def brought_in(place: Path) -> Brought:
    try:
        told = json.loads(place.read_text(encoding="utf-8"))
        price = float(told["usd_per_mtok"])
        if not (math.isfinite(price) and price >= 0) or told["language"] not in (ENGLISH, GREEK):
            raise ValueError("a price or a language that is none")
        texts = {name: str(told[name]) for name in ("candidate", "case_id", "weakness", "change")}
        provider, live = told["provider_id"], told.get("live")
        fixed = [_case_in(number, one) for number, one in enumerate(told.get("fixed", []), 1)]
        if (live is None) != (not fixed):
            raise ValueError("cases that are put right belong to a version in use, and only to one")
        return Brought(
            manifest=dict(told["manifest"]),
            language=told["language"],
            provider_id=None if provider is None else str(provider),
            usd_per_mtok=price,
            live=None if live is None else str(live),
            fixed=tuple(fixed),
            **texts,
        )
    except (OSError, ValueError, KeyError, TypeError) as problem:
        raise EvolveFailure(WRONG, f"{place} does not say what is brought: {problem}") from None


def _case_in(number: int, one: Json) -> Json:
    """As a case of the pack itself: what is asked, and the right answer."""
    return {"case_id": f"fixed-{number}", "input": one["input"], "answer": one["answer"]}


class Bringer:
    """One plugin of a person, on its way to the gate."""

    def __init__(
        self, system: KernelClient, app_home: Path, clock: Clock, brought: Brought
    ) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock
        self._brought = brought
        self._case = brought.case
        self._proposer = Proposer(system, app_home, clock)
        self._files = _files_in(app_home / "candidates" / brought.candidate, brought.manifest)

    # ---------- before the person is asked ----------

    def look(self) -> Json:
        """Whether a trial can show anything of it, and the most that the whole trial may use.
        Nothing is written down."""
        examples, whole = len(self._examples), self._whole
        return {
            "examples": examples,
            "needed": EXAMPLES,
            "can_be_tried": examples >= EXAMPLES,
            "attempts": attempts_of(load_policy(), FIX, tasks_in(), protected_in()),
            "tokens": number_of(whole.tokens),
            "usd": number_of(whole.dollars),
            "days": days_of(self._system, self._brought.provider_id or NOBODY),
        }

    @property
    def _examples(self) -> list[tuple[str, Json]]:
        return task_ids(self._case.case_id, with_cases(self._files, self._cases))

    @property
    def _cases(self) -> list[Json]:
        """What the trial can show: the cases that an update puts right, or the own ones of a new
        pack. A call of a tool that the pack has not shows nothing."""
        if TOOLS not in self._files or CASES not in self._files:
            return []
        names = {one["name"] for one in json.loads(self._files[TOOLS])}
        own = json.loads(self._files[CASES])["positive"]
        return [
            one
            for one in self._brought.fixed or own
            if isinstance(one["input"], dict) and one["input"].get("tool") in names
        ]

    @property
    def _whole(self) -> Amount:
        """The whole comparison. What it costs at most is known, because the person has said what a
        million tokens cost."""
        whole = self._proposer.comparison_for(self._case, FIX, NOTHING)
        tokens = int(number_of(whole.tokens) or 0)
        return Amount.of(tokens * self._brought.usd_per_mtok / 1e6, tokens, 0.0)

    # ---------- after the yes ----------

    def bring(self) -> Json:
        """The proposal with its money, and what the kit has found. `code` says who has refused."""
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nobody would try it")
        if len(self._examples) < EXAMPLES:
            raise EvolveFailure("ERR_NO_EXAMPLES", f"its cases show less than {EXAMPLES} tasks")
        self._proposer.tidy()
        if (name := self._made_before()) is not None:
            return self._checked(name)
        part = Part(
            self._brought.artifact_id,
            str(self._brought.manifest["kind"]),
            str(self._brought.manifest["version"]),
            self._brought.live,
            {},
        )
        provider = self._brought.provider_id or NOBODY
        with Trial(
            self._system, self._home, self._clock, self._case, part, provider, self._candidates
        ) as trial:
            try:
                trial.begin(self._whole)
                self._propose(trial, part)
            except Refused as refused:
                why = none_for(self._case, refused.code, refused.why).reason
                return _no(refused.kernel or CODES.get(refused.code, "ERR_NO_TRIAL"), why)
            except KernelError as problem:
                if problem.retry != "never":
                    # The kernel can do it later, and the same call goes on.
                    raise
                if trial.asks:
                    trial.end(problem.code)
                return _no(problem.code, f"{problem.code}: {problem.message}")
        return self._checked(trial.candidate_id)

    def _candidates(self) -> list[Json]:
        return list(self._proposer.candidates_of(self._brought.artifact_id))

    def _made_before(self) -> str | None:
        """The same version, proposed by a call that was stopped. One that nobody has set money
        aside for makes room: without it nobody could ever try it."""
        for one in self._candidates():
            candidate = one["candidate"]
            name = str(candidate["candidate_id"])
            is_same = candidate["candidate_sha256"] == self._brought.sha256
            if not is_same or candidate["status"] not in ON_TRIAL:
                continue
            if asks_for(self._system, name) is not None:
                return name
            make_room(self._system, name, NO_MONEY)
        return None

    def _propose(self, trial: Trial, part: Part) -> None:
        """Only now it comes into the store, so a refusal of the limits leaves nothing there."""
        given = self._brought
        wish: Json = {"candidate": given.candidate, "manifest": given.manifest}
        self._system.call("store.stage_candidate", wish)
        if given.fixed:
            place = fixed_place(self._home, given.case_id, given.sha256)
            place.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            keep(place, self._cases)
        draft = Draft(part, self._files, given.change)
        cost = self._proposer.expected_for(self._case, FIX)
        cost = replace(cost, dollars=self._whole.dollars)
        what = (self._system, self._case, draft, trial)
        propose(*what, [], cost, weakness=given.weakness, shown=self._examples)

    def _checked(self, candidate_id: str) -> Json:
        """The kernel starts the kit itself and keeps what it has found, for the gate."""
        wish: Json = {"candidate_id": candidate_id}
        receipt: Json = self._system.call("promotion.check_part", wish)
        if receipt["passed"]:
            return {"candidate_id": candidate_id, "passed": True, "code": None, "reasons": []}
        reasons = [json.dumps(one, ensure_ascii=False) for one in receipt["failed"]]
        why = "; ".join(reasons)[:LONGEST_REASON] or "the kit does not pass it"
        wish |= {"command_id": f"{candidate_id}.kit", "reason": why}
        self._system.call("promotion.reject", wish)
        # Its money goes back.
        tidy(self._system, self._home, self._clock, self._candidates)
        return {"candidate_id": candidate_id, "passed": False, "code": None, "reasons": reasons}


def _no(code: str, why: str) -> Json:
    return {"candidate_id": None, "passed": False, "code": code, "reasons": [why]}


def _files_in(folder: Path, manifest: Json) -> Mapping[str, bytes]:
    """The files as the manifest lists them. The store looks again when it takes them."""
    try:
        files = {one["path"]: (folder / one["path"]).read_bytes() for one in manifest["files"]}
        is_same = digest_of(files) == manifest["sha256"]
    except (OSError, KeyError, TypeError) as problem:
        raise EvolveFailure(WRONG, f"the files of the plugin cannot be read: {problem}") from None
    if not is_same:
        raise EvolveFailure(WRONG, "the files of the plugin are not those of its manifest")
    return files
