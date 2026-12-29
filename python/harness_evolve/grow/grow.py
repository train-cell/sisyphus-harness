"""From a gap that stays, or a wish of the owner, to one new tool pack that waits, or to the reason
why there is none (plan §10.7, §12, H3, H10).

The order is fixed, and the first no ends it: the switches, what a tool cannot do, the look for what
is there already, the ability of the model, the trial with its money, the text of the model, the
store, the proposal, and the kit, which the kernel starts itself. Nothing that is in use changes.

Every step has a name that comes from the case, so after a stop the same call goes on where it was.
A stop is no failure: it ends no trial.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Final

from harness_eval.gate.trial import FIX
from harness_memory.distill.author import NOT_STARTED
from harness_memory.distill.clean import private_in
from harness_memory.errors import MemoryFailure
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import Amount
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow import words
from harness_evolve.grow.kinds import ARTIFACT_OF, TOOL, least_kind, protected_in
from harness_evolve.grow.look import Inventory, Looked, look_first
from harness_evolve.grow.plugin import (
    MOST_TOKENS,
    NO_TEXT,
    VERSION,
    Pack,
    ToolWish,
    ToolWriter,
    files_for,
    organ_id_of,
    pack_of,
    priced_text,
    texts_for,
)
from harness_evolve.grow.proposing import propose, weakness_of
from harness_evolve.grow.trigger import Wish, shown
from harness_evolve.observe.cases import GROW, Case
from harness_evolve.observe.diagnose import CAPABILITY_GAP
from harness_evolve.observe.examples import GREEK
from harness_evolve.observe.record import Json
from harness_evolve.propose.answer import LostAnswer, answer_in, forget
from harness_evolve.propose.operators import Draft, Say, say
from harness_evolve.propose.part import Part
from harness_evolve.propose.proposal import Proposer, none_for
from harness_evolve.propose.runs import GONE, NOBODY, close, tidy, writes_of
from harness_evolve.propose.stage import stage
from harness_evolve.propose.trial import Refused, Trial, Writing
from harness_evolve.propose.writer import UNFIT
from harness_evolve.switches import PROPOSE, is_on

# The most that one answer of the model may use.
ANSWER_TOKENS: Final = 30_000
# A stop while the model writes loses its answer, and that is not the fault of the owner. So the
# money is there for a second one. Whoever loses that one too waits for a day.
ANSWERS: Final = 2
# What a model has to have shown before it writes a pack: level 1 is for four files at most
# (`policy/ability.json`), and a pack has more.
LEVEL: Final = 2
EMPTY: Final = Inventory()
WISH: Final = "wish"
# What the kernel says when nothing may cost money and nobody has said that this costs none.
_NO_PRICE: Final = "the price of this call is unknown"
# A missing language of the program itself, such as `language:go`.
_LANGUAGE: Final = "language:"
# In these the gate has not begun, so the kit may be started again.
_BEFORE_THE_GATE: Final = frozenset({"staged", "evaluating"})
# The kernel cannot check now, and nothing is known against the pack.
_LATER: Final = frozenset({"ERR_KIT_BUSY", "ERR_KIT_SILENT", "ERR_PAUSED"})


@dataclass(frozen=True, slots=True)
class Grown:
    """One change in the kernel that has passed the kit and waits. Nothing is in use."""

    candidate_id: str
    artifact_id: str
    sha256: str
    # What the owner reads about it, in the language of the case.
    change: str
    # What the kernel has written down about the kit (`ConformanceReceipt`).
    receipt: Json


@dataclass(frozen=True, slots=True)
class NoGrowth:
    """No change comes of it. `why` is for the person, and `code` for a program."""

    code: str
    why: str
    looked: Looked | None = None


Outcome = Grown | NoGrowth


def grow_for(
    system: KernelClient,
    app_home: Path,
    clock: Clock,
    case: Case,
    *,
    writer: ToolWriter,
    wish: str = "",
    inventory: Inventory = EMPTY,
    is_new: bool = False,
    progress: Callable[[str], None] | None = None,
) -> Outcome:
    """One tool pack for the case. `wish` is what the owner said, and it goes to the model and to
    no other place. `is_new`: the owner has seen what is there already, and it is not that."""
    work = _Growth(system, app_home, clock, case, writer, wish.strip(), progress)
    return work.why_not() or work.look(inventory, is_new) or work.grow()


class Growing:
    """What every growth does, whatever it makes: the switches and the words before it begins, and
    the kit after it is proposed. `wish` are the words of the person that it is about."""

    # Whatever the kit refuses is not tried again as it is.
    NO_OF_THE_KIT: Json = {}  # noqa: RUF012
    # What a person reads when it is a tool. Whatever else grows says it in its own words.
    PROTECTED: Say = words.PROTECTED
    PRIVATE: Say = words.PRIVATE
    GOES_ON: Say = words.GOES_ON
    LATER: Say = words.LATER
    FAILED: Say = words.FAILED

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        case: Case,
        artifact_id: str,
        wish: str,
        progress: Callable[[str], None] | None,
    ) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock
        self._case = case
        self._wish = wish
        self._progress = progress
        self._artifact_id = artifact_id
        self._proposer = Proposer(system, app_home, clock)
        self._looked: Looked | None = None

    def _say(self, text: Say, **more: object) -> str:
        return say(text, self._case.language).format(**more)

    def _tell(self, text: Say, **more: object) -> None:
        if self._progress is not None:
            self._progress(self._say(text, **more))

    def _none(self, code: str, text: Say, **more: object) -> NoGrowth:
        return NoGrowth(code, self._say(text, **more), self._looked)

    # ---------- before anything is asked ----------

    def why_not(self) -> NoGrowth | None:
        """What stands against it before anybody has looked for anything."""
        status = self._system.call("guards.killswitch_status")
        # A status that does not say yes twice says no.
        if not (status.get("evolution_enabled") is True and status.get("growth_enabled") is True):
            # Where nobody has switched anything yet there is no file.
            if status.get("fault") not in (None, "missing"):
                return self._none("off", words.OFF_FILE, fault=status["fault"])
            return self._none("off", words.OFF)
        if not is_on(self._system, PROPOSE):
            return self._none("off", words.PROPOSE_OFF)
        at = self._case.at or ""
        if at.startswith(_LANGUAGE):
            return self._none("language", words.LANGUAGE, name=at.removeprefix(_LANGUAGE))
        if (named := protected_in(self._wish)) is not None:
            return self._none("protected", self.PROTECTED, named=named)
        if found := private_in(self._wish):
            if self._case.language == GREEK:
                found = [words.PRIVATE_KINDS.get(kind, kind) for kind in found]
            return self._none("private", self.PRIVATE, found=", ".join(found))
        return None

    def _candidates(self) -> list[Json]:
        return list(self._proposer.candidates_of(self._artifact_id))

    def _made_before(self) -> Outcome | None:
        """The same case is asked for once more. What a stop has left before the kit was done goes
        on, and no model is asked. What has gone further waits for others."""
        for one in self._candidates():
            candidate = one["candidate"]
            name, status = str(candidate["candidate_id"]), candidate["status"]
            if status in (*GONE, "promoted"):
                continue
            decision = self._system.call("promotion.decision", {"candidate_id": name})
            if status in _BEFORE_THE_GATE and decision is None:
                self._tell(self.GOES_ON, candidate=name)
                return self._checked(candidate, None)
            return self._none("waits", words.WAITS, candidate=name)
        return None

    # ---------- the kit ----------

    def _checked(self, candidate: Json, asks: str | None) -> Outcome:
        """The kernel starts the kit itself and writes down what it has found, for the gate. A pack
        that does not pass is rejected with its reasons."""
        name = str(candidate["candidate_id"])
        self._tell(words.CHECKING, candidate=name)
        try:
            receipt: Json = self._system.call("promotion.check_part", {"candidate_id": name})
        except KernelError as problem:
            if problem.code not in _LATER:
                raise
            return self._none("later", self.LATER, why=problem.message)
        self._tell(
            words.CHECKED,
            refused=receipt["negative_refused"],
            total=receipt["negative_total"],
            passed=receipt["checks_passed"],
            checks=receipt["checks_total"],
        )
        if receipt["passed"]:
            [kept] = [x for x in self._candidates() if x["candidate"]["candidate_id"] == name]
            digest, change = str(candidate["candidate_sha256"]), str(kept["contract"]["change"])
            return Grown(name, str(candidate["artifact_id"]), digest, change, receipt)
        why = "; ".join(f"{one['check_id']}: {one['detail']}" for one in receipt["failed"])
        wish: Json = {"command_id": f"{name}.kit", "candidate_id": name, "reason": why[:1000]}
        wish |= self.NO_OF_THE_KIT
        self._system.call("promotion.reject", wish)
        if asks is not None:
            self._over(asks, "ERR_KIT")
        else:
            # A call that was stopped has begun this trial. It is found by its candidate.
            tidy(self._system, self._home, self._clock, self._candidates)
        return self._none("ERR_KIT", self.FAILED, why=why)

    def _over(self, asks: str, why: str) -> None:
        """No candidate comes of this trial, and its money goes back."""
        if asks:
            close(self._system, self._home, asks, why)
            forget(self._home, writes_of(asks))


class _Growth(Growing):
    """One tool pack for one case."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        case: Case,
        writer: ToolWriter,
        wish: str,
        progress: Callable[[str], None] | None,
    ) -> None:
        name = organ_id_of(case.case_id)
        super().__init__(system, app_home, clock, case, name, wish, progress)
        self._writer = writer

    def look(self, inventory: Inventory, is_new: bool) -> NoGrowth | None:
        """What the program has already comes before anything new."""
        if is_new:
            return None
        language = self._case.language
        self._looked = look_first(self._system, self._home, self._capability, inventory, language)
        hit = self._looked.hit
        if hit is None:
            if (near := self._looked.nearest) is not None:
                self._tell(words.NEAREST, name=near.name, reason=near.reason)
            else:
                self._tell(words.LOOKED)
            return None
        self._tell(words.FOUND, name=hit.name)
        return NoGrowth("found", hit.reason, self._looked)

    @property
    def _capability(self) -> str:
        return self._wish or shown(self._case.at or self._case.case_id)

    # ---------- the trial ----------

    def grow(self) -> Outcome:
        choice = least_kind(TOOL)
        assert choice is not None and not choice.refused
        if (made := self._made_before()) is not None:
            return made
        model = self._writer.model
        level = self._system.call("ability.level", model.named())
        # The kernel asks for it too, but only when the model has written and was paid.
        if level["level"] < LEVEL:
            return self._none("level", words.LEVEL, model=model.model_id)
        part = Part(self._artifact_id, ARTIFACT_OF[choice.kind], VERSION, None, {})
        most = Amount.of(self._writer.most_usd, ANSWER_TOKENS, 0.0).times(ANSWERS)
        comparison = self._comparison(most)
        writing = Writing(model.provider_id, model.model_id, most)
        ask = ToolWish(
            capability=self._capability,
            language=self._case.language or "en",
            cause=self._case.cause,
            kind=choice.kind,
        )
        tidy(self._system, self._home, self._clock, self._candidates)
        with self._trial(part, writing) as trial:
            try:
                trial.begin(comparison)
                candidate = self._written(part, trial, ask)
            except Refused as refused:
                return self._refused(refused)
            except EvolveFailure as problem:
                self._over(trial.asks, problem.code)
                text = words.NOT_STARTED if problem.code == NOT_STARTED else words.UNFIT
                return self._none(problem.code, text, why=problem.message)
            except KernelError as problem:
                if problem.retry != "never":
                    # The kernel can do it later: its disk is full, or somebody holds its ledger.
                    raise
                self._over(trial.asks, problem.code)
                return self._none(problem.code, words.REFUSED, why=problem.message)
            except OSError:
                # A full disk or a closed window says nothing against the answer. It is paid and
                # kept, so the trial waits for the same call, or for its last day (`tidy`).
                raise
            except Exception as problem:
                # A mistake of ours. The next call would read the same answer and make it again.
                self._over(trial.asks, type(problem).__name__)
                raise
        return self._checked(candidate, trial.asks)

    def _refused(self, refused: Refused) -> NoGrowth:
        """Why the trial does not begin now, for a person."""
        if refused.kernel == "ERR_COOLDOWN":
            return self._none("cooldown", words.COOLDOWN)
        if self._writer.most_usd is None and _NO_PRICE in refused.why:
            return self._none("no_price", words.NO_PRICE, model=self._writer.model.model_id)
        why = none_for(self._case, refused.code, refused.why).reason
        # It goes on after "nothing was made:".
        return NoGrowth(refused.code, why[0].lower() + why[1:], self._looked)

    def _trial(self, part: Part, writing: Writing) -> Trial:
        provider = self._proposer.provider_of(self._case)
        if provider == NOBODY:
            # A wish has no task that somebody has served. Whoever writes for the owner is a model
            # that the owner uses.
            provider = writing.provider_id
        return Trial(
            self._system, self._home, self._clock, self._case, part, provider, self._candidates,
            writing=writing,
        )  # fmt: skip

    def _comparison(self, beside: Amount) -> Amount:
        """The whole trial of the gate, set aside before anything is asked: a pack that nobody can
        pay to try would wait for ever."""
        whole = self._proposer.comparison_for(self._case, FIX, beside)
        if whole.dollars is None and self._writer.most_usd == 0:
            return replace(whole, dollars=Amount.of(0.0, 0, 0.0).dollars)
        return whole

    # ---------- what the model writes ----------

    def _written(self, part: Part, trial: Trial, ask: ToolWish) -> Json:
        """The pack in the store and before the gate. Until the kit has seen it nothing is said
        about it."""
        self._tell(words.ASKING, model=self._writer.model.model_id)
        pack = pack_of(self._answer(trial, ask))
        self._tell(
            words.ANSWERED,
            names=pack.names,
            positive=len(pack.positive),
            negative=len(pack.negative) + len(pack.ours),
            ours=len(pack.ours),
        )
        language = self._case.language
        tokens = self._tokens(pack, language)
        files = files_for(pack, part.artifact_id, language, tokens)
        says = pack.tools[0]["description"].rstrip(". ")
        what = self._say(words.WHAT, names=pack.names, says=says, tokens=tokens)
        draft = Draft(part, files, what)
        stage(self._system, self._home, draft, self._case.case_id)
        cost = self._proposer.expected_for(self._case, FIX).plus(trial.spent)
        authors, weakness = [self._writer.model.named()], weakness_of(self._case)
        propose(self._system, self._case, draft, trial, authors, cost, weakness=weakness)
        forget(self._home, writes_of(trial.asks))
        return {
            "candidate_id": trial.candidate_id,
            "artifact_id": part.artifact_id,
            "candidate_sha256": draft.sha256,
        }

    def _tokens(self, pack: Pack, language: str | None) -> int:
        text = priced_text(texts_for(pack, language))
        # The kit compares with the upper bound of the same count.
        tokens = int(self._system.call("tokenizer.count", {"text": text})["upper_bound"])
        if tokens > MOST_TOKENS:
            raise EvolveFailure(
                UNFIT, f"its descriptions cost {tokens} tokens, and {MOST_TOKENS} are allowed"
            )
        return tokens

    def _answer(self, trial: Trial, ask: ToolWish) -> str:
        """The answer, kept under the name of its run, so that a stop does not lose it. What it used
        is charged also when its text is of no use."""
        name = writes_of(trial.asks)
        purse, why = trial.purse_of_writer()
        if purse is None or why:
            raise Refused("queued", why)
        each = Amount.of(self._writer.most_usd, ANSWER_TOKENS, 0.0)
        try:
            written, lost = answer_in(
                self._home, name, lambda: self._writer.write(ask), times=ANSWERS
            )
        except LostAnswer:
            purse.settle(name, None, None)
            raise EvolveFailure(
                UNFIT, "its answer was lost twice, because it was stopped"
            ) from None
        except MemoryFailure as problem:
            used = (0, 0.0) if problem.code == NOT_STARTED else (None, None)
            purse.settle(name, *used)
            raise EvolveFailure(problem.code, problem.message) from None
        # Nobody knows what a lost answer has used, so it counts as the most that it can have been.
        tokens = None if written.tokens is None else written.tokens + lost * ANSWER_TOKENS
        dollars = written.cost_usd
        if lost and dollars is not None:
            dollars = None if each.dollars is None else dollars + lost * each.dollars.number
        purse.settle(name, tokens, dollars)
        trial.wrote(Amount.of(dollars, tokens, 0.0))
        return written.text


def case_of_wish(found: Wish) -> Case:
    """The wish is the task that is put right. It has no failed run, so nothing about it is known
    but its name. The words themselves are never written down: only a digest of them is."""
    digest = hashlib.sha256(found.capability.encode()).hexdigest()[:24]
    return Case(
        case_id=f"{WISH}-{digest}",
        kind=WISH,
        cause=CAPABILITY_GAP,
        at=None,
        model_id=None,
        project_type=None,
        language=found.language,
        next_step=GROW,
        occasions=(),
        independent=1,
        of_tasks=0,
        slowed=0,
    )


__all__ = ["NO_TEXT", "Growing", "Grown", "NoGrowth", "Outcome", "case_of_wish", "grow_for"]
