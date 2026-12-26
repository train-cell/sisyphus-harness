"""The flag lab: which switches of the program help a model (plan §10.2, §4 rules 6 and 7, D43).

One search for one model. It is a trial like every other one: the kernel admits it, its money is
set aside before the first run, and it ends with one proposed change or with none. The change is
the whole set of switches for this model, because the set is what was measured. The gate decides
about it, and until then nothing in use is another one.
"""

from __future__ import annotations

import secrets
import tempfile
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.task import load_suite
from harness_eval.gate.policy import load as load_policy
from harness_eval.usage import PriceTable
from harness_memory.distill.place import keep
from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.economics.amounts import NOTHING, Amount
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab.bench import ArenaBench, Budget, suite_of
from harness_evolve.flaglab.catalogue import file_of, why_left_out
from harness_evolve.flaglab.report import Report, change_text, why_none
from harness_evolve.flaglab.search import HELPS, Found, NoRoom, search
from harness_evolve.observe.cases import CHANGE, Case, tasks_of
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import POLICY, Part, part_of
from harness_evolve.propose.proposal import Proposal, Proposer, Searched
from harness_evolve.propose.rank import saving_of
from harness_evolve.propose.runs import LAST_STATES, is_late, run_of, search_folder
from harness_evolve.propose.standing import (
    FILE,
    TRIED,
    Standing,
    rows_of,
    standing_of,
    switches_id,
)
from harness_evolve.propose.words import UNMEASURED
from harness_evolve.prove.arm import Tried
from harness_evolve.prove.told import Told, read_json
from harness_evolve.suites import OPEN_SUITE
from harness_evolve.switches import PROPOSE, is_on

KIND: Final = "search"
PLACE: Final = "place.json"
REPORT: Final = "report.json"


