"""From a case to a proposal, or to the reason why there is none (plan §10.1 steps 3, 4, 11, H10).

A proposal is one candidate in the kernel: one change of one part with its whole contract, the trial
that was admitted for it, and money set aside for the whole comparison. It changes nothing that is
in use. The gate decides about it later (M4.3), and a person where one is needed.

Everything that is refused here is refused by the kernel again, from the files.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.task import load_suite
from harness_eval.gate.policy import load as load_policy
from harness_eval.gate.size import attempts_of
from harness_eval.gate.trial import FIX
from harness_eval.stats import Metric
from harness_memory.errors import MemoryFailure
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import Amount, number_of
from harness_evolve.economics.estimate import each_attempt
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import CHANGE, Case, Occasion
from harness_evolve.observe.examples import CODE_OF
from harness_evolve.observe.record import Json
from harness_evolve.observe.reproduce import Reproduction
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
from harness_evolve.propose.runs import GONE, NOBODY, OF_A_LESSON, tidy, writes_of
from harness_evolve.propose.stage import stage
from harness_evolve.propose.trial import Refused, Trial, Writing
from harness_evolve.propose.writer import UNFIT, Writer, draft_from, wish_for
from harness_evolve.suites import OPEN_SUITE, largest_limit, tasks_in
from harness_evolve.switches import PROPOSE, is_on

# When nobody has counted what a task of this kind uses.
A_TASK_TOKENS: Final = 30_000
# The contract of a run allows no larger number.
MOST_TOKENS: Final = 100_000_000
# What a person needs to read a change of text.
REVIEW: Final = Amount.of(0.0, 0, 2.0)
# The most that one answer of a writing model may use.
WRITING_TOKENS: Final = 20_000
AT_RISK: Final = 3
PAGE: Final = 100

# Why there is no proposal. The first ones say what helps instead.
REASONS: Final[dict[str, Say]] = {
    "check_input": (
        "Something was not there. Look for the input before a model is asked. A change of the "
        "harness cannot make a file appear.",
        "Κάτι έλειπε. Έλεγξε την είσοδο πριν ρωτηθεί μοντέλο. Μια αλλαγή στο harness δεν μπορεί "
        "να φτιάξει ένα αρχείο που λείπει.",
    ),
    "explain": (
        "A right was refused. That is explained to the person, and more rights are never asked "
        "for.",
        "Δεν επιτράπηκε κάτι. Αυτό εξηγείται στον άνθρωπο, και δεν ζητάω ποτέ περισσότερα "
        "δικαιώματα.",
    ),
    "grow": (
        "An ability is missing. A new part is made on another way.",
        "Λείπει μια δυνατότητα. Τα νέα κομμάτια φτιάχνονται από άλλον δρόμο.",
    ),
    "learn": (
        "The same work comes again and again. It can be learned as a skill.",
        "Η ίδια δουλειά ξανάρχεται. Μπορεί να γίνει skill με τη μάθηση.",
    ),
    "not_shown": (
        "The weakness could not be shown again, so it is only watched: {more}",
        "Το πρόβλημα δεν ξαναφάνηκε, οπότε μόνο το παρακολουθώ: {more}",
    ),
    "nothing_left": (
        "The rules have no more changes for this cause. {more}",
        "Δεν υπάρχει άλλη έτοιμη αλλαγή για αυτή την αιτία. {more}",
    ),
    "waits": ("{more}", "{more}"),
    "queued": (
        "The whole comparison does not fit into the budget now, so nothing was begun: {more}",
        "Όλη η σύγκριση δεν χωράει τώρα στο όριο, οπότε δεν ξεκίνησε τίποτα: {more}",
    ),
    "rests": ("No trial is allowed now: {more}", "Τώρα δεν επιτρέπεται δοκιμή: {more}"),
    "busy": (
        "Somebody else works on this part at this moment.",
        "Κάποιος άλλος δουλεύει αυτή τη στιγμή σε αυτό το κομμάτι.",
    ),
    "off": ("The owner has this switched off.", "Ο ιδιοκτήτης το έχει κλειστό."),
    "level": (
        "The model may not write this change: {more}",
        "Το μοντέλο δεν επιτρέπεται να γράψει αυτή την αλλαγή: {more}",
    ),
    "unfit": (
        "The text of the model was not taken: {more}",
        "Το κείμενο του μοντέλου δεν έγινε δεκτό: {more}",
    ),
    "held": ("The part is left alone: {more}", "Το κομμάτι μένει όπως είναι: {more}"),
    "refused": ("The kernel refused it: {more}", "Ο πυρήνας το αρνήθηκε: {more}"),
}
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


class Proposer:
    """`writer` is asked only when the fixed rules have nothing left."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        *,
        writer: Writer | None = None,
        open_suite: Path = OPEN_SUITE,
    ) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock
        self._writer = writer
        self._suite = open_suite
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
        tidy(self._system, self._home, self._clock, self.candidates_of)
        left_out: list[str] = []
        for draft in self._drafts(case, wanted, left_out):
            return self._try(case, shown, draft)
        return self._written(case, shown, wanted, left_out)

    # ---------- which change ----------

    def _drafts(
        self, case: Case, wanted: Sequence[tuple[str, str]], left_out: list[str]
    ) -> Iterator[Draft]:
        """The changes that the rules know, that nobody has tried and that can have an effect, the
        least powerful first."""
        for part, tried in self._parts(wanted, left_out, case.language):
            known = {digest for digest, _, _ in tried} | {what for _, what, _ in tried}
            for draft in drafts_for(case, part):
                if not known.isdisjoint((draft.sha256, draft.what)):
                    continue
                if why := why_useless(self._system, self._home, case, draft):
                    left_out.append(why)
                    continue
                yield draft

    def _parts(
        self, wanted: Sequence[tuple[str, str]], left_out: list[str], language: str | None
    ) -> Iterator[tuple[Part, list[tuple[str, str, str]]]]:
        """The parts that may change now, each with what was tried and did not stay."""
        for artifact_id, kind in wanted:
            tried = []
            is_open = False
            for one in self.candidates_of(artifact_id):
                candidate = one["candidate"]
                if one["is_untried"]:
                    continue
                if candidate["status"] in GONE:
                    why = one["reason"] or candidate["status"]
                    tried.append((candidate["candidate_sha256"], one["contract"]["change"], why))
                    left_out.append(f"{one['contract']['change']} ({why})")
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
                left_out.append(say(_BY_HAND, language).format(name=artifact_id))

    def candidates_of(self, artifact_id: str | None = None) -> Iterator[Json]:
        """The newest first. All of them, or the ones of one part."""
        cursor = None
        while True:
            ask: Json = {"limit": PAGE, "cursor": cursor, "artifact_id": artifact_id}
            page = self._system.call("promotion.candidates", ask)
            yield from page["items"]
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
        self, case: Case, shown: Reproduction, draft: Draft, authors: list[Json], *, is_staged: bool
    ) -> Proposal | NoProposal:
        """A change that somebody else has made, on the same way. `is_staged`: the store has this
        version already."""
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is proposed")
        tidy(self._system, self._home, self._clock, self.candidates_of)
        worth = self.worth_of(case, draft.tokens_each)
        with self._trial(case, draft.part) as trial:
            try:
                trial.begin(self._comparison(case))
            except Refused as refused:
                return none_for(case, refused.code, refused.why, worth)
            return self._keep(case, shown, draft, worth, trial, authors, is_staged=is_staged)

    def worth_of(self, case: Case, tokens_each: int = 0) -> Worth:
        """What the change is expected to bring, against the whole comparison, the time of the
        person who reads it, and its tokens in every session."""
        costs = Costs(self._expected(case), REVIEW)
        return weigh(case, with_upkeep(costs, tokens_each=tokens_each, sessions=case.of_tasks))

    def worth_before(self, case: Case) -> Worth:
        """The same before anybody has shown the case again, for the order of the cases."""
        return weigh(case, Costs(self._expected(case), REVIEW))

    def _attempts(self, case: Case) -> int:
        """The whole trial that the gate asks for (`harness_eval.gate.size`), if it goes to its end.
        A lesson is not compared: a person reads it and decides."""
        if case.case_id.startswith(OF_A_LESSON):
            return 0
        benefit = Metric.TOKENS if lane_of(case) == SAVING else FIX
        return attempts_of(load_policy(), benefit, tasks_in())

    def _expected(self, case: Case) -> Amount:
        """What the comparison will probably cost: as much for each attempt as the earlier trials
        with this model have really used, and never more than is set aside."""
        most, seen = self._comparison(case), each_attempt(self._home, case.model_id)
        if seen is None or seen.tokens is None or most.tokens is None:
            return most
        likely = seen.times(self._attempts(case))
        assert likely.tokens is not None
        dollars = most.dollars if likely.dollars is None else likely.dollars
        if dollars is not None and most.dollars is not None:
            dollars = min(dollars, most.dollars)
        return Amount(dollars, min(likely.tokens, most.tokens), most.minutes)

    def _comparison(self, case: Case) -> Amount:
        """What is set aside for it. Each attempt is taken for as expensive as the most expensive
        task that was seen, or as a task of the arena may be, and none gets more."""
        attempts = self._attempts(case)
        if attempts == 0:
            return Amount.of(0.0, 0, 0.0)
        tokens = [one.tokens for one in case.occasions if one.tokens is not None]
        dollars = [self._cost_of(one) for one in case.occasions]
        known = [cost for cost in dollars if cost is not None]
        dearest = max(known) if known and len(known) == len(dollars) else None
        seen = max(tokens, default=0) or A_TASK_TOKENS
        most = min(seen, largest_limit(), MOST_TOKENS // attempts)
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
            self._provider_of(case),
            lambda: self.candidates_of(part.artifact_id),
            writing=writing,
        )

    def _provider_of(self, case: Case) -> str:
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
        model = self._writer.model
        level = self._system.call("ability.level", model.named())
        if level["level"] < 1:
            return none_for(case, "level", level["text"])
        worth = self.worth_of(case)
        most = Amount.of(self._writer.most_usd, WRITING_TOKENS, 0.0)
        costs = Costs(worth.costs.trial.plus(most), REVIEW, worth.costs.upkeep)
        worth = Worth(worth.lane, worth.occasions, worth.saving_each, costs)
        if not worth.goes:
            return none_for(case, "waits", worth.why(case.language or "en"), worth)
        writing = Writing(model.provider_id, model.model_id, most)
        with self._trial(case, part, writing) as trial:
            try:
                trial.begin(self._comparison(case))
                draft = self._ask(case, part, trial, [(what, why) for _, what, why in tried])
                the_one_change(part.files, draft.files)
            except Refused as refused:
                return none_for(case, refused.code, refused.why, worth)
            except EvolveFailure as problem:
                trial.end(problem.code)
                if problem.code not in (UNFIT, "ERR_TWO_CHANGES", "ERR_NO_CHANGE"):
                    raise
                return none_for(case, "unfit", problem.message, worth)
            return self._keep(case, shown, draft, worth, trial, [model.named()])

    def _ask(self, case: Case, part: Part, trial: Trial, tried: list[tuple[str, str]]) -> Draft:
        """The answer of the model. What it used is charged also when its text is of no use."""
        assert self._writer is not None
        name = writes_of(trial.asks)
        purse, why = trial.purse_of_writer()
        if purse is None or why:
            raise Refused("queued", why)
        try:
            written = self._writer.write(wish_for(case, part, tuple(tried)))
        except MemoryFailure as problem:
            purse.settle(name, None, None)
            raise EvolveFailure(UNFIT, problem.message) from None
        purse.settle(name, written.tokens, written.cost_usd)
        return draft_from(case, part, written.text)

    # ---------- the candidate ----------

    def _keep(
        self, case: Case, shown: Reproduction, draft: Draft, worth: Worth, trial: Trial,
        authors: list[Json], *, is_staged: bool = False,
    ) -> Proposal | NoProposal:  # fmt: skip
        part = draft.part
        candidate_id = trial.candidate_id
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
                "weakness": _weakness(case),
                "change": draft.what,
                "expected_fixes": [
                    {"task_id": task, "outcome": say(_SOLVED, case.language)}
                    for task in shown.shown_by
                ],
                "expected_risks": [
                    {"task_id": task, "risk": say(_RISK, case.language)}
                    for task in self._at_risk(case, shown)
                ],
                # Nobody has measured it yet, and a guess would look like a number.
                "expected_cost_delta": None,
                "expected_time_delta": None,
                "undo": _undo(part, case.language),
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

    def _at_risk(self, case: Case, shown: Reproduction) -> list[str]:
        """What goes right now and could go wrong: the other examples of the case, and tasks of the
        open suite for the same kind of project."""
        code = CODE_OF.get(case.project_type or "none")
        near = [one.task for one in shown.tries if not one.goes_wrong]
        suite = [task.spec for task in load_suite(self._suite).tasks]
        alike = [spec.id for spec in suite if spec.code_language == code]
        found = [*near, *alike, *(spec.id for spec in suite)]
        return [task for task in dict.fromkeys(found) if task not in shown.shown_by][:AT_RISK]


