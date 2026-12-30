"""What the engine does next by itself (plan §10.1, H10). One call carries one candidate as far as
it goes, and the choice is made here and not by the program that starts it:

1. a proof that was stopped goes on;
2. else a proposal that waits is proven, the oldest first, also one that a lesson has made;
3. else the first case of the ranking for which a change is known is shown once more, a change for
   it is proposed, and it is proven.

A night brings one new candidate at most, and the limits of §10.6 are the kernel's. Nothing comes
into use here: what the gate has accepted waits for the yes of the owner, or begins its way when the
owner has allowed that.
"""

from __future__ import annotations

import json
import math
import signal
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import JOURNAL, Journal
from harness_eval.gate.policy import load as load_policy
from harness_eval.gate.trial import version_of
from harness_memory.distill.place import keep
from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock, utc_text
from harness_evolve.economics.used import OPEN, Used, folder_for, used_by, used_in
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.kept import reader_of
from harness_evolve.night import words
from harness_evolve.night.book import FAILED, FOLDER, PROVE, SHOW, Book, last_nights
from harness_evolve.night.book import PROPOSE as PROPOSED
from harness_evolve.night.hands import NO_HANDS, Hand, Hands
from harness_evolve.night.words import Said, said
from harness_evolve.observe import Case, open_cases, reproduce
from harness_evolve.observe.cases import CHANGE, MEASURE
from harness_evolve.observe.record import Json
from harness_evolve.propose import NoProposal, Proposer, Worth, rank
from harness_evolve.propose.part import listed, of_model
from harness_evolve.propose.runs import (
    GONE,
    OF_A_LESSON,
    ON_TRIAL,
    asks_for,
    is_late,
    is_taught,
    run_of,
    works_of,
)
from harness_evolve.propose.words import REASONS
from harness_evolve.prove import CommandCritic, Prover, Tasks
from harness_evolve.prove.arm import FILE as ARMS
from harness_evolve.prove.arm import PLACE, Places, below_all
from harness_evolve.prove.prover import CRITIC_STARTS, NO_CRITIC, OWNER_REVIEW
from harness_evolve.prove.tasks import GENERATOR
from harness_evolve.rollout import Way
from harness_evolve.switches import (
    FILTERS,
    GROWN_TOOLS,
    PROPOSE,
    TOOL_SHELF,
    is_on,
    is_on_for_any,
    number_of,
)

# What an owner allows the night to spend on a model that costs money or works on another computer.
# The kernel lets nobody else set a switch with this beginning.
DOLLARS: Final = "trust.night_dollars"
BUDGET_DAYS: Final = 30
# The arena stops an attempt when the disk is almost full. A night should not come so far.
LEAST_FREE: Final = 5_000_000_000
# What of the computer stops work that goes on. Its load and its graphics processor do not: the
# model that answers is what keeps them busy.
STOPS_WORK: Final = frozenset(
    {"foreground", "memory", "memory_unknown", "battery", "battery_unknown", "heat"}
)
# So long the engine waits for the load that its own examples have made, before it asks for a trial.
CALM_S: Final = 300.0
LOOK_S: Final = 2.0
PAUSED: Final = "ERR_PAUSED"
STOPPED: Final = "ERR_RUN_STOPPED"
# In the folder of a trial: the critic that the night has asked, so that nobody hears the same
# question again each night.
ASKED: Final = "night-critic.json"
# So many attempts in a row without an answer of the model, and how the arena writes down each of
# them: our own program ends with 6 then (`packages/cli/src/exit.ts`, plan H12).
UNSERVED: Final = 3
NO_ANSWER: Final = "ERR_EXIT: exit code 6"
# As the store knows a tool pack and a job on offer, and what has to be on before a run has the
# tools of one: those of packs, and the shelf on which the model finds them.
WITH_TOOLS: Final = frozenset({"mcp_policy", "cron_blueprint"})
TOOLS_NEED: Final = (GROWN_TOOLS, TOOL_SHELF)
# After these answers of the engine no other case gets a trial tonight either.
NOT_TONIGHT: Final = frozenset({"off", "rests", "queued"})


@dataclass(frozen=True, slots=True)
class Task:
    """What could be done next: a candidate with its proof, or a case with its worth."""

    candidate: Json | None = None
    case: Case | None = None
    worth: Worth | None = None

    @property
    def what(self) -> tuple[str, str]:
        if self.candidate is not None:
            part = self.candidate["artifact_id"]
            return f"the proof of a change of {part}", f"η απόδειξη μιας αλλαγής στο {part}"
        assert self.case is not None
        return f"a weakness ({self.case.cause})", f"μια αδυναμία ({self.case.cause})"