@dataclass(frozen=True)
class Lab:
    """`only` limits the search to these switches. `is_only_told`: the person wants to know, and
    nothing is proposed."""

    system: KernelClient
    app_home: Path
    clock: Clock
    tried: Tried
    budget: Budget
    prices: PriceTable | None = None
    suite: Path = OPEN_SUITE
    seed: int = 0
    only: tuple[str, ...] = ()
    language: str = "en"
    is_only_told: bool = False

    def search(self) -> Report:
        """After a stop the same call goes on where it was, and makes no run twice."""
        model_id = self.tried.arm.get("model_id")
        if not isinstance(model_id, str) or not model_id:
            raise EvolveFailure("ERR_ARM", "the arm does not say which model it works with")
        if self.tried.is_paid and self.budget.dollars is None:
            text = "this model costs money, so say how many dollars the search may use"
            raise EvolveFailure("ERR_BUDGET", text)
        for flag in self.only:
            if flag not in TRIED:
                why = why_left_out(flag) or ("no switch has this name", "")
                raise EvolveFailure("ERR_FLAG", f"{flag} is not tried: {why[0]}")
        if not is_on(self.system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is tried")
        part = part_of(self.system, self.app_home, switches_id(model_id), POLICY)
        standing = standing_of(rows_of(self.system), part.files, model_id)
        free = [flag for flag in standing.free if not self.only or flag in self.only]
        if not free:
            raise EvolveFailure("ERR_FLAG", "you have decided about all of these for this model")
        report = Report(model_id=model_id, standing=standing, asked=tuple(free))
        case = self._case(model_id, free, standing)
        made = Proposer(self.system, self.app_home, self.clock).search(
            case,
            part,
            self.budget.amount,
            lambda asks: self._find(asks, case, part, free, report),
            is_free=not self.tried.is_paid,
            is_only_told=self.is_only_told,
        )
        if isinstance(made, Proposal):
            report.candidate_id = made.candidate_id
        else:
            report.code, report.why_none = made.code, made.reason
        if report.folder is not None:
            keep(report.folder / REPORT, report.as_json())
        return report

    def _case(self, model_id: str, free: Collection[str], standing: Standing) -> Case:
        """The question of this search. Asked again it is the same one, so the kernel counts how
        often it was tried. Other switches, other tasks or another state make a new question."""
        about = {
            "model_id": model_id,
            "free": sorted(free),
            "suite": suite_of(self.suite).digest,
            "own": dict(sorted(standing.own.items())),
            "seed": self.seed,
        }
        tasks = tasks_of(self.system, self.clock, model_id)
        return Case(
            case_id=f"flags-{canonical_sha256(about)[:32]}",
            kind=KIND,
            cause=UNMEASURED,
            at=None,
            model_id=model_id,
            project_type=None,
            language=self.language,
            next_step=CHANGE,
            occasions=tasks,
            independent=len({one.conversation for one in tasks}),
            of_tasks=len(tasks),
            slowed=0,
        )

    def _find(
        self, asks: str, case: Case, part: Part, free: Collection[str], report: Report
    ) -> Searched:
        folder = search_folder(self.app_home, asks)
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        report.folder = folder
        places = _places(folder)
        model_id, standing = report.model_id, report.standing
        bench = ArenaBench(
            told=Told(self.system, self.clock),
            folder=folder,
            places=places,
            tried=self.tried,
            model_id=model_id,
            suite_root=self.suite,
            budget=self.budget,
            policy=load_policy(),
            seed=self.seed,
            stops=lambda: self._stops(asks, part),
            prices=self.prices,
        )
        fixed = frozenset(flag for flag, is_on in standing.own.items() if is_on)
        found = report.found
        try:
            bench.measure()
            search(bench, free, standing.now - fixed, self.seed, found, fixed=fixed)
        except NoRoom as problem:
            report.ended_early = str(problem) or "the budget has no room for the next comparison"
        report.listen(bench)
        remove_tree(places)
        return self._searched(case, part, found, report)

    def _searched(self, case: Case, part: Part, found: Found, report: Report) -> Searched:
        last = found.last
        if last is None or last.word != HELPS or last.upper is None:
            return Searched(None, why_none(report, self.language), NOTHING)
        # A switch that nobody has tried stays as it is, because this set was not measured with it.
        now = report.standing.now
        tried = set(found.tried)
        on = frozenset(flag for flag in TRIED if flag in (last.on if flag in tried else now))
        files = {FILE: file_of(report.model_id, on)}
        what = change_text(on, now, self.language)
        usual = saving_of(case)
        # What the bound of the measurement leaves, and not its best guess.
        saved = None if usual.tokens is None else int(usual.tokens.number * (1 - last.upper))
        dollars = None if usual.dollars is None else usual.dollars.number * (1 - last.upper)
        better = tuple(sorted(task.spec.id for task in load_suite(self.suite).tasks))
        return Searched(Draft(part, files, what), "", Amount.of(dollars, saved, 0.0), better)

    def _stops(self, asks: str, part: Part) -> str | None:
        """Asked before each attempt: why nobody goes on now."""
        switch = "growth" if part.sha256 is None else "evolution"
        if not self.system.call("guards.killswitch_status")[f"{switch}_enabled"]:
            return "the owner has switched changes off"
        if not is_on(self.system, PROPOSE):
            return f"{PROPOSE} is off"
        run = run_of(self.system, asks)
        if run is None or run["state"] in LAST_STATES or is_late(self.system, self.clock, asks):
            return "the time of this search is over"
        return None


def _places(folder: Path) -> Path:
    """Below the temporary folder of the system, with a name that nobody can guess. After a stop it
    is the same one, because the arena goes on only with the same commands."""
    kept = folder / PLACE
    if not kept.is_file():
        root = Path(tempfile.gettempdir()).resolve() / f"harness-{secrets.token_hex(16)}"
        keep(kept, {"root": str(root)})
    told: Json = read_json(kept)
    return Path(told["root"])
