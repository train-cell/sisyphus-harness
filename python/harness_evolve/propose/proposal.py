"""From a case to a proposal, or to the reason why there is none (plan §10.1 steps 3, 4, 11, H10).

A proposal is one candidate in the kernel: one change of one part with its whole contract, the trial
that was admitted for it, and money set aside for the whole comparison. It changes nothing that is
in use. The gate decides about it later (M4.3), and a person where one is needed.

Everything that is refused here is refused by the kernel again, from the files.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Final

from harness_eval.arena.task import load_suite
from harness_eval.gate.policy import load as load_policy
from harness_eval.gate.size import attempts_of
from harness_eval.gate.trial import FIX
from harness_eval.stats import Metric
from harness_memory.distill.author import NOT_STARTED
from harness_memory.errors import MemoryFailure
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import NOTHING, Amount, number_of
from harness_evolve.economics.estimate import each_attempt
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import CHANGE, Case, Occasion
from harness_evolve.observe.examples import CODE_OF
from harness_evolve.observe.record import Json
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose.answer import LostAnswer, answer_of, forget, forget_others
from harness_evolve.propose.effect import why_useless
from harness_evolve.propose.one import the_one_change
from harness_evolve.propose.operators import Draft, Say, drafts_for, parts_for, say
from harness_evolve.propose.part import EDITED, RULE, SKILL, Part, part_of
from harness_evolve.propose.rank import (
    SAVING,
    Costs,
    Worth,
    lane_of,
    weigh,
    with_upkeep,
)
from harness_evolve.propose.runs import GONE, NOBODY, run_of, settle_search, tidy, writes_of
from harness_evolve.propose.stage import stage
from harness_evolve.propose.standing import locked_in
from harness_evolve.propose.trial import Refused, Trial, Writing
from harness_evolve.propose.words import (
    BEGAN_AS_REPORT,
    BY_HAND,
    CHEAPER,
    LESSON,
    LOCKED,
    LOST,
    REASONS,
    RISK,
    SOLVED,
    undo,
    weakness,
)
from harness_evolve.propose.writer import UNFIT, Model, Writer, draft_from, wish_for
from harness_evolve.suites import OPEN_SUITE, largest_limit, protected_in, tasks_in
from harness_evolve.switches import PROPOSE, is_on

# An ordinary task. So much is set aside at least, and it counts when nobody has counted a task.
A_TASK_TOKENS: Final = 30_000
# The contract of a run allows no larger number.
MOST_TOKENS: Final = 100_000_000
# What a person needs to read a change of text.
REVIEW: Final = Amount.of(0.0, 0, 2.0)
# The most that one answer of a writing model may use.
WRITING_TOKENS: Final = 20_000
AT_RISK: Final = 3
# The contract names no more of them.
MOST_FIXES: Final = 64
PAGE: Final = 100

# What the kernel answers to a change, and what it means here.
_REFUSALS: Final = {
    "ERR_ABILITY_LEVEL": "level",
    "ERR_CHANGE_TOO_LARGE": "level",
    "ERR_MORE_RIGHTS": "refused",
    "ERR_RING0": "refused",
    "ERR_DENIED": "refused",
    "ERR_CHANGE_KNOWN": "refused",
    "ERR_CANDIDATE_OPEN": "refused",
    "ERR_STALE_BASE": "refused",
    # The files of this one part are damaged, or they are not where they belong. The others go on.
    "ERR_ARTIFACT_CORRUPT": "refused",
    "ERR_ARTIFACT_PATH": "refused",
}


# What a model has written, and why it is no change that anybody would try.
_UNFIT: Final = {
    UNFIT: "unfit",
    "ERR_TWO_CHANGES": "unfit",
    "ERR_NO_CHANGE": "unfit",
    "ERR_PATCH_UNFIT": "unfit",
    "ERR_RING0": "ring0",
}


@dataclass(frozen=True, slots=True)
class NoProposal:
    code: str
    reason: str
    # What it would have been worth, when it came so far.
    worth: Worth | None = None


@dataclass(frozen=True, slots=True)
class Proposal:
    candidate_id: str
    artifact_id: str
    sha256: str
    change: str
    worth: Worth
    trial_id: str
    # The run that has the money for the comparison.
    run_id: str
    # The whole answer of the kernel.
    kept: Json


@dataclass(frozen=True, slots=True)
class Searched:
    """What a search has come to. Without a draft there is nothing to propose, and `why` says it."""

    draft: Draft | None
    why: str
    # What one task saves, carefully estimated.
    saving_each: Amount
    # The tasks that needed less, or that were solved only with the change.
    better: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Tried:
    """A change that did not stay."""

    sha256: str
    case_id: str
    what: str
    # Its last state, such as `rejected`.
    how: str


class Proposer:
    """`writer` is asked only when the fixed rules have nothing left. `idea_id`: the card that made
    a person ask. The contract names it, and nothing else of the card comes in here."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        *,
        writer: Writer | None = None,
        open_suite: Path = OPEN_SUITE,
        idea_id: str | None = None,
    ) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock
        self._writer = writer
        self._suite = open_suite
        self._idea = idea_id
        self._routes: dict[str, Json | None] = {}

    def propose(
        self, case: Case, shown: Reproduction, *, artifact_id: str | None = None
    ) -> Proposal | NoProposal:
        """One change for the case. `artifact_id` when it has to be a change of this part."""
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is proposed")
        if case.next_step != CHANGE:
            return none_for(case, case.next_step)
        if shown.case_id != case.case_id:
            raise EvolveFailure("ERR_CASE", "this is what was shown for another case")
        if not shown.is_reproduced or not shown.shown_by:
            return none_for(case, "not_shown", shown.why_not or "no example goes wrong")
        wanted = [one for one in parts_for(case) if artifact_id in (None, one[0])]
        if not wanted:
            raise EvolveFailure("ERR_PART", "this part has nothing to do with the case")
        self.tidy()
        left_out: list[str] = []
        for draft in self._drafts(case, wanted, left_out):
            return self._try(case, shown, draft)
        return self._written(case, shown, wanted, left_out)

    def smaller_one(self, case: Case) -> Draft | None:
        """A setting, a skill or a rule that nobody has tried for this case yet. A change of the
        program itself comes only after them."""
        return next(self._drafts(case, parts_for(case), []), None)

    def tidy(self) -> None:
        """What earlier calls have left: trials without a candidate, and answers without a trial."""
        still_open = tidy(self._system, self._home, self._clock, self.candidates_of)
        forget_others(self._home, map(writes_of, still_open))

    def knows_a_change(self, case: Case) -> bool:
        """Whether the rules, or the model that writes, have something left for this case. Asked
        before anybody pays for its examples."""
        found = next(self._drafts(case, parts_for(case), []), None)
        return found is not None or self._writer is not None

    def whole_of(self, case: Case) -> Amount:
        """What would be set aside for its whole comparison."""
        return self._comparison(case)

    # ---------- which change ----------

    def _drafts(
        self, case: Case, wanted: Sequence[tuple[str, str]], left_out: list[str]
    ) -> Iterator[Draft]:
        """The changes that the rules know, that nobody has tried and that can have an effect, the
        least powerful first."""
        for part, tried in self._parts(wanted, left_out, case.language):
            known = {one.sha256 for one in tried} | {one.what for one in tried}
            if part.sha256 is None:
                known |= self._known_elsewhere(part.artifact_id)
            for draft in drafts_for(case, part):
                if not known.isdisjoint((draft.sha256, draft.what)):
                    continue
                if why := why_useless(self._system, self._home, case, draft):
                    left_out.append(why)
                    continue
                yield draft

    def _parts(
        self, wanted: Sequence[tuple[str, str]], left_out: list[str], language: str | None
    ) -> Iterator[tuple[Part, list[Tried]]]:
        """The parts that may change now, each with what was tried and did not stay."""
        locked = locked_in(self._system)
        for artifact_id, kind in wanted:
            if artifact_id in locked:
                left_out.append(say(LOCKED, language).format(name=artifact_id))
                continue
            tried: list[Tried] = []
            is_open = False
            for one in self.candidates_of(artifact_id):
                candidate = one["candidate"]
                if one.get("is_untried"):
                    continue
                if candidate["status"] in GONE:
                    # What the kernel cannot read is known by its content only.
                    what = one["contract"]["change"] if "contract" in one else ""
                    how = candidate["status"]
                    sha256, case_id = candidate["candidate_sha256"], candidate["cluster_id"]
                    tried.append(Tried(sha256, case_id, what, how))
                    left_out.append(f"{what} ({one.get('reason') or how})".strip())
                elif candidate["status"] != "promoted":
                    is_open = True
                    left_out.append(f"{artifact_id}: {candidate['candidate_id']}")
            if is_open:
                continue
            try:
                yield part_of(self._system, self._home, artifact_id, kind), tried
            except EvolveFailure as problem:
                if problem.code != EDITED:
                    raise
                left_out.append(say(BY_HAND, language).format(name=artifact_id))

    def _known_elsewhere(self, artifact_id: str) -> set[str]:
        """The changes of other parts that the kernel lets nobody try again as a new part: each
        model has parts of its own, and the same line under another name is the same change."""
        return {
            one["contract"]["change"]
            for one in self.candidates_of()
            if "contract" in one
            and one["candidate"]["artifact_id"] != artifact_id
            and one["candidate"]["status"] != "promoted"
            and not one.get("is_untried")
        }

    def candidates_of(self, artifact_id: str | None = None) -> Iterator[Json]:
        """The newest first. All of them, or the ones of one part. Of one that the kernel cannot
        read there is only a `candidate` with its names, its content and its state."""
        cursor = None
        while True:
            ask: Json = {"limit": PAGE, "cursor": cursor, "artifact_id": artifact_id}
            page = self._system.call("promotion.candidates", ask)
            yield from page["items"]
            yield from ({"candidate": one} for one in page["unreadable"])
            cursor = page["next_cursor"]
            if cursor is None:
                return

    # ---------- a change of the rules ----------

    def _try(self, case: Case, shown: Reproduction, draft: Draft) -> Proposal | NoProposal:
        the_one_change(draft.part.files, draft.files)
        worth = self.worth_of(case, draft.tokens_each)
        if not worth.goes:
            return none_for(case, "waits", worth.why(case.language or "en"), worth)
        with self._trial(case, draft.part) as trial:
            try:
                trial.begin(self._comparison(case))
            except Refused as refused:
                return none_for(case, refused.code, refused.why, worth)
            return self._keep(case, shown, draft, worth, trial, [])

    def keep_one(
        self,
        case: Case,
        shown: Reproduction,
        draft: Draft,
        authors: list[Json],
        *,
        is_staged: bool,
        switch: str,
    ) -> Proposal | NoProposal:
        """A change that somebody else has made, on the same way. `is_staged`: the store has this
        version already. `switch`: the switch that must be on for this kind of lesson."""
        if not is_on(self._system, switch):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{switch} is off, so nothing is proposed")
        name = draft.part.artifact_id
        if name in locked_in(self._system):
            return none_for(case, "locked", say(LOCKED, case.language).format(name=name))
        self.tidy()
        # A person reads the lines of a rule and decides, so nothing is compared. A skill goes
        # through the gate (`runs.is_taught`).
        nothing = Amount.of(0.0, 0, 0.0) if draft.part.kind == RULE else None
        worth = self.worth_of(case, draft.tokens_each, nothing)
        with self._trial(case, draft.part) as trial:
            try:
                trial.begin(nothing or self._comparison(case))
            except Refused as refused:
                return none_for(case, refused.code, refused.why, worth)
            return self._keep(case, shown, draft, worth, trial, authors, is_staged=is_staged)

    def search(
        self,
        case: Case,
        part: Part,
        most: Amount,
        find: Callable[[str], Searched],
        *,
        is_free: bool,
        is_only_told: bool = False,
    ) -> Proposal | NoProposal:
        """A change that is found by trying. The search has money of its own, set aside together
        with the comparison of what it finds, and `find` gets the name of the trial. As long as
        `find` raises, the trial stays open and the same call goes on with it. `is_only_told`: the
        person wants to know and nothing is proposed, so no comparison is paid."""
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is tried")
        self.tidy()
        nothing = Amount.of(0.0, 0, 0.0)
        comparison = nothing if is_only_told else self._comparison(case, beside=most)
        if is_free:
            comparison, most = (replace(one, dollars=nothing.dollars) for one in (comparison, most))
        writing = Writing(self.provider_of(case), None, most)
        with self._trial(case, part, writing) as trial:
            try:
                trial.begin(comparison)
            except Refused as refused:
                return none_for(case, refused.code, refused.why)
            found = find(trial.asks)
            trial.wrote(settle_search(self._system, self._home, trial.asks))
            expected = replace(self._expected(case), dollars=comparison.dollars)
            costs = Costs(expected.plus(trial.spent), REVIEW)
            worth = Worth(SAVING, len(case.occasions), found.saving_each, costs)
            works = run_of(self._system, trial.works)
            assert works is not None
            # One that began as a report has no money for a comparison, whoever goes on with it.
            has_none = works["contract"]["caps"]["max_tokens"] == 0
            if found.draft is None or is_only_told or has_none:
                trial.end("the search has ended without a change")
                why = found.why or ("" if is_only_told else say(BEGAN_AS_REPORT, case.language))
                return none_for(case, "nothing_found", why)
            if not worth.goes:
                trial.end("what was found does not pay")
                return none_for(case, "waits", worth.why(case.language or "en"), worth)
            expects = [(task, CHEAPER) for task in found.better]
            return self._keep(case, expects, found.draft, worth, trial, [])

    def worth_of(self, case: Case, tokens_each: int = 0, trial: Amount | None = None) -> Worth:
        """What the change is expected to bring, against the whole comparison, the time of the
        person who reads it, and its tokens in every session."""
        costs = Costs(self._expected(case) if trial is None else trial, REVIEW)
        return weigh(case, with_upkeep(costs, tokens_each=tokens_each, sessions=case.of_tasks))

    def worth_before(self, case: Case) -> Worth:
        """The same before anybody has shown the case again, for the order of the cases."""
        return weigh(case, Costs(self._expected(case), REVIEW))

    def comparison_for(self, case: Case, benefit: str, beside: Amount) -> Amount:
        """What a change that somebody else has made sets aside, when it says itself what it puts
        right (`harness_evolve.grow`)."""
        return self._comparison(case, beside, benefit=benefit)

    def expected_for(self, case: Case, benefit: str) -> Amount:
        """What that comparison will probably cost."""
        return self._expected(case, benefit)

    def _attempts(self, case: Case, benefit: str | None = None) -> int:
        """The whole trial that the gate asks for (`harness_eval.gate.size`), if it goes to its
        end."""
        usual = Metric.TOKENS if lane_of(case) == SAVING else FIX
        return attempts_of(load_policy(), benefit or usual, tasks_in(), protected_in())

    def _expected(self, case: Case, benefit: str | None = None) -> Amount:
        """What the comparison will probably cost, and never more than is set aside: as much for
        each attempt as the earlier trials with this model have really used, and as the most
        expensive task that was seen when there was no such trial. This decides which change comes
        first and whether it pays."""
        most = self._comparison(case, benefit=benefit)
        seen = each_attempt(self._home, case.model_id)
        if seen is None or seen.tokens is None or most.tokens is None:
            return self._comparison(case, at_least=0, benefit=benefit)
        likely = seen.times(self._attempts(case, benefit))
        assert likely.tokens is not None
        dollars = most.dollars if likely.dollars is None else likely.dollars
        if dollars is not None and most.dollars is not None:
            dollars = min(dollars, most.dollars)
        return Amount(dollars, min(likely.tokens, most.tokens), most.minutes)

    def _comparison(
        self,
        case: Case,
        beside: Amount = NOTHING,
        *,
        at_least: int = A_TASK_TOKENS,
        benefit: str | None = None,
    ) -> Amount:
        """What is set aside for it, and no attempt gets more than its part. The tasks of the arena
        can be larger than those in which the weakness was seen, so each attempt has room for an
        ordinary one. It never gets more than a task of the arena may use. A task that nobody has
        counted can have been any of them, so it counts as an ordinary one. `beside` is what the
        same trial sets aside for its writing."""
        attempts = self._attempts(case, benefit)
        tokens = [A_TASK_TOKENS if one.tokens is None else one.tokens for one in case.occasions]
        dollars = [self._cost_of(one) for one in case.occasions]
        known = [cost for cost in dollars if cost is not None]
        dearest = max(known) if known and len(known) == len(dollars) else None
        seen = max(tokens, default=0) or A_TASK_TOKENS
        left = MOST_TOKENS - int(number_of(beside.tokens) or 0)
        most = min(max(seen, at_least), largest_limit(), max(0, left) // attempts)
        if dearest is not None:
            dearest *= most / seen
        return Amount.of(dearest, most, 0.0).times(attempts)

    def _trial(self, case: Case, part: Part, writing: Writing | None = None) -> Trial:
        return Trial(
            self._system,
            self._home,
            self._clock,
            case,
            part,
            self.provider_of(case),
            lambda: self.candidates_of(part.artifact_id),
            writing=writing,
        )

    def provider_of(self, case: Case) -> str:
        """Who served the newest task of the case. The comparison asks the same one."""
        for one in reversed(case.occasions):
            if (route := self._route_of(one)) is not None:
                return str(route["provider_id"])
        return NOBODY

    def _cost_of(self, one: Occasion) -> float | None:
        """A model on this computer takes no money, also when its server has counted nothing."""
        if one.cost_usd is not None:
            return one.cost_usd
        route = self._route_of(one)
        return 0.0 if route is not None and route["local"] is True else None

    def _route_of(self, one: Occasion) -> Json | None:
        """The route that served a task. The record of an old run can be gone."""
        if one.run_id not in self._routes:
            self._routes[one.run_id] = self._read_route(one.run_id)
        return self._routes[one.run_id]

    def _read_route(self, run_id: str) -> Json | None:
        try:
            page = self._system.call("route.list", {"run_id": run_id, "limit": 1})
        except KernelError as problem:
            if problem.code != "ERR_NOT_FOUND":
                raise
            return None
        for item in page["items"]:
            decision = item["decision"]
            for option in decision["eligible"]:
                if option["route_id"] == decision["selected"]:
                    found: Json = option
                    return found
        return None

    # ---------- a change that a model writes ----------

    def _written(
        self,
        case: Case,
        shown: Reproduction,
        wanted: Sequence[tuple[str, str]],
        left_out: list[str],
    ) -> Proposal | NoProposal:
        texts = [one for one in wanted if one[1] in (RULE, SKILL)]
        # A setting has fixed steps, so nobody writes one.
        found = (
            next(self._parts(texts, [], case.language), None) if self._writer and texts else None
        )
        if self._writer is None or found is None:
            return none_for(case, "nothing_left", "; ".join(dict.fromkeys(left_out)))
        part, tried = found
        # A lesson that was tried for this part has words of a person in it.
        mine = [(one.what, one.how) for one in tried if one.case_id == case.case_id and one.what]

        def write(trial: Trial) -> Draft:
            draft = self._ask(case, part, trial, mine)
            the_one_change(part.files, draft.files)
            return draft

        most = Amount.of(self._writer.most_usd, WRITING_TOKENS, 0.0)
        return self.by_model(case, shown, part, self._writer.model, most, write)

    def by_model(
        self,
        case: Case,
        shown: Reproduction,
        part: Part,
        model: Model,
        most: Amount,
        write: Callable[[Trial], Draft],
        *,
        level: int = 1,
    ) -> Proposal | NoProposal:
        """A change that a model writes. `most` is set aside for that together with the comparison,
        and `write` charges what was used. `level`: how able the model has to be, as it was
        measured. When `write` raises that its answer is unfit, the trial has ended."""
        measured = self._system.call("ability.level", model.named())
        if measured["level"] < level:
            return none_for(case, "level", measured["text"])
        worth = self.worth_of(case)
        costs = Costs(worth.costs.trial.plus(most), REVIEW, worth.costs.upkeep)
        worth = Worth(worth.lane, worth.occasions, worth.saving_each, costs)
        if not worth.goes:
            return none_for(case, "waits", worth.why(case.language or "en"), worth)
        writing = Writing(model.provider_id, model.model_id, most)
        with self._trial(case, part, writing) as trial:
            try:
                trial.begin(self._comparison(case, beside=most))
                draft = write(trial)
            except Refused as refused:
                return none_for(case, refused.code, refused.why, worth)
            except EvolveFailure as problem:
                trial.end(problem.code)
                forget(self._home, writes_of(trial.asks))
                if (meaning := _UNFIT.get(problem.code)) is None:
                    raise
                return none_for(case, meaning, problem.message, worth)
            # What the answer has really used, also when that is more than it was allowed.
            costs = replace(costs, trial=self._expected(case).plus(trial.spent))
            worth = replace(worth, costs=costs)
            made = self._keep(case, shown, draft, worth, trial, [model.named()])
            forget(self._home, writes_of(trial.asks))
            return made

    def _ask(self, case: Case, part: Part, trial: Trial, tried: list[tuple[str, str]]) -> Draft:
        """The answer of the model. What it used is charged also when its text is of no use."""
        assert self._writer is not None
        name = writes_of(trial.asks)
        purse, why = trial.purse_of_writer()
        if purse is None or why:
            raise Refused("queued", why)
        writer, wish = self._writer, wish_for(case, part, tuple(tried))
        try:
            written = answer_of(self._home, name, lambda: writer.write(wish))
        except LostAnswer:
            purse.settle(name, None, None)
            raise EvolveFailure(UNFIT, say(LOST, case.language)) from None
        except MemoryFailure as problem:
            # Nobody was asked when the program did not even start.
            used = (0, 0.0) if problem.code == NOT_STARTED else (None, None)
            purse.settle(name, *used)
            raise EvolveFailure(UNFIT, problem.message) from None
        purse.settle(name, written.tokens, written.cost_usd)
        trial.wrote(Amount.of(written.cost_usd, written.tokens, 0.0))
        return draft_from(case, part, written.text)

    # ---------- the candidate ----------

    def _keep(
        self, case: Case, shown: Reproduction | list[tuple[str, Say]], draft: Draft, worth: Worth,
        trial: Trial, authors: list[Json], *, is_staged: bool = False,
    ) -> Proposal | NoProposal:  # fmt: skip
        """`shown` is the case as it goes wrong now, or the tasks with what is expected of each."""
        part = draft.part
        candidate_id = trial.candidate_id
        if isinstance(shown, Reproduction):
            near = [one.task for one in shown.tries if not one.goes_wrong]
            shown = [(task, SOLVED) for task in shown.shown_by]
        else:
            near = []
        mode = "repair_optimize" if part.sha256 is not None else "organic_growth"
        wish: Json = {
            "command_id": f"{candidate_id}.propose",
            "trial_id": trial.trial_id,
            "cluster_id": case.case_id,
            "artifact_id": part.artifact_id,
            "sha256": draft.sha256,
            "baseline_sha256": part.sha256,
            "authors": authors,
            "contract": {
                "candidate_id": candidate_id,
                "mode": mode,
                "weakness": weakness(case) + ("" if self._idea is None else f" ({self._idea})"),
                "change": draft.what,
                "expected_fixes": [
                    {"task_id": task, "outcome": say(outcome, case.language)}
                    for task, outcome in shown[:MOST_FIXES]
                ],
                "expected_risks": [
                    {"task_id": task, "risk": say(RISK, case.language)}
                    for task in self._at_risk(case, near, {task for task, _ in shown})
                ],
                # Nobody has measured it yet, and a guess would look like a number.
                "expected_cost_delta": None,
                "expected_time_delta": None,
                "undo": undo(part, case.language),
            },
            "economics": _economics(candidate_id, worth),
        }
        try:
            if not is_staged:
                stage(self._system, self._home, draft, case.case_id)
            kept = self._system.call("promotion.propose", wish)
        except KernelError as problem:
            meaning = _REFUSALS.get(problem.code)
            if meaning is None:
                raise
            trial.end(problem.code)
            return none_for(case, meaning, problem.message, worth)
        return Proposal(
            candidate_id=candidate_id,
            artifact_id=part.artifact_id,
            sha256=draft.sha256,
            change=draft.what,
            worth=worth,
            trial_id=trial.trial_id,
            run_id=trial.works,
            kept=kept,
        )

    def _at_risk(self, case: Case, near: list[str], better: set[str]) -> list[str]:
        """What goes right now and could go wrong: the other examples of the case, and tasks of the
        open suite for the same kind of project."""
        code = CODE_OF.get(case.project_type or "none")
        suite = [task.spec for task in load_suite(self._suite).tasks]
        alike = [spec.id for spec in suite if spec.code_language == code]
        found = [*near, *alike, *(spec.id for spec in suite)]
        return [task for task in dict.fromkeys(found) if task not in better][:AT_RISK]


def none_for(case: Case, code: str, more: str = "", worth: Worth | None = None) -> NoProposal:
    return NoProposal(code, say(REASONS[code], case.language).format(more=more).strip(), worth)


def _economics(candidate_id: str, worth: Worth) -> Json:
    """The three measures beside each other. What nobody knows stays null."""
    cost, saving = worth.costs.all, worth.saving
    found: Json = {
        "candidate_id": candidate_id,
        "trial_cost_usd": number_of(cost.dollars),
        "trial_cost_tokens": number_of(cost.tokens),
        "trial_cost_minutes": number_of(cost.minutes),
        "expected_saving_30d_usd": number_of(saving.dollars),
        "expected_saving_30d_tokens": number_of(saving.tokens),
        "expected_saving_30d_minutes": number_of(saving.minutes),
        "measured_saving_30d_usd": None,
        "measured_saving_30d_tokens": None,
        "measured_saving_30d_minutes": None,
    }
    return found if worth.lane == SAVING else {**found, "exempt_reason": worth.lane}


__all__ = ["LESSON", "NoProposal", "Proposal", "Proposer", "none_for"]