class Night:
    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        night: str,
        hands: Hands = NO_HANDS,
        *,
        tasks: Tasks | None = None,
        generator: Path = GENERATOR,
        least_free: int = LEAST_FREE,
        only: str | None = None,
        progress: Callable[[int], None] | None = None,
    ) -> None:
        """`hands`: with what to work. `tasks`: other ones than those of this program. `only`: a
        person wants the trial of this candidate now, and nothing else is begun. `progress` hears
        how many attempts of it have been made."""
        self._system = system
        self._home = app_home
        self._clock = clock
        self._hands = hands
        self._tasks = tasks
        self._generator = generator
        self._least_free = least_free
        self._night = night
        self._book = Book(app_home, clock, night)
        self._proposer = Proposer(system, app_home, clock)
        self._paused = ""
        # So many steps this night had before somebody went on with it, and what the owner allowed
        # when the work began.
        self._before = len(self._book.steps)
        self._allowed = 0.0
        self._has_tried = False
        self._only = only
        self._progress = progress

    # ---------- what there is to do ----------

    def look(self) -> Json:
        """Whether there is anything to do, before anybody looks for a model. It asks none."""
        with self._alone():
            return self._look()

    def go(self) -> Json:
        """Does it, and says what came of it."""
        with self._alone():
            return self._go()

    @contextmanager
    def _alone(self) -> Iterator[None]:
        """One night at a time in a home. Two of them would bring two new changes, slow each other
        down and write over the record of each other. The lock has a connection of its own: the
        kernel wants all locks of one connection in one order, and a trial takes others later. It
        is open again when that connection ends, however this program ends."""
        lock: Json = {"locks": [{"kind": "resource", "name": "the night"}], "owner": "evolve"}
        with KernelClient.connect(self._home, "system") as keeper:
            try:
                keeper.call("guards.acquire_lock", lock)
            except KernelError as problem:
                if problem.code != "ERR_LOCKED":
                    raise
                raise EvolveFailure(PAUSED, "another night works in this home") from None
            # Whoever worked here until now has written more into it.
            self._book = Book(self._home, self._clock, self._night)
            self._before = len(self._book.steps)
            yield

    def _ends(self, why: Said) -> Json:
        """Why nothing (more) is done. When this night has brought a change to its end already and
        nothing came after it, its record keeps what has become of that change: it can wait for the
        yes of the person, and this is where they read it."""
        if len(self._book.steps) > self._before or not self._has_ended_one:
            return self._book.end(words.after_others(why) if self._book.steps else why)
        if self._book.told["ended_utc"] is None:
            # Whoever worked here was killed between the word of the gate and its sentence.
            self._book.end(self._said_again() or words.after_others(why))
        return {**self._book.told, "code": why.code, "said": why.text}

    def _said_again(self) -> Said | None:
        """None: the kernel has no such change any more, as after the way back to an older state."""
        [*_, last] = [one for one in self._book.steps if one["what"] == PROVE]
        name = last["about"]
        known = self._proposer.candidates_of()
        proposal = next((one for one in known if one["candidate"]["candidate_id"] == name), None)
        if proposal is None:
            return None
        decision = self._system.call("promotion.decision", {"candidate_id": name})
        found = {"decision": decision, "proposal": proposal}
        return self._said_of(found, name, proposal["candidate"]["artifact_id"])

    def _look(self) -> Json:
        if (why := self._closed()) is not None:
            return self._ends(why)
        left: list[Said] = []
        task = next(self._to_do(left), None)
        if task is None:
            return self._ends(self._nothing(left))
        found = said(words.READY, what=task.what)
        return {"code": found.code, "said": found.text}

    def _go(self) -> Json:
        if (why := self._closed() or self._missing()) is not None:
            return self._ends(why)
        # What nobody could try in its time makes room, before anything takes its turn.
        self._proposer.tidy()
        left: list[Said] = []
        failed: EvolveFailure | None = None
        for task in self._to_do(left):
            if self._closed() is not None:
                break
            hand = self._hand_for(task)
            if hand is None:
                left.append(self._without(task))
                continue
            if task.candidate is not None:
                part, judge = task.candidate["artifact_id"], hand.judge.model
                hand = self._judged(hand, task.candidate)
                if hand is None:
                    left.append(said(words.WORDS_STAY, part=part, model=judge))
                    continue
            if (why := self._too_dear(task, hand) or self._lacks_tools(task, hand)) is not None:
                left.append(why)
                continue
            if hand.is_away():
                left.append(said(words.NO_ANSWER, model=hand.model))
                continue
            candidate = task.candidate or self._proposed(task, hand, left)
            if candidate is not None and task.case is not None:
                # What the examples have cost is gone, and the kernel has said what the rest is.
                if (why := self._too_dear(Task(candidate=candidate), hand)) is not None:
                    left.append(why)
                    break
            if candidate is not None:
                try:
                    return self._book.end(self._proven(candidate, hand))
                except EvolveFailure as problem:
                    if problem.code == PAUSED:
                        raise
                    # One that nobody can go on with keeps the others back for no night.
                    failed = failed or problem
                except KernelError as problem:
                    if problem.code != "ERR_LOCKED":
                        raise
                    # A person proves it by hand now. Another proof beside it would slow both down.
                    return self._book.end(said(words.WAITS, part=candidate["artifact_id"]))
            if self._is_over or (candidate is not None and task.case is not None):
                break
        # The owner can have said no in the middle. That is no fault, and nothing else is begun.
        if (why := self._closed()) is not None:
            return self._ends(why)
        if failed is not None:
            raise failed
        return self._ends(self._nothing(left))

    def _to_do(self, left: list[Said]) -> Iterator[Task]:
        """In the order of their turn. Each is worked out when the one before it came to nothing."""
        if self._brake() is not None:
            # After too many failures in a row nothing goes on until the owner has looked.
            return
        if self._only is not None:
            # What the owner asks for is never paused by a month that did not pay (§10.5).
            yield from (Task(candidate=one) for one in self._open(left))
            return
        pause = self._pause_of_the_month()
        for one in self._open(left):
            if pause is None or self._is_wished(one, pause):
                yield Task(candidate=one)
        # Whoever goes on in the same night after an end begins nothing new.
        if self._has_ended_one or pause is not None:
            return
        # A weakness with a change on its way waits for the end of that change. A second one beside
        # it would be measured against the old version, and its examples paid each night.
        ways = {
            one["candidate"]["cluster_id"]: one["candidate"]
            for one in self._proposer.candidates_of()
            if one["candidate"]["status"] not in (*GONE, "promoted")
        }
        cases = open_cases(self._system, self._clock).cases
        ranked = rank([(case, self._proposer.worth_before(case)) for case in cases])
        for case, worth in ranked.cases:
            if case.next_step == MEASURE and is_on(self._system, FILTERS, str(case.model_id)):
                about = {"form": case.at, "model": case.model_id, "count": len(case.occasions)}
                left.append(said(words.FILTER_HIDES, **about))
            if not worth.goes or case.next_step != CHANGE:
                continue
            if (way := ways.get(case.case_id)) is not None:
                if way["status"] not in ON_TRIAL:
                    part, name = way["artifact_id"], way["candidate_id"]
                    left.append(said(words.ON_ITS_WAY, part=part, change=name))
                continue
            if self._proposer.knows_a_change(case):
                yield Task(case=case, worth=worth)

    @property
    def _has_ended_one(self) -> bool:
        return self._book.has_ended(PROVE)

    @property
    def _is_over(self) -> bool:
        """The kernel lets no other case have a trial tonight."""
        last = self._book.steps[-1] if self._book.steps else None
        return last is not None and last["what"] == PROPOSED and last["result"] in NOT_TONIGHT

    def _open(self, left: list[Said]) -> list[Json]:
        """The candidates that a proof can bring on: first the ones whose proof has begun."""
        begun: list[Json] = []
        fresh: list[Json] = []
        for one in self._proposer.candidates_of():
            candidate = one["candidate"]
            if self._only not in (None, candidate["candidate_id"]):
                continue
            # What a person has taught waits for that person, and what does not read for nobody.
            if candidate["status"] not in ON_TRIAL or "contract" not in one or is_taught(candidate):
                continue
            name = candidate["candidate_id"]
            decision = self._system.call("promotion.decision", {"candidate_id": name})
            if decision is not None and decision["decision"] == "accept":
                continue
            if candidate["cluster_id"].startswith(OF_A_LESSON):
                needed = load_policy().benefit.examples
                left.append(said(words.NO_EXAMPLES, part=candidate["artifact_id"], needed=needed))
                continue
            if (why := self._cannot_begin(candidate)) is not None:
                left.append(why)
                continue
            if self._waits_for_somebody(candidate, decision):
                left.append(said(words.WAITS, part=candidate["artifact_id"]))
                continue
            (begun if used_by(self._home, name).attempts else fresh).append(candidate)
        # The kernel names the newest first.
        return [*reversed(begun), *reversed(fresh)]

    def _cannot_begin(self, candidate: Json) -> Said | None:
        """What a proof needs before its first attempt. Without it the prover would only end with an
        error, each night again, and keep the others back."""
        name, part = candidate["candidate_id"], candidate["artifact_id"]
        asks = asks_for(self._system, name)
        if asks is None:
            return said(words.NOT_PAID, part=part, change=name)
        if is_late(self._system, self._clock, asks):
            return said(words.TOO_LATE, part=part, change=name)
        if candidate.get("artifact_type") in WITH_TOOLS:
            for flag in TOOLS_NEED:
                if not is_on_for_any(self._system, flag):
                    return said(words.TOOLS_OFF, part=part, flag=flag)
        return None

    def _waits_for_somebody(self, candidate: Json, decision: Json | None) -> bool:
        """The same critic was asked already, and its yes was not enough."""
        if decision is None:
            return False
        still = {one["check"]: one["code"] for one in decision["checks"] if one["state"] == "open"}
        if still.get("critic") not in (NO_CRITIC, OWNER_REVIEW):
            return False
        folder = folder_for(self._home, candidate["candidate_id"])
        asked = _read(folder / ASKED) if folder is not None else None
        judged = (self._judged(one, candidate) for one in self._hands.all)
        return asked is not None and asked in {one.judge.model for one in judged if one}

    # ---------- what has to be there ----------

    def _closed(self) -> Said | None:
        switches = self._system.call("guards.killswitch_status", {})
        is_open = switches["evolution_enabled"] or switches["growth_enabled"]
        if is_open and is_on(self._system, PROPOSE):
            return None
        return said(words.SWITCHED_OFF if self._book.steps else words.OFF)

    def _missing(self) -> Said | None:
        """Asked before anything begins, the cheap things first."""
        if not self._generator.is_file():
            return said(words.NO_TASKS)
        free = self._system.call("kernel.resource_status", {})["free_bytes"]
        if free is not None and free < self._least_free:
            text = f"{free / 1e9:.1f}"
            return said(words.NO_ROOM, free=text, needed=f"{self._least_free / 1e9:.0f}")
        if self._hands.all:
            return None
        code, model, why = next(iter(self._hands.without), (words.NO_MODEL, "", ""))
        return said(code, model=model, why=why)

    def _brake(self) -> Said | None:
        """The kernel stops new trials and new versions by it, and no proof that has its money. A
        proof that nobody may follow would only spend."""
        holds = self._system.call("ability.brake", {})["everybody"]["holds"]
        return said(words.BRAKE) if holds else None

    def _pause_of_the_month(self) -> Json | None:
        """The kernel begins the pause when somebody asks for a trial, and before that a night would
        pay for examples or go on with a proof. So a month that did not pay counts here at once."""
        accounts = self._system.call("promotion.accounts", {"limit": 1})
        now = utc_text(self._clock.now())
        if accounts["pause"] is None and (accounts["judged_from"] or "~") <= now:
            months = (accounts["last_30_days"], accounts["since_last_costs"])
            if any(month is not None and month["result"] < 0 for month in months):
                return {"began_at": now}
        found: Json | None = accounts["pause"]
        return found

    def _is_wished(self, candidate: Json, pause: Json) -> bool:
        """In the pause the kernel lets a trial begin only when the owner has asked for its case. So
        a proposal that is newer than the pause has that word, and an older one waits."""
        asks = asks_for(self._system, candidate["candidate_id"])
        run = None if asks is None else run_of(self._system, asks)
        began = pause["began_at"]
        return run is not None and began is not None and run["created_at"] >= began

    def _nothing(self, left: list[Said]) -> Said:
        """Why nothing (more) was done, the first reason that a person can use."""
        if self._only is not None:
            if (why := self._brake()) is not None:
                return why
            return left[0] if left else said(words.NOT_WAITING, change=self._only)
        if self._has_ended_one:
            return said(words.ONE_A_NIGHT)
        if (why := self._brake()) is not None:
            return why
        if self._pause_of_the_month() is not None:
            return said(words.MONTH)
        if not left:
            return said(words.NO_CASE)
        first = left[0]
        if len(left) == 1:
            return first
        pair = (first.text["en"], first.text["el"])
        return said(words.NOTHING_CAME, count=len(left), why=pair)

    # ---------- with what ----------

    def _hand_for(self, task: Task) -> Hand | None:
        if task.case is not None:
            return self._hands.of_case(task.case.model_id, self._proposer.provider_of(task.case))
        assert task.candidate is not None
        folder = folder_for(self._home, task.candidate["candidate_id"])
        arms = _read(folder / ARMS) if folder is not None else None
        if arms:
            # A proof goes on with the model with which it has begun.
            return next((one for one in self._hands.all if one.model == arms[0]["model_id"]), None)
        return self._hands.of_part(task.candidate["artifact_id"])

    def _judged(self, hand: Hand, candidate: Json) -> Hand | None:
        """With the first critic who may read this change. The command of the critic looks once more
        before it sends anything, and that would be after all the attempts."""
        may = reader_of(self._system, self._home, candidate)
        for judge in (hand.judge, *hand.others):
            if judge.is_here or may(judge.model.partition("/")[0]):
                return replace(hand, judge=judge)
        return None

    def _without(self, task: Task) -> Said:
        """Why the model of this task is not among those of the night."""
        if task.case is not None:
            case = task.case
            model = f"{self._proposer.provider_of(case)}/{case.model_id}"
        else:
            assert task.candidate is not None
            model = self._model_of(task.candidate)
        known = {
            name: (code, why)
            for code, full, why in self._hands.without
            for name in (full, of_model(full.partition("/")[2]))
        }
        if model not in known:
            return said(words.OTHER_MODEL, model=model)
        code, why = known[model]
        return said(code, model=model, why=why)

    def _lacks_tools(self, task: Task, hand: Hand) -> Said | None:
        """The attempts work with the switches that the person has on for this model. With these off
        no run has the tools of any pack, so a trial would find that the pack does nothing."""
        if task.candidate is None or task.candidate.get("artifact_type") not in WITH_TOOLS:
            return None
        off = (flag for flag in TOOLS_NEED if not is_on(self._system, flag, hand.model_id))
        flag = next(off, None)
        part = task.candidate["artifact_id"]
        return None if flag is None else said(words.TOOLS_OFF, part=part, flag=flag)

    def _model_of(self, candidate: Json) -> str:
        """As the trial has it, or as the name of the part has it."""
        folder = folder_for(self._home, candidate["candidate_id"])
        arms = _read(folder / ARMS) if folder is not None else None
        part = str(candidate["artifact_id"])
        return str(arms[0]["model_id"]) if arms else part.partition(".for-")[2] or part

    def _too_dear(self, task: Task, hand: Hand) -> Said | None:
        """A model that is paid or not on this computer needs a yes of its own with an amount, and
        the whole trial has to fit into it, with all that its critic may cost."""
        if hand.is_free:
            return None
        allowed = number_of(self._system, DOLLARS)
        if not allowed > 0:
            model = hand.judge.model if hand.is_local else hand.model
            return said(words.NOT_LOCAL, model=model)
        cost: float | None
        if task.case is not None:
            most = self._proposer.whole_of(task.case).dollars
            cost = None if most is None else float(most.number)
            name = None
        else:
            assert task.candidate is not None
            name = str(task.candidate["candidate_id"])
            cost = self._most_of(name)
        spent = self._spent(name)
        if isinstance(spent, Said):
            return spent
        left = allowed - spent
        # The estimate comes from the runs in which the weakness was seen. When a model that costs
        # money has cost nothing there, or has no price now, nobody has counted, and 0 fits always.
        if hand.is_local:
            cost = 0.0
        elif hand.prices is None or not cost:
            cost = None
        if cost is not None:
            cost += CRITIC_STARTS * (hand.judge.most or 0.0)
        if cost is not None and cost <= left:
            self._allowed = allowed
            return None
        shown = ("nobody knows how many", "άγνωστο πόσα") if cost is None else f"{cost:.2f}"
        return said(words.TOO_DEAR, cost=shown, left=f"{max(0.0, left):.2f}")

    def _most_of(self, candidate_id: str) -> float | None:
        """The dollars that the kernel has set aside for the whole trial of this candidate."""
        asks = asks_for(self._system, candidate_id)
        works = None if asks is None else run_of(self._system, works_of(asks))
        found: float | None = (
            None if works is None else works["contract"]["caps"].get("max_cost_usd")
        )
        return found

    def _spent(self, but: str | None = None) -> float | Said:
        """What the nights of the last month have spent on everything `but` this candidate, whose
        whole trial is counted by itself. The critic is in no such trial, so its questions count
        for this one too. An attempt that was cut off has a cost that nobody knows.
        Then the trial counts with all that was set aside for it, and where nothing was, or when a
        night does not read, nothing that costs money begins."""
        spent: dict[str, float] = defaultdict(float)
        most: dict[str, float] = {}
        critics = 0.0
        for day, night in last_nights(self._home, self._clock, BUDGET_DAYS).items():
            if night is None:
                return said(words.NOT_READ, file=f"{FOLDER}/{day}.json")
            for step in night["steps"]:
                critics += step.get("critic_most_usd") or 0.0
                if not step.get("is_paid") or step["about"] == but:
                    continue
                if step["cost_usd"] is not None:
                    spent[step["about"]] += step["cost_usd"]
                elif step.get("most_usd") is not None:
                    most[step["about"]] = step["most_usd"]
                else:
                    return said(words.NOT_COUNTED, file=f"{FOLDER}/{day}.json")
        return math.fsum([critics, *(spent | most).values()])

    # ---------- the steps ----------

    def _proposed(self, task: Task, hand: Hand, left: list[Said]) -> Json | None:
        """Shows the weakness once more, and proposes one change for it."""
        case = task.case
        assert case is not None
        # What showing the weakness may cost is written down before it begins: a night that is cut
        # in the middle has an amount then, and not an unknown one that stops all paid work.
        most = None if hand.is_local else self._proposer.whole_of(case).dollars
        about = {
            "cause": case.cause,
            "model": hand.model,
            "is_paid": not hand.is_local,
            "most_usd": None if most is None else float(most.number),
        }
        cases = self._home / "evals" / "cases" / case.case_id
        before = _of_the_tries(cases)
        with self._book.step(SHOW, case.case_id, **about) as step:
            try:
                with self._watched(hand), self._as_it_is(hand) as arm:
                    shown = reproduce(
                        self._system, self._home, case, arm,
                        allow_live=not hand.is_local, prices=hand.prices,
                    )  # fmt: skip
            finally:
                step |= _less(_of_the_tries(cases), before)
            step["result"] = "shown" if shown.is_reproduced else "not_shown"
            step["why"] = shown.why_not
        if shown.is_reproduced:
            self._wait_for_calm()
        with self._book.step(PROPOSED, case.case_id) as step:
            made = self._proposer.propose(case, shown)
            if isinstance(made, NoProposal):
                step["result"] = made.code
                left.append(Said(made.code, _short(made.code)))
                return None
            step |= {"result": "proposed", "candidate_id": made.candidate_id}
            step["artifact_id"] = made.artifact_id
        found: Json = made.kept["candidate"]
        return found

    @contextmanager
    def _as_it_is(self, hand: Hand) -> Iterator[Json]:
        """The arm with every version that is in use now. A proof has two versions of one part for
        it, and here the question is how the harness of the person does without any change."""
        live = {name: sha256 for name, sha256 in listed(self._system) if sha256 is not None}
        label = canonical_sha256(live) if live else None
        folder = self._home / "evals" / "nights" / "in-use" / (label or "none")[:16]
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        # After a stop the examples go on only with the same command, so the names are kept.
        places, files = Places.of(folder), below_all(self._system, self._home, live)
        places.open(files, files)
        try:
            command = [str(word).replace(PLACE, places.old) for word in hand.arm["command"]]
            version = version_of(hand.arm["version"], label)
            yield {**hand.arm, "version": version, "command": command}
            places.check(files, files)
        finally:
            places.close()

    def _proven(self, candidate: Json, hand: Hand) -> Said:
        name, part = candidate["candidate_id"], candidate["artifact_id"]
        before = used_by(self._home, name)
        more = {
            **{"artifact_id": part, "model": hand.model, "critic": hand.judge.model},
            # Then nobody else reads the change, and the person should know it.
            **{"critic_is_another": hand.judge.model != hand.model, "attempts": None},
            "is_paid": not hand.is_local,
            "most_usd": None if hand.is_local else self._most_of(name),
        }
        critic = _Asked(self._home, hand, self._book)
        prover = Prover(
            self._system, self._home, self._clock, hand.tried, critic,
            tasks=self._tasks, prices=hand.price_table, pauses=lambda: self._pause(hand, name),
        )  # fmt: skip
        self._leave_another_program(prover, name, hand)
        with self._book.step(PROVE, name, **more) as step:
            try:
                with self._watched(hand):
                    found = prover.prove(name)
            except EvolveFailure as problem:
                if problem.code == STOPPED and self._paused:
                    raise EvolveFailure(PAUSED, self._paused) from None
                if problem.code != PAUSED and self._closed() is None:
                    step |= {"result": FAILED, "why": problem.code}
                raise
            finally:
                after = used_by(self._home, name)
                step |= _less(after, before)
                step["attempts"] = after.attempts - before.attempts
                self._book.leaves(
                    said(words.FAILED, part=part, why=step["why"])
                    if step["result"] == FAILED
                    else said(words.GOES_ON, part=part, used=self._used(name))
                )
            decision = found["decision"]
            step["result"] = "none" if decision is None else decision["decision"]
            step["why"] = _deciding(decision)
            step["critic_failed"] = found.get("critic")
        return self._said_of(found, name, part)

    def _used(self, name: str) -> tuple[str, str]:
        """What all nights together have used for this change, in the words of a person."""
        whole = used_by(self._home, name)
        nights = last_nights(self._home, self._clock, BUDGET_DAYS).values()
        steps = [
            step
            for night in nights
            if night is not None
            for step in night["steps"]
            if step["about"] == name
        ]
        dollars = whole.cost_usd
        if dollars is None:
            # Of an attempt that was cut off nobody knows it. More than was set aside it is not.
            dollars = next(
                (one["most_usd"] for one in reversed(steps) if one.get("most_usd")), None
            )
        if dollars is not None:
            dollars += math.fsum(one.get("critic_most_usd") or 0.0 for one in steps)
        return words.used(whole.attempts, whole.tokens, dollars)

    def _said_of(self, found: Json, name: str, part: str) -> Said:
        facts = {"part": part, "used": self._used(name), "change": name}
        decision, status = found["decision"], found["proposal"]["candidate"]["status"]
        why = _deciding(decision) or status
        if decision is not None and decision["decision"] == "accept":
            # The first step of its way: it asks the owner, or it is watched when the owner has
            # allowed that before. Nothing of it is in use after it.
            Way(self._system, self._home, self._clock).go()
            now = self._system.call("promotion.rollout", {"candidate_id": name})["status"]
            # One that the owner has allowed can be held back for a while, and still needs no yes.
            waits = now == "awaiting_approval" or decision["decides"] == "owner"
            return said(words.ACCEPTED if waits else words.BY_ITSELF, **facts)
        if decision is not None and decision["decision"] == "reject":
            return said(words.REJECTED, why=why, **facts)
        if status in ON_TRIAL:
            return said(words.WAITS, part=part)
        return said(words.UNDECIDED, why=why, **facts)

    def _leave_another_program(self, prover: Prover, candidate_id: str, hand: Hand) -> None:
        """A proof whose first attempts were made by another program than the one of now would
        compare two programs. Nobody is there at night to see it."""
        folder = folder_for(self._home, candidate_id)
        if folder is None or folder.name.startswith(OPEN):
            return
        begun = str((_read(folder / ARMS) or [{"version": ""}])[0]["version"]).partition("+")[0]
        if begun != hand.arm["version"]:
            prover.leave(candidate_id, "the harness is another one since the trial began")

    # ---------- a person goes first ----------

    def _pause(self, hand: Hand, candidate_id: str) -> str | None:
        """Asked before each attempt."""
        if self._progress is not None:
            self._progress(used_by(self._home, candidate_id).attempts)
        machine = self._system.call("kernel.resource_status", {})["machine"]
        found = sorted(STOPS_WORK.intersection(machine["background_waits_for"]))
        if found:
            self._paused = f"the work of the night waits: {', '.join(found)}"
        elif hand.is_away():
            self._paused = f"the work of the night waits: {hand.model} does not answer"
        elif not hand.is_free and number_of(self._system, DOLLARS) < self._allowed:
            self._paused = f"the work of the night waits: {DOLLARS} allows less than before"
        elif self._has_tried and _is_unserved(folder_for(self._home, candidate_id)):
            self._paused = f"the work of the night waits: {hand.model} answers only with errors"
        elif self._brake() is not None:
            self._paused = "the work of the night waits: too many changes have failed in a row"
        # A later look has to try one attempt to see whether the model answers again.
        self._has_tried = True
        return self._paused or None

    @contextmanager
    def _watched(self, hand: Hand) -> Iterator[None]:
        """In the middle of an attempt too. One whose model has gone would end with an error and
        count against the change, and one that we stop is made again. The stop is the one of a
        person at the keyboard, because the arena ends what it has started at that."""
        is_over = threading.Event()
        worker = threading.get_ident()

        def look() -> None:
            # Two looks in a row: a server that is only busy answers the second one.
            times = 0
            while times < 2 and not is_over.wait(LOOK_S):
                times = times + 1 if hand.is_away() else 0
            if times == 2 and not is_over.is_set():
                self._paused = f"the work of the night waits: {hand.model} does not answer"
                signal.pthread_kill(worker, signal.SIGINT)

        watch = threading.Thread(target=look, daemon=True)
        watch.start()
        try:
            yield
        except KeyboardInterrupt:
            if self._paused:
                raise EvolveFailure(PAUSED, self._paused) from None
            raise
        finally:
            is_over.set()

    def _wait_for_calm(self) -> None:
        """The kernel admits no trial on a busy computer, and the examples have made it busy."""
        until = time.monotonic() + CALM_S
        while True:
            machine = self._system.call("kernel.resource_status", {})["machine"]
            found = machine["background_waits_for"]
            if not found:
                return
            if STOPS_WORK.intersection(found) or time.monotonic() > until:
                raise EvolveFailure(PAUSED, f"the work of the night waits: {', '.join(found)}")
            time.sleep(LOOK_S)


