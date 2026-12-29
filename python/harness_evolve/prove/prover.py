"""The trial of one candidate, from its declaration to the last word of the gate (plan §10.1 steps 5
to 9, §11.3, §11.4, H11).

The cheap questions come first, and the first no ends it: the examples of the weakness, the open
suites, the critic, then the private tasks and at last the sealed ones. This side makes the runs and
says to the kernel which ones there are. Whether something has passed, the kernel says.

Every step has a name of its own, so after a stop the same call goes on where it was.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.drafts import Draft
from harness_eval.gate.errors import GateError
from harness_eval.gate.policy import Policy
from harness_eval.gate.policy import load as load_policy
from harness_eval.gate.run import TOO_DEAR, Ground, Subject, declare
from harness_eval.gate.size import Size, attempts_of, size_for
from harness_eval.gate.trial import (
    BASELINE,
    CANDIDATE,
    FIX,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    REPAIR,
    SEALED,
    Trial,
    read,
)
from harness_eval.gate.trial import FILE as DECLARATION
from harness_eval.stats import Metric
from harness_eval.usage import PriceTable
from harness_memory.distill.place import keep
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.used import OPEN, ROOM, Spending, folder_for
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.diagnose import unread_in
from harness_evolve.observe.examples import drafts_for
from harness_evolve.observe.record import Json
from harness_evolve.observe.reproduce import about_in
from harness_evolve.propose.part import built_in, version_files
from harness_evolve.propose.rank import CORRECTNESS, SAFETY
from harness_evolve.propose.runs import (
    GONE,
    LAST_STATES,
    asks_for,
    is_late,
    make_room,
    purse_of,
    run_of,
    set_aside,
    settle,
    works_of,
)
from harness_evolve.prove.ability import are_named_in, drafts_of, fixed_by, with_cases
from harness_evolve.prove.arm import FILE as ARMS_FILE
from harness_evolve.prove.arm import PLACES, Places, Tried, below
from harness_evolve.prove.critic import Critic, why_unread
from harness_evolve.prove.tasks import Tasks
from harness_evolve.prove.told import REGISTERED, Told
from harness_evolve.suites import protected_in, tasks_in
from harness_evolve.switches import PROPOSE, is_on

LOOK_OF: Final = {PRIVATE: "private_validation", SEALED: "sealed_confirmation"}
PAGE: Final = 100
# A critic that did not come to its end is asked once more.
CRITIC_STARTS: Final = 2
# What the kernel says when a look has to wait, or when there is none left.
NO_LOOK: Final = frozenset({"ERR_LOOK_TOO_EARLY", "ERR_BUDGET_EXHAUSTED"})
# A change has one trial for good, and the kernel knows another one than the folder that is here.
KNOWN: Final = "ERR_TRIAL_KNOWN"
# The runs of this trial cannot go on: the judge or the harness is another one by now, or somebody
# has changed what was written down.
OVER: Final = frozenset(
    {
        *("ERR_RUN_MISMATCH", "ERR_RUN_INVALID", "ERR_EVIDENCE_CHANGED"),
        *("ERR_JOURNAL_CHANGED", "ERR_JOURNAL_CORRUPT"),
    }
)
LONGEST_REASON: Final = 1000
NO_CRITIC: Final = "DEFER_CRITIC_MISSING"
OWNER_REVIEW: Final = "DEFER_OWNER_REVIEW"
NOT_NOW: Final = "DEFER_NOT_READABLE_NOW"
# A protected task was solved less often. Both versions do it once more, and never a third time.
SECOND_LOOK: Final = "DEFER_PROTECTED_AGAIN"
UNSEEN: Final = frozenset({"DEFER_PRIVATE_MISSING", "DEFER_SEALED_MISSING"})
# What is open as long as the critic and the unseen tasks have not had their turn.
WAIT_FOR_LATER: Final = UNSEEN | {NO_CRITIC, OWNER_REVIEW}


@dataclass(frozen=True)
class _Work:
    """One trial that is declared and registered."""

    candidate_id: str
    trial: Trial
    ground: Ground
    arms: list[Arm]
    places: Places
    old: Mapping[str, bytes]
    new: Mapping[str, bytes]

    @property
    def asked(self) -> Json:
        return {"candidate_id": self.candidate_id, "experiment_id": self.trial.experiment_id}


class Prover:
    """`critic` can be left out. Then the change waits for one, and no unseen task is used up.

    A trial that somebody has stopped goes on with the same call: after a kill, after Ctrl-C, or
    when the owner has switched changes on again."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        tried: Tried,
        critic: Critic | None = None,
        *,
        tasks: Tasks | None = None,
        prices: PriceTable | None = None,
        pauses: Callable[[], str | None] | None = None,
    ) -> None:
        """`pauses` is asked before each attempt too: why the work stops here for now."""
        self._system = system
        self._home = app_home
        self._clock = clock
        self._tried = tried
        self._critic = critic
        self._tasks = tasks or Tasks(app_home, load_policy())
        # The same rules say which tasks there are and how often each of them is done.
        self._policy: Policy = self._tasks.policy
        self._prices = prices
        self._pauses = pauses
        self._told = Told(system, clock)
        self._spending: Spending | None = None
        # Why the critic gave no answer, each reason once, since it has given one last.
        self._critic_failed: list[str] = []
        self._receipt: Json | None = None

    def prove(self, candidate_id: str) -> Json:
        """The last word of the gate with every check, and the candidate as it stands then. When it
        waits for a critic or for the owner, that is no last word, and the same call goes on.
        `critic` is there only when one was asked and gave no answer, and says why. When it was
        started twice, both reasons stand there: the second one can hide the first. `kit` is what
        the kit for plugins, or the judge of the program, has found in this call."""
        said = self._proved(candidate_id)
        return said if self._receipt is None else {**said, "kit": self._receipt}

    def _proved(self, candidate_id: str) -> Json:
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is tried")
        with self._alone(candidate_id):
            if (last := self._last_word(candidate_id)) is not None:
                return last
            try:
                self._try(candidate_id)
            except (ArenaError, GateError, KernelError) as problem:
                if problem.code == TOO_DEAR:
                    self._give_up(candidate_id, str(problem))
                elif problem.code == KNOWN:
                    make_room(self._system, candidate_id, str(problem)[:LONGEST_REASON])
                elif self._spending is not None and (why := self._spending.is_too_much()):
                    make_room(self._system, candidate_id, why)
                elif problem.code in OVER:
                    self._stop_here(candidate_id, str(problem)[:LONGEST_REASON])
                # Somebody else can have decided in the meantime. Then there is a last word.
                if (last := self._last_word(candidate_id)) is None:
                    code, text = problem.code, str(problem)
                    raise EvolveFailure(code, text.removeprefix(f"{code}: ")) from None
                return last
            if (last := self._last_word(candidate_id)) is not None:
                return last
            return self._waiting(candidate_id)

    def leave(self, candidate_id: str, why: str) -> None:
        """Nobody goes on with this trial, because its runs cannot go on. What it is worth says the
        gate, from what is there."""
        with self._alone(candidate_id):
            if self._last_word(candidate_id) is None:
                self._stop_here(candidate_id, why)
                self._last_word(candidate_id)

    @contextmanager
    def _alone(self, candidate_id: str) -> Iterator[None]:
        """The kernel opens the lock again when this connection ends."""
        lock: Json = {"locks": [{"kind": "resource", "name": f"prove {candidate_id}"}]}
        self._system.call("guards.acquire_lock", {**lock, "owner": "evolve"})
        try:
            yield
        finally:
            # intentionally ignored: the lock ends with this connection anyway. When the kernel has
            # gone in the middle, the first error has to be heard and not this one.
            with suppress(KernelError):
                self._system.call("guards.release_lock", {**lock, "owner": "evolve"})

    # ---------- what is tried ----------

    def _candidate(self, candidate_id: str) -> Json:
        cursor = None
        while True:
            page = self._system.call("promotion.candidates", {"limit": PAGE, "cursor": cursor})
            for one in page["items"]:
                if one["candidate"]["candidate_id"] == candidate_id:
                    found: Json = one
                    return found
            cursor = page["next_cursor"]
            if cursor is None:
                raise EvolveFailure("ERR_CANDIDATE", "nobody has proposed this change")

    def _last_word(self, candidate_id: str) -> Json | None:
        """What the gate has said at last, when there is nothing left to try. What was used is
        charged then, and the folders of the attempts go."""
        said = self._so_far(candidate_id)
        decision, status = said["decision"], said["proposal"]["candidate"]["status"]
        is_accepted = decision is not None and decision["decision"] == "accept"
        if status in ("staged", "evaluating") and not is_accepted:
            return None
        if (asks := asks_for(self._system, candidate_id)) is not None:
            works = run_of(self._system, works_of(asks))
            if works is not None and works["state"] not in LAST_STATES:
                settle(self._system, self._home, asks, works)
        folder = folder_for(self._home, candidate_id)
        if folder is not None and (folder / PLACES).is_file():
            Places.of(folder).close()
        return said

    def _so_far(self, candidate_id: str) -> Json:
        decision = self._system.call("promotion.decision", {"candidate_id": candidate_id})
        return {"decision": decision, "proposal": self._candidate(candidate_id)}

    def _waiting(self, candidate_id: str) -> Json:
        said = self._so_far(candidate_id)
        failed = "; then ".join(self._critic_failed)
        return {**said, "critic": failed} if failed else said

    def _give_up(self, candidate_id: str, why: str) -> None:
        """Nobody will try it, so it does not stand in the way of the next one."""
        command = {"command_id": f"{candidate_id}.given-up", "candidate_id": candidate_id}
        self._system.call("promotion.reject", {**command, "reason": why[:LONGEST_REASON]})

    def _stop_here(self, candidate_id: str, why: str) -> None:
        """Before the new version has done anything, nothing is known about the change, and it may
        come again. Later only the gate says what the trial is worth. Whoever could get a second
        try by damaging a bad one would try until the numbers are good by chance."""
        folder = folder_for(self._home, candidate_id)
        if folder is None or not (folder / REGISTERED).is_file():
            make_room(self._system, candidate_id, why)
            return
        asked: Json = {"candidate_id": candidate_id, "experiment_id": folder.name}
        self._system.call("promotion.evaluate", {**asked, "is_last": True})

    def _money(self, candidate_id: str) -> tuple[str, Json]:
        """The run that has the money for the whole comparison. It was set aside with the proposal,
        and asked again it is the same."""
        asks = asks_for(self._system, candidate_id)
        works = None if asks is None else run_of(self._system, works_of(asks))
        if asks is None or works is None or set_aside(purse_of(self._system, works), works):
            raise EvolveFailure("ERR_NO_MONEY", "nothing is set aside for this comparison any more")
        return asks, works

    def _before_an_attempt(self, folder: Path, candidate: Json, asks: str) -> str | None:
        self._told.so_far(folder)
        if (why := self._stops(candidate, asks)) is not None or self._pauses is None:
            return why
        return self._pauses()

    def _stops(self, candidate: Json, asks: str) -> str | None:
        """Asked before each attempt: why nobody goes on with this trial now."""
        switch = "growth" if candidate["mode"] == "organic_growth" else "evolution"
        if not self._system.call("guards.killswitch_status")[f"{switch}_enabled"]:
            return "the owner has switched changes off"
        if not is_on(self._system, PROPOSE):
            return f"{PROPOSE} is off"
        run = run_of(self._system, asks)
        if run is None or run["state"] in LAST_STATES or is_late(self._system, self._clock, asks):
            return "the time of this trial is over"
        wish: Json = {"limit": PAGE, "artifact_id": candidate["artifact_id"]}
        for one in self._system.call("promotion.candidates", wish)["items"]:
            if one["candidate"]["candidate_id"] == candidate["candidate_id"]:
                if one["candidate"]["status"] in GONE:
                    return "somebody has ended it"
                return None if self._spending is None else self._spending.is_too_much()
        return "nobody knows this change any more"

    def _declared(self, one: Json, asks: str, works: Json) -> _Work:
        candidate = one["candidate"]
        name, artifact_id = candidate["candidate_id"], candidate["artifact_id"]
        base = candidate["baseline_sha256"]
        old_files, new_files = self._versions(candidate)
        own = _examples_in(one, new_files) or _put_right_in(self._home, one, new_files)
        benefit = good_for(self._home, candidate["cluster_id"], one["economics"], bool(own))
        attempts, caps = self._attempts(benefit), works["contract"]["caps"]
        self._spending = Spending(self._home, name, caps, attempts)
        trials = self._home / "evals" / "trials"
        folder = folder_for(self._home, name) or trials / f"{OPEN}{name}"
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        new = below(artifact_id, new_files)
        old = below(artifact_id, old_files)
        places = Places.of(folder)
        places.open(old, new)
        self._tried.prepare(folder, places, old, new)
        if folder.name.startswith(OPEN):
            ground = self._ground(folder, places, candidate, benefit, asks, own)
            versions = {
                arm: candidate["candidate_sha256"] if arm == CANDIDATE else base
                for arm in (BASELINE, "baseline-again", CANDIDATE)
            }
            arms = self._tried.arms(folder, places, versions)
            subject = Subject(
                candidate_id=name,
                artifact_id=artifact_id,
                candidate_sha256=candidate["candidate_sha256"],
                baseline_sha256=base,
                benefit=benefit,
                money_unknown=self._prices is None and not self._tried.is_paid,
            )
            size = self._size(name, benefit, caps["max_tokens"] // attempts)
            keep(folder / ROOM, {"tokens_each": size.tokens_each})
            trial = declare(ground, arms, size, subject, self._policy)
            # From here on the folder has the name of the experiment, and the gate finds it there.
            folder = folder.rename(trials / trial.experiment_id)
        trial = read(folder / DECLARATION)
        margin = self._policy.regression.margin
        self._told.register(folder, trial, one["contract"]["change"], margin)
        ground = self._ground(folder, places, candidate, trial.benefit, asks, own)
        return _Work(name, trial, ground, load_arms(folder / ARMS_FILE), places, old, new)

    def _versions(self, candidate: Json) -> tuple[Mapping[str, bytes], Mapping[str, bytes]]:
        """The files of the version in use and of the new one. A part that the store does not have
        yet can be a part of the program."""
        artifact_id, base = candidate["artifact_id"], candidate["baseline_sha256"]
        manifest = self._manifest(artifact_id, candidate["candidate_sha256"])
        old = (
            built_in(artifact_id, manifest["kind"]).files
            if base is None
            else version_files(self._home, self._manifest(artifact_id, base))
        )
        return old, version_files(self._home, manifest)

    def _manifest(self, artifact_id: str, sha256: str) -> Json:
        wish: Json = {"artifact_id": artifact_id, "sha256": sha256}
        found: Json = self._system.call("store.get_manifest", wish)
        return found

    def _attempts(self, benefit: str) -> int:
        suites = self._tasks.open_suites
        return attempts_of(self._policy, benefit, tasks_in(suites), protected_in(suites))

    def _size(self, candidate_id: str, benefit: str, each: int) -> Size:
        """The trial that the rules ask for. No attempt may use more than its part of the money, and
        when one does the others have to use less (`Spending`)."""
        if each < 1:
            text = "there is not one token for each attempt that is needed"
            raise EvolveFailure("ERR_NO_MONEY", text)
        open_tasks, seed = tasks_in(self._tasks.open_suites), int(candidate_id[-7:], 16)
        return size_for(self._policy, benefit, open_tasks, seed=seed, tokens_each=each)

    def _ground(
        self,
        folder: Path,
        places: Places,
        candidate: Json,
        benefit: str,
        asks: str,
        own: Sequence[Draft],
    ) -> Ground:
        name, case_id = candidate["candidate_id"], candidate["cluster_id"]
        return Ground(
            folder=folder,
            roots=self._tasks.of(folder, name, case_id, benefit, own),
            tmp_base=Path(places.attempts),
            host_env=dict(os.environ),
            prices=self._prices,
            is_live=self._tried.is_live,
            stops=lambda: self._before_an_attempt(folder, candidate, asks),
        )

    # ---------- the steps ----------

    def _try(self, candidate_id: str) -> None:
        """Every stage, until one of them ends it."""
        one = self._candidate(candidate_id)
        asks, works = self._money(candidate_id)
        if why := self._stops(one["candidate"], asks):
            raise EvolveFailure("ERR_RUN_STOPPED", why)
        if why := self._is_unread(one["candidate"]) or self._fails_the_kit(one["candidate"]):
            self._give_up(candidate_id, why)
            return
        work = self._declared(one, asks, works)
        for stage in (REPAIR, REGRESSION):
            if stage in work.trial.stages:
                self._run(work, stage)
                if (said := self._ask_gate(work))["decision"]["decision"] == "reject":
                    return
        if wants_second_look(said):
            self._run(work, PROTECTED)
            if (said := self._ask_gate(work))["decision"]["decision"] == "reject":
                return
        said = self._ask_critic(work, said)
        for stage in (PRIVATE, SEALED):
            if said["decision"]["decision"] == "reject" or not self._may_look(work, stage):
                break
            self._run(work, stage)
            said = self._ask_gate(work)
        if said["decision"]["decision"] == "defer" and not waits_for_somebody(said):
            self._ask_gate(work, is_last=True)

    def _is_unread(self, candidate: Json) -> str | None:
        """A change that no critic can be asked about gets no yes, whatever its trial would show. A
        person hears that before anything else is done, and not after hours of attempts."""

        def hide(text: str) -> str:
            return str(self._system.call("trust.redact", {"text": text})["text"])

        old, new = self._versions(candidate)
        return why_unread(candidate, old, new, self._policy, hide)

    def _fails_the_kit(self, candidate: Json) -> str | None:
        """A part with a program has to pass the kit for plugins, which costs no model anything, so
        that comes before the first attempt. The kernel starts it and keeps what it has found, for
        the gate. After a stop it is asked again: only a check with the kit of now counts."""
        if not self._policy.rings[candidate["trust_ring"]].needs_conformance:
            return None
        wish: Json = {"candidate_id": candidate["candidate_id"]}
        receipt: Json = self._system.call("promotion.check_part", wish)
        self._receipt = receipt
        if receipt["passed"]:
            return None
        found = "; ".join(f"{one['check_id']}: {one['detail']}" for one in receipt["failed"])
        counts = f"{receipt['checks_passed']} of {receipt['checks_total']}"
        return f"only {counts} checks of its kind have passed. {found}"

    def _ask_gate(self, work: _Work, *, is_last: bool = False) -> Json:
        said: Json = self._system.call("promotion.evaluate", {**work.asked, "is_last": is_last})
        return said

    def _ask_critic(self, work: _Work, said: Json) -> Json:
        """Only when nothing else is open that costs less than the unseen tasks. One that was not
        able enough can be followed by another one, but not in the same call: that would only ask
        the same model again."""
        for turn in range(CRITIC_STARTS):
            still = _open_in(said)
            is_open = still.get("critic") == NO_CRITIC or (
                still.get("critic") == OWNER_REVIEW and turn == 0
            )
            if self._critic is None or not is_open or set(still.values()) - WAIT_FOR_LATER:
                break
            name, experiment_id = work.candidate_id, work.trial.experiment_id
            why = self._critic.look(name, experiment_id)
            if not why:
                self._critic_failed.clear()
            elif why not in self._critic_failed:
                self._critic_failed.append(why)
            said = self._ask_gate(work)
        return said

    def _may_look(self, work: _Work, stage: str) -> bool:
        """Counted by the kernel before it happens, and only when nothing cheaper is open. A batch
        with too few families proves nothing, so no look is used up for it."""
        families = {task.family for task in work.trial.stages[stage].tasks}
        rules = self._policy.private if stage == PRIVATE else self._policy.sealed
        if len(families) < rules.families:
            return False
        wish: Json = {
            "command_id": f"{work.trial.experiment_id}.{stage}",
            **work.asked,
            "split": LOOK_OF[stage],
            "suite_sha256": work.trial.stages[stage].suites[0].sha256,
        }
        try:
            self._system.call("arena.look", wish)
        except KernelError as problem:
            if problem.code in NO_LOOK:
                return False
            raise
        return True

    # ---------- the runs ----------

    def _run(self, work: _Work, stage: str) -> None:
        self._told.run(work.ground, work.trial, work.arms, stage)
        self._tried.check(work.places, work.old, work.new)


def good_for(app_home: Path, case_id: str, economics: Mapping[str, object], has_own: bool) -> str:
    """What the change has to show. What the kernel knows as wrong has to go right, and what brings
    examples of its own has to solve them. A language that nobody could read has tasks too, as far
    as there are examples for it: no result was wrong there, so the kernel gives no reason, and none
    of the open tasks asks for it, so a comparison by tokens would never see the gain. Everything
    else has to save something."""
    if economics.get("exempt_reason") in (SAFETY, CORRECTNESS) or has_own:
        return FIX
    try:
        case = about_in(app_home, case_id)
        opens = unread_in(case.at) is not None and bool(drafts_for(case, 1))
    except EvolveFailure:
        # intentionally ignored: nobody has shown this case, so there are no tasks for it either
        opens = False
    return FIX if opens else str(Metric.TOKENS)


def _examples_in(one: Json, files: Mapping[str, bytes]) -> list[Draft]:
    """The examples of a new ability, when the proposal says that this is what it puts right. Every
    other new part has to save something."""
    case_id = one["candidate"]["cluster_id"]
    is_new = one["candidate"]["baseline_sha256"] is None
    return (
        drafts_of(case_id, files)
        if is_new and are_named_in(one["contract"], case_id, files)
        else []
    )


def _put_right_in(app_home: Path, one: Json, files: Mapping[str, bytes]) -> list[Draft]:
    """The examples of a newer version of a pack: what a person says it puts right. Its own cases
    show nothing, because the version in use does them too."""
    case_id, fixed = one["candidate"]["cluster_id"], fixed_by(app_home, one["candidate"])
    if not fixed:
        return []
    shown = with_cases(files, fixed)
    return drafts_of(case_id, shown) if are_named_in(one["contract"], case_id, shown) else []


def _open_in(said: Json) -> dict[str, str]:
    checks = said["decision"]["checks"]
    return {one["check"]: one["code"] for one in checks if one["state"] == "open"}


def wants_second_look(said: Json) -> bool:
    """A protected task was solved less often, and nothing else is open that a second look at it
    would not close. So nobody pays for one when the trial cannot be accepted anyway."""
    return set(_open_in(said).values()) - WAIT_FOR_LATER == {SECOND_LOOK}


def waits_for_somebody(said: Json) -> bool:
    """A critic that is able enough, the owner, or whoever works in a folder at this moment. No run
    of ours can close that, and nothing is known against the change, so it stays open until then or
    until its time is over."""
    still = _open_in(said)
    if NOT_NOW in still.values():
        return True
    if still.get("critic") in (NO_CRITIC, OWNER_REVIEW):
        return not set(still.values()) - WAIT_FOR_LATER
    return set(still) == {"rights"}