def none_for(case: Case, code: str, more: str = "", worth: Worth | None = None) -> NoProposal:
    return NoProposal(code, say(REASONS[code], case.language).format(more=more).strip(), worth)


_WEAKNESS: Final[Say] = (
    "In {independent} independent tasks of the last 30 days: {cause}.",
    "Σε {independent} ανεξάρτητες δουλειές των τελευταίων 30 ημερών: {cause}.",
)
_CAUSES: Final[dict[str, Say]] = {
    "context_loss": (
        "what was agreed got lost when the conversation was shortened",
        "χάθηκε κάτι που είχε συμφωνηθεί, όταν συντομεύτηκε η συζήτηση",
    ),
    "retrieval_failure": (
        "something that is there was not found",
        "δεν βρέθηκε κάτι που υπάρχει",
    ),
    "wrong_project": ("the work was done in the wrong project", "η δουλειά έγινε σε λάθος project"),
    "wrong_tool": (
        "a tool was called in a wrong way",
        "ένα εργαλείο χρησιμοποιήθηκε με λάθος τρόπο",
    ),
    "invalid_provider_output": (
        "the answer of the model did not have the form that was asked for",
        "η απάντηση του μοντέλου δεν είχε τη μορφή που ζητήθηκε",
    ),
    "failed_verification": (
        "the work did not pass its checks",
        "η δουλειά δεν πέρασε τους ελέγχους της",
    ),
    "model_limit": (
        "the model ran into a limit without a result",
        "το μοντέλο έφτασε σε ένα όριο χωρίς αποτέλεσμα",
    ),
}
_SOLVED: Final[Say] = ("goes wrong now and is solved", "τώρα πάει λάθος και θα λύνεται")
_RISK: Final[Say] = (
    "goes right now, and the change could distract from it",
    "τώρα πάει σωστά, και η αλλαγή ίσως το χαλάσει",
)