class _Asked:
    """The critic of the night. It writes down who was asked, in the folder of the trial, and what
    that may have cost, in the record of the night."""

    def __init__(self, app_home: Path, hand: Hand, book: Book) -> None:
        self._home = app_home
        self._hand = hand
        self._book = book

    def look(self, candidate_id: str, experiment_id: str) -> str:
        if self._hand.judge.most is not None:
            self._book.counts_critic(self._hand.judge.most)
        why = CommandCritic([*self._hand.judge.command]).look(candidate_id, experiment_id)
        folder = folder_for(self._home, candidate_id)
        if not why and folder is not None:
            keep(folder / ASKED, self._hand.judge.model)
        return why


def _is_unserved(folder: Path | None) -> bool:
    """Whether the last attempts of a trial all ended because their model gave no answer. The arms
    take turns, so the old version is among them, and it is not the change that breaks them. What
    they have lost stays in the numbers, and the rest of the night is not lost too."""
    journals = [] if folder is None else [*folder.glob(f"*/{JOURNAL}")]
    last: list[Json] = []
    # Each suite of each stage has a journal of its own, so the last ones can stand in two of them.
    for place in sorted(journals, key=lambda place: place.stat().st_mtime_ns, reverse=True):
        journal = Journal(place.parent)
        try:
            journal.load()
        except ArenaError:
            # intentionally ignored: a journal that cannot be read is for the runner to say
            return False
        ends = [line for line in journal.lines if line["event"] == "end"]
        last = [*ends, *last][-UNSERVED:]
        if len(last) == UNSERVED:
            break
    return len(last) == UNSERVED and all(NO_ANSWER in line["incidents"] for line in last)


