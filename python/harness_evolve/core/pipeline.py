"""From a weakness to a change of the program that is proposed (plan §10.8, H10 "Core change
review", points 1 to 6).

An author writes the tests first and then the code, in a checkout that holds nothing that the change
will be judged with. Between the two steps the tests are started on the old code, because a test
that cannot fail proves nothing. The kernel says of every file whether only a person may change it.
What is left is a candidate like every other one: the kernel lets the judge of the core look at it
(D58), then the comparison and the gate have their turn (`harness_evolve.prove`). A person merges.

After a stop the same call goes on. What the author has answered is kept, and nobody is paid twice.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.check import is_refusal
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import PROGRAM, Git, Tree
from harness_eval.core.room import File, Stand
from harness_eval.core.tests import PASSED, Results, Why, because, language_of, run_tests
from harness_eval.core.tree import entry_of
from harness_eval.gate.policy import load as load_policy
from harness_memory.distill.author import NOT_STARTED, Written
from harness_memory.errors import MemoryFailure
from harness_protocol.client import KernelClient

from harness_evolve.core.orders import PATCH, TESTS, order_for
from harness_evolve.core.slice import Slice, files_for, part_name, slice_of
from harness_evolve.core.workplace import (
    RING0,
    UNFIT,
    Files,
    Workplace,
    as_refusal,
    as_text,
    changes_in,
    close_others,
    from_text,
    guard,
)
from harness_evolve.economics.amounts import Amount
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import Case
from harness_evolve.observe.record import Json
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose.answer import LostAnswer, answer_of, forget
from harness_evolve.propose.operators import Draft, say
from harness_evolve.propose.part import Part
from harness_evolve.propose.proposal import NoProposal, Proposal, Proposer, none_for
from harness_evolve.propose.runs import SESSION, writes_of
from harness_evolve.propose.stage import stage
from harness_evolve.propose.trial import Refused, Trial
from harness_evolve.propose.words import LOST, NOT_COMMITTED
from harness_evolve.propose.writer import Model
from harness_evolve.suites import ROOT

CORE: Final = "core_code"
RING: Final = "ring_1"
# Who writes a change of the program has reached the highest level (Appendix J, J3).
LEVEL: Final = 2
# The version that a change starts from. A package has no number of its own.
BASE_VERSION: Final = "1.0.0"
# One change is one small thing that a person can read.
MOST_CODE: Final = 5
MOST_LINES: Final = 400
MOST_NAMED: Final = 5
TESTS_S: Final = 1800.0
CHANGE: Final = ("Repair {files}", "Διόρθωση σε {files}")


@dataclass(frozen=True, slots=True)
class CoreAuthor:
    """Who writes the change. `write` gets the step, the folder and what is asked for."""

    model: Model
    # The most that both answers together may use.
    most: Amount
    write: Callable[[str, Path, str], Written]


class CorePipeline:
    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        proposer: Proposer,
        author: CoreAuthor,
        *,
        checkout: Path = ROOT,
    ) -> None:
        self._system = system
        self._home = app_home
        self._proposer = proposer
        self._author = author
        self._checkout = checkout
        self._negative = load_policy().rings[RING].negative_tests
        # What is kept of the author until its change is a candidate or nothing.
        self._answers: list[str] = []

    def propose(
        self, case: Case, shown: Reproduction, starts: Iterable[str]
    ) -> Proposal | NoProposal:
        """`starts` names the code that the change is about: files, or folders with all of it."""
        self._proposer.tidy()
        close_others(self._home, open_runs(self._system))
        if (smaller := self._proposer.smaller_one(case)) is not None:
            return none_for(case, "covered", smaller.what)
        git = Git(self._checkout)
        commit = git.commit()
        named = tuple(starts)
        base = git.entries(commit)
        try:
            # What was named itself comes first. Outside of the packages a person changes nearly
            # everything, and that says more than that it is no package.
            guard(self._system, self._checkout, {start.strip("/") for start in named} & base.keys())
            owner, files = files_for(named, base)
            guard(self._system, self._checkout, files)
        except EvolveFailure as problem:
            if problem.code != RING0:
                raise
            return none_for(case, "ring0", problem.message)
        # The kernel takes only a change of what stands in the checkout, and says so when the author
        # has been paid.
        if other := [path for path in files if not _stands(self._checkout / path, base, path)]:
            why = say(NOT_COMMITTED, case.language).format(files=_listed(other))
            return none_for(case, "held", why)
        blobs = dict(git.blobs({base[path].blob for path in files}))
        old = {path: blobs[base[path].blob] for path in files}
        runs = frozenset(path for path in files if base[path].mode == PROGRAM)
        first = Part(part_name(owner), CORE, BASE_VERSION, None, {}, executable=runs)
        before = Draft(first, old, "the code as it is")
        part = Part(first.artifact_id, CORE, BASE_VERSION, before.sha256, old, executable=runs)

        def write(trial: Trial) -> Draft:
            draft = self._written(case, part, trial, commit, named)
            # The store knows it now, so the candidate can name what it starts from.
            stage(self._system, self._home, before, case.case_id)
            return draft

        most, model = self._author.most, self._author.model
        made = self._proposer.by_model(case, shown, part, model, most, write, level=LEVEL)
        for name in self._answers:
            forget(self._home, name)
        return made

    # ---------- the two steps of the author ----------

    def _written(
        self, case: Case, part: Part, trial: Trial, commit: str, starts: tuple[str, ...]
    ) -> Draft:
        name = writes_of(trial.asks)
        purse, why = trial.purse_of_writer()
        if purse is None or why:
            raise Refused("queued", why)
        self._answers = [f"{name}.{step}" for step in (TESTS, PATCH)]
        place, said = Workplace(self._home, name, self._checkout), list[Written]()

        def charge(tokens: int | None, cost_usd: float | None) -> None:
            purse.settle(name, tokens, cost_usd)
            trial.wrote(Amount.of(cost_usd, tokens, 0.0))

        try:
            stand = place.open(commit)
            proofs, code = self._steps(case, part, stand, slice_of(stand, starts), name, said)
        except LostAnswer:
            # Nobody knows what it has used, so all that was set aside for it stays charged.
            charge(None, None)
            raise EvolveFailure(UNFIT, say(LOST, case.language)) from None
        except MemoryFailure as problem:
            # Nobody was asked when the program did not even start.
            charge(*(_used(said) if problem.code == NOT_STARTED else (None, None)))
            raise EvolveFailure(UNFIT, problem.message) from None
        except EvolveFailure:
            charge(*_used(said))
            raise
        finally:
            place.close()
        charge(*_used(said))
        files = dict(part.files)
        for path, file in {**proofs, **code}.items():
            files.pop(path, None)
            if file is not None:
                files[path] = file.data
        return Draft(part, files, say(CHANGE, case.language).format(files=", ".join(sorted(code))))

    def _steps(
        self, case: Case, part: Part, stand: Stand, about: Slice, name: str, said: list[Written]
    ) -> tuple[Files, Files]:
        base = frozenset(stand.files)

        def ask(step: str, proofs: Iterable[str] = ()) -> Files:
            order = order_for(step, case, about, self._negative, proofs)
            answer = answer_of(self._home, f"{name}.{step}", lambda: self._ask(step, stand, order))
            said.append(answer)
            files = from_text(answer.text)
            guard(self._system, self._checkout, files)
            return files

        proofs = ask(TESTS)
        wrong = [
            path for path, file in proofs.items() if file is None or not about.may_prove(path, base)
        ]
        if wrong or not proofs:
            raise EvolveFailure(UNFIT, f"wanted were new tests: {_listed(wrong)}")
        stand.write(proofs)
        if all(how == PASSED for how in self._results(stand, proofs).values()):
            raise EvolveFailure(UNFIT, "every new test passes without the change")
        code = ask(PATCH, sorted(proofs))
        if wrong := [path for path in code if not about.may_touch(path, stand.files)]:
            raise EvolveFailure(UNFIT, f"this belongs to another change: {_listed(wrong)}")
        if not code or len(code) > MOST_CODE or _lines(part.files, code) > MOST_LINES:
            text = f"a change has one to {MOST_CODE} files, and at most {MOST_LINES} lines"
            raise EvolveFailure(UNFIT, text)
        stand.write(code)
        why: Why = {}
        results = self._results(stand, proofs, why)
        if wrong := [f"{test}{because(why, test)}" for test in results if results[test] != PASSED]:
            raise EvolveFailure(UNFIT, f"these tests do not pass with the change: {_listed(wrong)}")
        if (count := sum(map(is_refusal, results))) < self._negative:
            text = f"{self._negative} tests of what is refused are wanted, and there are {count}"
            raise EvolveFailure(UNFIT, text)
        return proofs, code

    def _ask(self, step: str, stand: Stand, order: str) -> Written:
        """The answer is what stands on the disk afterwards, and not what the author says."""
        written = self._author.write(step, stand.tree, order)
        try:
            text = as_text(changes_in(stand))
        except EvolveFailure as problem:
            text = as_refusal(problem)
        return Written(text, written.tokens, written.cost_usd)

    @staticmethod
    def _results(stand: Stand, proofs: Files, why: Why | None = None) -> Results:
        """The new tests, behind the wall of the judge."""
        files = sorted(path for path in proofs if language_of(path) is not None)
        if not files:
            raise EvolveFailure(UNFIT, "no file of the tests has a test in it")
        return run_tests(stand.wall, stand.tree, files, TESTS_S, why)


def _stands(place: Path, base: Tree, path: str) -> bool:
    """Whether a file of the commit is in the checkout, and nothing else in its place."""
    try:
        return entry_of(place, base[path].blob) == base[path]
    except (CoreError, OSError):
        return False


def open_runs(system: KernelClient) -> set[str]:
    wish: Json = {"session_id": SESSION, "open": True, "limit": 500}
    return {run["run_id"] for run in system.call("run.list", wish)["runs"]}


def _used(said: list[Written]) -> tuple[int | None, float | None]:
    """One answer that nobody has counted makes the sum unknown."""
    tokens, costs = [one.tokens for one in said], [one.cost_usd for one in said]
    known, paid = (
        [one for one in tokens if one is not None],
        [one for one in costs if one is not None],
    )
    is_known, is_paid = len(known) == len(said), len(paid) == len(said)
    return sum(known) if is_known else None, sum(paid) if is_paid else None


def _lines(before: Mapping[str, bytes], code: Mapping[str, File | None]) -> int:
    """How many lines came or went."""
    count = 0
    for path, file in code.items():
        texts = [before.get(path, b""), b"" if file is None else file.data]
        old, new = (Counter(text.decode("utf-8", "replace").splitlines()) for text in texts)
        count += (new - old).total() + (old - new).total()
    return count


def _listed(names: Iterable[str]) -> str:
    found = sorted(names)
    more = f" and {len(found) - MOST_NAMED} more" if len(found) > MOST_NAMED else ""
    return ", ".join(found[:MOST_NAMED]) + more if found else "there are none"
