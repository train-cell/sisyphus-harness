"""All live parts together against the last good state (plan §10.4 "Drift check").

Each change was compared only with the version before it, so many small losses can hide there. This
is the whole arena, with the margin of a release, and with tasks that nobody has seen. The kernel
says when it is due and what follows from it. For the same two states it is made once.

After a stop the same call goes on where it was.
"""

from __future__ import annotations

import hashlib
import math
import os
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from datetime import timedelta
from pathlib import Path
from typing import Final

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.task import load_suite
from harness_eval.gate.errors import GateError
from harness_eval.gate.policy import Policy
from harness_eval.gate.policy import load as load_policy
from harness_eval.gate.run import Ground, Subject, declare
from harness_eval.gate.size import attempts_of_drift, size_of_drift
from harness_eval.gate.tasks import OPEN_SUITES, drift_name
from harness_eval.gate.trial import CANDIDATE, EVERY_PART, PRIVATE, REGRESSION, STEADY, Trial, read
from harness_eval.gate.trial import FILE as DECLARATION
from harness_eval.stats import Claim
from harness_eval.usage import PriceTable
from harness_memory.distill.place import keep
from harness_memory.distill.purse import KernelPurse, Need
from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import Clock, utc_text
from harness_evolve.economics.amounts import Amount
from harness_evolve.economics.used import OPEN, Used, used_in
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import version_files
from harness_evolve.propose.runs import LAST_STATES, make_session, purse_for, run_of, submit
from harness_evolve.prove import Tried
from harness_evolve.prove.arm import FILE as ARMS_FILE
from harness_evolve.prove.arm import PLACES, Places, below
from harness_evolve.prove.prover import OVER
from harness_evolve.prove.tasks import batch_of
from harness_evolve.prove.told import Told, read_json
from harness_evolve.suites import largest_limit, tasks_in
from harness_evolve.switches import PROPOSE, is_on

SESSION: Final = "drift-engine"
PAIR: Final = "pair.json"
# The name of a folder whose runs say nothing any more.
ASIDE: Final = "aside-"
AGAIN: Final = "ERR_DRIFT_RUNS"
UNDECIDED: Final = "undecided"
LASTS: Final = timedelta(days=7)
# The contract of a run allows no larger number.
MOST_TOKENS: Final = 100_000_000
HYPOTHESIS: Final = "all live parts together are as good as the last good state"


@dataclass(frozen=True, slots=True)
class Pair:
    """The two states, as the kernel names them, and the runs that compare them."""

    state_id: str
    live_sha256: str
    run_id: str

    @property
    def key(self) -> str:
        text = f"{self.state_id}\n{self.live_sha256}"
        return hashlib.sha256(text.encode()).hexdigest()[:24]


@dataclass(frozen=True)
class _Work:
    trial: Trial
    ground: Ground
    arms: list[Arm]
    places: Places
    old: Mapping[str, bytes]
    new: Mapping[str, bytes]