def _of_the_tries(folder: Path) -> Used:
    """What all tries of a case have used up to now."""
    found = [used_in(place) for place in sorted(folder.glob("try-*"))]
    tokens, costs = [one.tokens for one in found], [one.cost_usd for one in found]
    return Used(
        None if None in tokens else sum(one for one in tokens if one is not None),
        None if None in costs else sum(one for one in costs if one is not None),
        sum(one.attempts for one in found),
    )


def _less(after: Used, before: Used) -> Json:
    """What a step has used. When nobody knows one of the two, nobody knows this."""
    tokens = (after.tokens, before.tokens)
    costs = (after.cost_usd, before.cost_usd)
    return {
        "tokens": None if None in tokens else (tokens[0] or 0) - (tokens[1] or 0),
        "cost_usd": None if None in costs else (costs[0] or 0.0) - (costs[1] or 0.0),
    }


def _short(code: str) -> dict[str, str]:
    """Why a case gave no change, without the part that names only one of the two languages."""
    both = _OWN_WORDS.get(code) or REASONS[code]
    return {
        name: text.format(more="").rstrip(" :")
        for name, text in zip(("en", "el"), both, strict=True)
    }


# These sentences of the engine consist of what comes after them.
_OWN_WORDS: Final[Mapping[str, tuple[str, str]]] = {
    "waits": (
        "A change for a weakness would cost more than it saves.",
        "Μια αλλαγή για μια αδυναμία θα κόστιζε περισσότερα από όσα γλιτώνει.",
    ),
}


def _deciding(decision: Json | None) -> str | None:
    """The code of the check that has decided, or of the first one that is open."""
    if decision is None or decision["decision"] == "accept":
        return None
    wanted = "failed" if decision["decision"] == "reject" else "open"
    return next((str(one["code"]) for one in decision["checks"] if one["state"] == wanted), None)


def _read(place: Path) -> Any:
    try:
        return json.loads(place.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        # intentionally ignored: what is not there or damaged says nothing here, and the prover
        # reads the same files again and stops at what is wrong
        return None
