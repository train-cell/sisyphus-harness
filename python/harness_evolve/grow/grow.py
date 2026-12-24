"""From a gap that stays to one new plugin in the store, or to the reason why there is none (plan
§10.7, §12, H3, H10).

The order is fixed, and the first no ends it: the killswitch of growth, the switch of proposals,
the look for what already exists, the least powerful kind, the leftovers of a stop, the trial and
its money, the text of the model, the kit, the store, and at last the kernel's proposal. A growth
changes nothing that is in use: it stages one version and waits for a person.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Final

from harness_memory.distill.author import NOT_STARTED, Written
from harness_memory.errors import MemoryFailure
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import Amount, number_of
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.kinds import ARTIFACT_OF, TOOL, least_kind, protected_in
from harness_evolve.grow.look import RESTORE, Inventory, Looked, look_first, named_by
from harness_evolve.grow.plugin import (
    Judged,
    ToolWish,
    ToolWriter,
    files_of,
    folder_for,
    judge,
    organ_id_of,
)
from harness_evolve.grow.record import remember
from harness_evolve.grow.trigger import Trigger
from harness_evolve.observe.cases import GAP, GROW, Case, open_cases
from harness_evolve.observe.diagnose import CAPABILITY_GAP
from harness_evolve.observe.observer import Observer
from harness_evolve.observe.record import Json
from harness_evolve.propose.answer import LostAnswer, answer_of
from harness_evolve.propose.operators import Draft, Say, say
from harness_evolve.propose.part import Part
from harness_evolve.propose.proposal import Proposer
from harness_evolve.propose.runs import NOBODY, tidy, writes_of
from harness_evolve.propose.stage import stage
from harness_evolve.propose.trial import Refused, Trial, Writing
from harness_evolve.propose.words import SOLVED, undo
from harness_evolve.propose.writer import UNFIT
from harness_evolve.switches import PROPOSE, is_on

# The most that the answer of the model may use, in tokens. The money is the owner's limit.
MOST_TOKENS: Final = 30_000
# The comparison of the gate is not budgeted here: it is run and paid for by the gate (M4.3).
COMPARISON: Final = Amount.of(0.0, 0, 0.0)
EMPTY: Final = Inventory(tools=(), commands=(), flags=(), guides=())
# What is missing, for a person. The words of the owner are never written into the contract: a
# wish says only that a tool was asked for.
_MISSING: Final[Say] = (
    "In {independent} independent tasks of the last 30 days a tool was missing: {at}.",
    "Σε {independent} ανεξάρτητες δουλειές των τελευταίων 30 ημερών έλειπε ένα εργαλείο: {at}.",
)
_ASKED: Final[Say] = (
    "In {independent} independent requests the owner asked for a tool that does not exist yet.",
    "Σε {independent} ανεξάρτητα αιτήματα ο κάτοχος ζήτησε ένα εργαλείο που δεν υπάρχει ακόμα.",
)
_RESTORE: Final[Say] = (
    "An archived plugin answers it. To put it back, the owner runs: grow --restore {ref}",
    "Ένα αρχειοθετημένο εργαλείο το απαντά. Για να επανέλθει, ο κάτοχος τρέχει: "
    "grow --restore {ref}",
)
STOPPED: Final = "ERR_STOPPED"
RESTORE_CODE: Final = "restore"
COOLDOWN_CODE: Final = "cooldown"
NO_FIX_CODE: Final = "no_fix"
# A change must name a task that it puts right (crates/harness-ledger/src/evolution/proposals.rs,
# check_fixes). A wish has none: it is refused before anything is asked or any trial begins.
_NO_FIX: Final[Say] = (
    "No failing task of yours is behind this wish, so there is nothing yet that a plugin would put "
    "right. The kernel asks a change to name such a task. Nothing was asked and no trial began.",
    "Καμία αποτυχημένη εργασία σου δεν είναι πίσω από αυτή την επιθυμία, "
    "οπότε δεν υπάρχει ακόμα τι "
    "να διορθώσει ένα πρόσθετο. Ο πυρήνας ζητά από μια αλλαγή να ονομάζει μια τέτοια εργασία. "
    "Δεν ζητήθηκε τίποτα και δεν ξεκίνησε δοκιμή.",
)
# The kernel's cooldown (ERR_COOLDOWN, crates/harness-guards/src/loops.rs) counts every trial that
# began, from its beginning: a stop of the person after the trial began counts, because the
# kernel cannot tell it from a failure. A stop before the trial begins creates no trial.
_COOLDOWN: Final[Say] = (
    "This part had an attempt in the last 24 hours, and a stopped attempt counts as one. Try it "
    "again 24 hours after that attempt began. Your own stop counts too: the kernel's code is "
    "ERR_COOLDOWN.",
    "Αυτό το κομμάτι είχε δοκιμή τις τελευταίες 24 ώρες, και μια δοκιμή που σταμάτησε μετράει "
    "κι αυτή. Ξαναδοκίμασε 24 ώρες μετά την αρχή της. Και το δικό σου σταμάτημα μετράει: ο κωδικός "
    "του πυρήνα είναι ERR_COOLDOWN.",
)
# The steps that a person sees while it works, in the language of the case.
_STEP_FOUND: Final[Say] = (
    "looked: {name} already does it",
    "κοίταξα: το {name} το κάνει ήδη",
)
_STEP_LOOKED: Final[Say] = (
    "looked: nothing the program has does it",
    "κοίταξα: το πρόγραμμα δεν έχει τίποτα που να το κάνει",
)
_STEP_ASKED: Final[Say] = (
    "asked the model for the plugin, and it answered",
    "ζήτησα από το μοντέλο το πρόσθετο, και απάντησε",
)
_STEP_CHECKED: Final[Say] = (
    "checked with {total} negative cases: {refused} refused, {positive} positive accepted",
    "έλεγξα με {total} αρνητικές περιπτώσεις: απορρίφθηκαν {refused}, δέχτηκα {positive} θετικές",
)
_STEP_PROPOSED: Final[Say] = (
    "proposed as {candidate}, not in use; a person decides",
    "πρότεινα ως {candidate}, χωρίς χρήση· αποφασίζει ο κάτοχος",
)
PROTECTED: Final = "ERR_PROTECTED"
# A plugin's program is the only file that runs; the rest is read.
_EXECUTABLE: Final = frozenset({"entry.mjs"})
_WHAT: Final[Say] = (
    "A new tool for {capability}, which the kit has judged",
    "Νέο εργαλείο για {capability}, που το έκρινε το kit",
)
# The kit's judgement is reported by its failed checks, and the kernel's by its codes: the words of
# a person are never a reason.
KIT_REFUSED: Final = "ERR_KIT_REFUSED"
OFF: Final = "off"


@dataclass(frozen=True, slots=True)
class Grown:
    """One change in the kernel, staged and waiting for a person. Nothing is in use."""

    candidate_id: str
    artifact_id: str
    sha256: str
    trial_id: str
    judged: Judged
    kept: dict[str, object]


@dataclass(frozen=True, slots=True)
class NoGrowth:
    """No change comes of it. `code` is the reason, and `why` is what the kernel or the kit said."""

    code: str
    why: str
    looked: Looked | None = None


Outcome = Grown | NoGrowth


_OFF_FILE: Final[Say] = (
    "growth is switched off, because the kill switch file cannot be read ({fault}), "
    "so nothing is grown",
    "η αύξηση είναι κλειστή, επειδή το αρχείο του διακόπτη δεν διαβάζεται ({fault}), "
    "άρα δεν φτιάχνεται τίποτα",
)
_OFF: Final[Say] = (
    "growth is switched off, so nothing is grown",
    "η αύξηση είναι κλειστή, άρα δεν φτιάχνεται τίποτα",
)
_PROPOSE_OFF: Final[Say] = (
    "evolve.propose is switched off, so nothing is grown",
    "το evolve.propose είναι κλειστό, άρα δεν φτιάχνεται τίποτα",
)


def growth_status(system: KernelClient) -> Json:
    """Both switches of the kernel's kill switch, and the fault of its file when it has one."""
    found: Json = system.call("guards.killswitch_status")
    return found