# A person said it once, and once is enough for them.
LESSON: Final = "lesson"
_BY_HAND: Final[Say] = (
    "{name} was changed by hand, so it is left alone",
    "το {name} άλλαξε με το χέρι, οπότε μένει όπως είναι",
)
_TAUGHT: Final[Say] = (
    "Without this lesson the same request went wrong again when it was tried.",
    "Χωρίς αυτό το μάθημα το ίδιο αίτημα πήγε πάλι λάθος, όταν δοκιμάστηκε.",
)


def _weakness(case: Case) -> str:
    if case.cause == LESSON:
        return say(_TAUGHT, case.language)
    cause = say(_CAUSES[case.cause], case.language)
    return say(_WEAKNESS, case.language).format(independent=case.independent, cause=cause)


_BACK: Final[Say] = (
    "Go back to {name} {version} (store.rollback)",
    "Γύρισε στο {name} {version} (store.rollback)",
)
_AWAY: Final[Say] = (
    "Put {name} away (store.archive_organ)",
    "Βάλε στην άκρη το {name} (store.archive_organ)",
)


def _undo(part: Part, language: str | None) -> list[Json]:
    """A method of the kernel, which works also when the engine is switched off."""
    text = say(_AWAY if part.sha256 is None else _BACK, language)
    return [{"step": 1, "action": text.format(name=part.artifact_id, version=part.version)}]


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