class Drift:
    """`suites`: the folders with the tasks. Without them it is all that a release needs: the open
    suites, and a batch that nobody has seen. `policy` says how much is done, and whoever does less
    than the rules ask for gets no yes from the kernel, which reads its own rules."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        tried: Tried,
        *,
        suites: tuple[Path, ...] | None = None,
        prices: PriceTable | None = None,
        policy: Policy | None = None,
    ) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock
        self._tried = tried
        self._suites = suites
        self._prices = prices
        self._policy = policy or load_policy()
        self._told = Told(system, clock)

    def check(self) -> Json:
        """Compares when it is due. The answer is the one of `promotion.settle_drift`, or of
        `promotion.drift_check` when there is nothing to do."""
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so nothing is compared")
        lock: Json = {"locks": [{"kind": "resource", "name": "drift check"}], "owner": "evolve"}
        self._system.call("guards.acquire_lock", lock)
        try:
            standing: Json = self._system.call("promotion.drift_check")
            self._tidy(standing)
            known = standing["compared"]
            if standing["due"] is None or (known and known["verdict"] == UNDECIDED):
                return standing
            if known:
                # Somebody has stopped it between the word of the gate and what follows from it.
                return self._settle(standing, known["experiment_id"])
            return self._compare(standing)
        except (ArenaError, GateError, KernelError) as problem:
            text = str(problem).removeprefix(f"{problem.code}: ")
            raise EvolveFailure(problem.code, text) from None
        finally:
            self._system.call("guards.release_lock", lock)

    def _settle(self, standing: Json, experiment_id: str) -> Json:
        wish: Json = {
            "experiment_id": experiment_id,
            "state_id": standing["state"]["state_id"],
            "live_sha256": standing["live_sha256"],
        }
        found: Json = self._system.call("promotion.settle_drift", wish)
        return found

    # ---------- one comparison ----------

    def _compare(self, standing: Json) -> Json:
        folder, pair = self._folder(standing)
        roots = self._suites or self._every_suite(pair)
        each = self._money(pair, roots)
        try:
            folder = self._run(standing, folder, pair, roots, each)
        except (ArenaError, GateError) as problem:
            if problem.code not in OVER:
                raise
            folder = self._folder(standing)[0]
            if folder.name.startswith(OPEN):
                # The new state has done nothing yet, so nobody chooses anything by beginning again.
                self._leave(folder, pair, "its first runs cannot go on")
                raise
            # Only the kernel says what runs are worth that somebody has changed.
        try:
            said = self._settle(standing, folder.name)
        except KernelError as problem:
            if problem.code == AGAIN:
                self._leave(folder, pair, "its runs say nothing any more")
            raise
        self._close(folder, pair, "it is decided")
        return said

    def _run(
        self, standing: Json, folder: Path, pair: Pair, roots: tuple[Path, ...], each: int
    ) -> Path:
        old = self._files(standing["state"]["items"])
        new = self._files(standing["live"])
        places = Places.of(folder)
        places.open(old, new)
        if folder.name.startswith(OPEN):
            good = canonical_sha256(standing["state"]["items"])
            live = canonical_sha256(standing["live"])
            versions = {"baseline": good, "baseline-again": good, CANDIDATE: live}
            arms = self._tried.arms(folder, places, versions)
            subject = Subject(
                candidate_id=pair.state_id,
                artifact_id=EVERY_PART,
                candidate_sha256=live,
                baseline_sha256=good,
                benefit=STEADY,
                money_unknown=self._prices is None and not self._tried.is_paid,
            )
            seed = int(pair.key[-7:], 16)
            size = size_of_drift(self._policy, tasks_in(roots), seed=seed, tokens_each=each)
            ground = self._ground(folder, places, pair, roots)
            trial = declare(ground, arms, size, subject, self._policy)
            # The gate finds it by the name of the experiment.
            folder = folder.rename(folder.with_name(trial.experiment_id))
        trial = read(folder / DECLARATION)
        self._told.register(folder, trial, HYPOTHESIS, self._policy.drift.margin)
        ground = self._ground(folder, places, pair, roots)
        self._told.run(ground, trial, load_arms(folder / ARMS_FILE), REGRESSION)
        places.check(old, new)
        return folder

    def _files(self, items: Mapping[str, str]) -> dict[str, bytes]:
        found: dict[str, bytes] = {}
        for artifact_id, sha256 in items.items():
            wish: Json = {"artifact_id": artifact_id, "sha256": sha256}
            manifest = self._system.call("store.get_manifest", wish)
            found |= below(artifact_id, version_files(self._home, manifest))
        return found

    def _ground(self, folder: Path, places: Places, pair: Pair, roots: tuple[Path, ...]) -> Ground:
        return Ground(
            folder=folder,
            roots={REGRESSION: roots},
            tmp_base=Path(places.attempts),
            host_env=dict(os.environ),
            prices=self._prices,
            is_live=self._tried.is_live,
            stops=lambda: self._before_an_attempt(folder, pair),
        )

    def _before_an_attempt(self, folder: Path, pair: Pair) -> str | None:
        self._told.so_far(folder)
        return self._stops(pair)

    def _stops(self, pair: Pair) -> str | None:
        """Asked before each attempt: why nobody goes on with this comparison now."""
        if not self._system.call("guards.killswitch_status")["evolution_enabled"]:
            return "the owner has switched changes off"
        if not is_on(self._system, PROPOSE):
            return f"{PROPOSE} is off"
        if self._system.call("promotion.drift_check")["live_sha256"] != pair.live_sha256:
            return "other versions are live now"
        run = run_of(self._system, pair.run_id)
        if run is None or run["state"] in LAST_STATES or self._is_late(run):
            return "the time of this comparison is over"
        return None

    # ---------- the tasks ----------

    def _every_suite(self, pair: Pair) -> tuple[Path, ...]:
        """With too few families of tasks nobody could say yes, so nothing is spent."""
        count = self._policy.private.families
        name = drift_name(pair.state_id, pair.live_sha256)
        roots = (*OPEN_SUITES, batch_of(self._home, PRIVATE, name, count))
        families = {task.spec.family for root in roots for task in load_suite(root).tasks}
        least = Claim.RELEASE.families_at_least()
        if len(families) < least:
            text = f"{least} families of tasks are needed, and there are {len(families)}"
            raise EvolveFailure("ERR_DRIFT_TASKS", text)
        return roots

    # ---------- the folder ----------

    def _folder(self, standing: Json) -> tuple[Path, Pair]:
        """The folder of these two states, and a new one when there is none."""
        wanted = Pair(standing["state"]["state_id"], standing["live_sha256"], "")
        for folder, pair in self._folders():
            if pair.key == wanted.key:
                return folder, self._with_time(folder, pair)
        folder = self._home / "evals" / "trials" / f"{OPEN}drift-{wanted.key}"
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        return folder, self._with_time(folder, wanted)

    def _folders(self) -> list[tuple[Path, Pair]]:
        places = sorted((self._home / "evals" / "trials").glob(f"*/{PAIR}"))
        return [
            (place.parent, Pair(**read_json(place)))
            for place in places
            if not place.parent.name.startswith(ASIDE)
        ]

    def _with_time(self, folder: Path, pair: Pair) -> Pair:
        """The run that has the money. When its time is over the next one goes on."""
        number = 0
        name = pair.run_id or f"drift-{pair.key}-{number}"
        while (run := run_of(self._system, name)) is not None:
            if run["state"] not in LAST_STATES and not self._is_late(run):
                break
            self._charge(folder, Pair(pair.state_id, pair.live_sha256, name), "its time is over")
            number += 1
            name = f"drift-{pair.key}-{number}"
        found = Pair(pair.state_id, pair.live_sha256, name)
        keep(folder / PAIR, asdict(found))
        return found

    def _leave(self, folder: Path, pair: Pair, why: str) -> None:
        """What was used is charged, and the runs stay as they are. The next call makes others."""
        self._close(folder, pair, why)
        number = len(list(folder.parent.glob(f"{ASIDE}*")))
        folder.rename(folder.with_name(f"{ASIDE}{number}-{folder.name}"))

    def _tidy(self, standing: Json) -> None:
        """Comparisons that nobody goes on with, because other versions are live by now."""
        state = standing["state"]
        now = Pair("" if state is None else state["state_id"], standing["live_sha256"], "")
        for folder, pair in self._folders():
            if pair.key != now.key and (folder / PLACES).is_file():
                self._close(folder, pair, "other versions are live now")

    def _close(self, folder: Path, pair: Pair, why: str) -> None:
        self._charge(folder, pair, why)
        if (folder / PLACES).is_file():
            Places.of(folder).close()
            (folder / PLACES).unlink()

    # ---------- the money ----------

    def _is_late(self, run: Json) -> bool:
        return bool(run["contract"]["deadline_utc"] < utc_text(self._clock.now()))

    def _money(self, pair: Pair, roots: tuple[Path, ...]) -> int:
        """Sets the whole comparison aside before anything of it is made. The answer is how many
        tokens each attempt may use."""
        attempts = attempts_of_drift(self._policy, tasks_in(roots))
        each = min(largest_limit(roots), MOST_TOKENS // attempts)
        if run_of(self._system, pair.run_id) is None:
            make_session(self._system, SESSION)
            most = Amount.of(self._price(each), each).times(attempts)
            ends = utc_text(self._clock.now() + LASTS)
            names = [str(self._tried.arm.get("model_id", "")).partition("/")[0]]
            submit(
                self._system,
                SESSION,
                pair.run_id,
                HYPOTHESIS,
                most,
                names,
                ends,
                origin="evolve_trial",
            )
        run = run_of(self._system, pair.run_id)
        assert run is not None
        if why := self._set_aside(self._purse(run), run):
            raise EvolveFailure("ERR_NO_MONEY", why)
        return each

    def _price(self, tokens: int) -> float | None:
        """The most that so many tokens of the model can cost. None when nobody knows."""
        if not self._tried.is_paid:
            return 0.0
        price = None if self._prices is None else self._prices.prices.get(self._model)
        if price is None:
            return None
        rates = [price.input_per_mtok, price.cached_per_mtok, price.output_per_mtok]
        written = price.cache_write_per_mtok
        if isinstance(written, Mapping):
            rates += written.values()
        elif written is not None:
            rates.append(written)
        return math.ceil(max(rates) * tokens) / 1e6

    @property
    def _model(self) -> str:
        return str(self._tried.arm.get("model_id", ""))

    def _purse(self, run: Json) -> KernelPurse:
        [provider] = run["contract"]["privacy"]["allowed_providers"]
        return purse_for(self._system, run["contract"]["run_id"], provider, None)

    def _set_aside(self, purse: KernelPurse, run: Json) -> str:
        caps = run["contract"]["caps"]
        return purse.set_aside(PAIR, Need(caps["max_tokens"], caps.get("max_cost_usd")))

    def _charge(self, folder: Path, pair: Pair, why: str) -> None:
        """What was used up to now. It happens once, and the rest is free again."""
        run = run_of(self._system, pair.run_id)
        if run is None or run["state"] in LAST_STATES:
            return
        purse = self._purse(run)
        used: Used = used_in(folder)
        if not self._set_aside(purse, run):
            try:
                purse.settle(PAIR, used.tokens, used.cost_usd)
            except KernelError as problem:
                if problem.code != "ERR_COMMAND_CONFLICT":
                    raise
        wish: Json = {"command_id": f"{pair.run_id}.end", "run_id": pair.run_id, "reason": why}
        self._system.call("run.cancel", wish)