def _off_why(status: Json, language: str | None) -> str:
    """Why growth is off, in the case's language. A file that cannot be read names its fault."""
    if status.get("fault"):
        return say(_OFF_FILE, language).format(fault=status["fault"])
    return say(_OFF, language)


def grow_for(
    system: KernelClient,
    app_home: Path,
    clock: Clock,
    case: Case,
    *,
    writer: ToolWriter,
    kernel_bin: Path,
    wish: str = "",
    inventory: Inventory = EMPTY,
    progress: Callable[[str], None] | None = None,
) -> Outcome:
    """One plugin for the case, or the reason why there is none. `wish` is what the owner said, and
    it is their words: it goes to the model and to no other place."""
    status = growth_status(system)
    # Both switches must say yes: a status that does not say so fails closed.
    if not (status.get("evolution_enabled") is True and status.get("growth_enabled") is True):
        return NoGrowth(OFF, _off_why(status, case.language))
    if not is_on(system, PROPOSE):
        return NoGrowth(OFF, say(_PROPOSE_OFF, case.language))
    capability = wish.strip() or case.at or case.case_id
    if (named := protected_in(capability)) is not None:
        return NoGrowth(PROTECTED, f"the wish names {named}, which only a person changes")
    looked = look_first(system, app_home, capability, inventory)

    def tell(text: str) -> None:
        if progress is not None:
            progress(text)

    if looked.hit is not None:
        tell(say(_STEP_FOUND, case.language).format(name=looked.hit.name))
    else:
        tell(say(_STEP_LOOKED, case.language))
    if looked.hit is not None and looked.hit.action == RESTORE:
        why = say(_RESTORE, case.language).format(ref=looked.hit.ref)
        return NoGrowth(RESTORE_CODE, why, looked)
    if looked.hit is not None:
        return NoGrowth("found", looked.hit.reason, looked)
    if not case.occasions:
        return NoGrowth(NO_FIX_CODE, say(_NO_FIX, case.language), looked)
    choice = least_kind(TOOL)
    if choice is None or choice.refused:
        return NoGrowth("not_built", choice.refused if choice else "no kind does it", looked)
    artifact_id = organ_id_of(case.case_id)
    proposer = Proposer(system, app_home, clock)

    def candidates() -> list[Json]:
        return list(proposer.candidates_of(artifact_id))

    tidy(system, app_home, clock, candidates)
    part = Part(artifact_id, ARTIFACT_OF[choice.kind], "1.0.0", None, {}, executable=_EXECUTABLE)
    most = Amount.of(writer.most_usd, MOST_TOKENS, 0.0)
    model = writer.model
    writing = Writing(model.provider_id, model.model_id, most)
    ask = ToolWish(
        capability=capability, language=case.language or "en", cause=case.cause, kind=choice.kind
    )
    try:
        with Trial(
            system, app_home, clock, case, part, NOBODY, candidates, writing=writing
        ) as trial:
            outcome = _grow(
                system, app_home, case, part, trial, writer, ask, kernel_bin, looked, tell
            )
    except Refused as refused:
        return NoGrowth(refused.code, _refused_why(refused, case), looked)
    if isinstance(outcome, Grown):
        remember(app_home, outcome.artifact_id, capability, case.language)
    return outcome


def _grow(
    system: KernelClient,
    app_home: Path,
    case: Case,
    part: Part,
    trial: Trial,
    writer: ToolWriter,
    ask: ToolWish,
    kernel_bin: Path,
    looked: Looked,
    tell: Callable[[str], None],
) -> Outcome:
    try:
        trial.begin(COMPARISON)
    except Refused as refused:
        return NoGrowth(refused.code, _refused_why(refused, case), looked)
    try:
        files = _written(app_home, trial, writer, ask)
        tell(say(_STEP_ASKED, case.language))
        folder = folder_for(app_home, part.artifact_id, ask, files)
        scratch = app_home / "grow" / part.artifact_id
        scratch.mkdir(mode=0o700, parents=True, exist_ok=True)
        judged = judge(folder, scratch, kernel_bin)
        tell(
            say(_STEP_CHECKED, case.language).format(
                total=judged.negative_total,
                refused=judged.negative_refused,
                positive=judged.positive_accepted,
            )
        )
        if not judged.passed:
            trial.end(KIT_REFUSED)
            return NoGrowth(KIT_REFUSED, ", ".join(judged.failed) or "the kit refused", looked)
        what = say(_WHAT, case.language).format(capability=_shown(ask.capability))
        draft = Draft(part, _folder_files(folder), what)
        stage(system, app_home, draft, case.case_id)
        outcome = _propose(system, case, part, draft, trial, writer, judged, looked)
        if isinstance(outcome, Grown):
            tell(say(_STEP_PROPOSED, case.language).format(candidate=outcome.candidate_id))
        return outcome
    except EvolveFailure as problem:
        trial.end(problem.code)
        return NoGrowth(problem.code, problem.message, looked)
    except Refused as refused:
        trial.end(refused.code)
        return NoGrowth(refused.code, _refused_why(refused, case), looked)
    except KeyboardInterrupt:
        # The owner stopped it: the trial ends with its reason, and `with` lets the lock go.
        trial.end(STOPPED)
        raise


def _shown(name: str) -> str:
    """The name of a gap or of a tool as a person reads it: the observer's `tool:` prefix is for the
    observer, and the model and the kernel get the name itself."""
    return name.removeprefix("tool:")


def _refused_why(refused: Refused, case: Case) -> str:
    """The reason for a person. A cooldown is said in the language of the case, with its code."""
    if refused.code == COOLDOWN_CODE:
        return say(_COOLDOWN, case.language)
    return refused.why


def _weakness_of(case: Case) -> str:
    if case.at is None:
        return say(_ASKED, case.language).format(independent=case.independent)
    return say(_MISSING, case.language).format(independent=case.independent, at=_shown(case.at))


def open_gaps(system: KernelClient, clock: Clock) -> list[Case]:
    """The open gaps with occasions, most occasions first. The observer reads the runs that ended
    since its last look first, as the trigger does, so a run that ended a moment ago is counted."""
    Observer(system, clock).look()
    return [one for one in open_cases(system, clock).cases if one.kind == GAP and one.occasions]


def gap_case_named(system: KernelClient, clock: Clock, wish: str, language: str) -> Case | None:
    """The open gap with the most occasions that the owner's words name, or None. A wish names a
    gap only when every word of it is in the name of the missing tool (`look.named_by`); the
    underscores of a tool's name are spaces to a person."""
    gaps = open_gaps(system, clock)
    names = [_shown(one.at or "").replace("_", " ") for one in gaps]
    named = named_by(system, wish, names)
    if not named:
        return None
    # A gap has no language of its own: the person's words say which one they speak.
    chosen = next(one for one, name in zip(gaps, names, strict=True) if name == named[0])
    return replace(chosen, language=language)


def case_of_wish(found: Trigger) -> Case:
    """The case of the owner's wish: one independent request with no example. The kit and the
    kernel judge the plugin itself; the wish is never written into what the kernel keeps."""
    digest = hashlib.sha256(found.capability.encode()).hexdigest()[:24]
    return Case(
        case_id=f"wish-{digest}",
        kind="wish",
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


def _written(app_home: Path, trial: Trial, writer: ToolWriter, ask: ToolWish) -> dict[str, bytes]:
    """The answer of the model, kept under the name of its run, so that a stop does not ask twice.
    What it used is charged also when its text is of no use."""
    name = writes_of(trial.asks)
    purse, why = trial.purse_of_writer()
    if purse is None or why:
        raise Refused("queued", why)
    try:
        written: Written = answer_of(app_home, name, lambda: writer.write(ask))
    except LostAnswer:
        purse.settle(name, None, None)
        raise EvolveFailure(UNFIT, "the answer was lost when the program stopped") from None
    except MemoryFailure as problem:
        used = (0, 0.0) if problem.code == NOT_STARTED else (None, None)
        purse.settle(name, *used)
        raise EvolveFailure(UNFIT, problem.message) from None
    purse.settle(name, written.tokens, written.cost_usd)
    trial.wrote(Amount.of(written.cost_usd, written.tokens, 0.0))
    return files_of(written.text)


def _folder_files(folder: Path) -> dict[str, bytes]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }


def _propose(
    system: KernelClient,
    case: Case,
    part: Part,
    draft: Draft,
    trial: Trial,
    writer: ToolWriter,
    judged: Judged,
    looked: Looked,
) -> Outcome:
    """The kernel's proposal: refused, or kept as one candidate that waits for a person."""
    candidate_id = trial.candidate_id
    model = writer.model
    spent = trial.spent
    wish: Json = {
        "trial_id": trial.trial_id,
        "cluster_id": case.case_id,
        "artifact_id": part.artifact_id,
        "sha256": draft.sha256,
        "baseline_sha256": None,
        "authors": [
            {
                "provider_id": model.provider_id,
                "model_id": model.model_id,
                "version": model.version,
                "quantization": model.quantization,
            }
        ],
        "contract": {
            "candidate_id": candidate_id,
            "mode": "organic_growth",
            "weakness": _weakness_of(case),
            "change": draft.what,
            "expected_fixes": [
                {"task_id": one.task_id, "outcome": say(SOLVED, case.language)}
                for one in case.occasions
            ],
            "expected_risks": [],
            # Nobody has measured the change yet, and a guess would look like a number.
            "expected_cost_delta": None,
            "expected_time_delta": None,
            "undo": undo(part, case.language),
        },
        "economics": {
            "candidate_id": candidate_id,
            "trial_cost_usd": number_of(spent.dollars),
            "trial_cost_tokens": number_of(spent.tokens),
            "trial_cost_minutes": number_of(spent.minutes),
            "expected_saving_30d_usd": None,
            "expected_saving_30d_tokens": None,
            "expected_saving_30d_minutes": None,
            "measured_saving_30d_usd": None,
            "measured_saving_30d_tokens": None,
            "measured_saving_30d_minutes": None,
            # A missing tool makes the work fail: the reason is correctness, not a saving.
            "exempt_reason": "correctness",
        },
    }
    try:
        kept = system.call("promotion.propose", wish)
    except KernelError as problem:
        trial.end(problem.code)
        return NoGrowth(problem.code, problem.message, looked)
    return Grown(
        candidate_id=candidate_id,
        artifact_id=part.artifact_id,
        sha256=draft.sha256,
        trial_id=trial.trial_id,
        judged=judged,
        kept=kept,
    )


def restore_organ(owner: KernelClient, artifact_id: str) -> Json:
    """The owner's yes to put an archived plugin back: the kernel's own store call (plan §12). The
    kernel refuses a plugin that is not archived, and nothing else of the program is touched."""
    found: Json = owner.call("store.restore_organ", {"artifact_id": artifact_id})
    return found
