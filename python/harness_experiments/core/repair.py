"""One mistake on its way (plan §10.8): it is put into a copy of the program, a person meets it, the
harness proposes a change of its own code, and the judge, the comparison and the gate give their
word. What was accepted the person merges, and then the same work is done again.

Every step is written down when it is done, so after a stop the same command goes on where it was.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import time
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, replace
from functools import partial
from pathlib import Path
from typing import Final

from harness_eval.arena.journal import write_atomically
from harness_eval.core.objects import Git
from harness_eval.core.room import NAMED
from harness_eval.gate.tasks import OPEN_SUITES
from harness_protocol.client.client import KernelClient

from harness_experiments.core.cases import B3, FOLDER, Case, Cases, Forbidden
from harness_experiments.core.checkout import build, commit, is_compiled
from harness_experiments.core.held import ask_held_back
from harness_experiments.core.learned import learn
from harness_experiments.core.quality import measured
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, kernel_binary, serving
from harness_experiments.pilot import summary
from harness_experiments.pilot.learning import BEFORE, REST_S, RESTS, SEED, WEAKNESS, Bench, Steps
from harness_experiments.pilot.person import Json, Person, Talk, Work, node
from harness_experiments.pilot.stories import E6

AUTHOR: Final = FOLDER / "author.ts"
CRITIC: Final = FOLDER / "critic.ts"
MODEL: Final = "small-strays"
MOST_TOKENS: Final = 200_000
# A setting, a skill and some rules: there are never more smaller changes for one case.
MOST_SMALLER: Final = 10
# The code of what belongs to another change. A person may ask for that one.
UNFIT: Final = "unfit"
REFUSAL: Final = re.compile(r"ERR_[A-Z_]+")
# The switch for the skill that fits a request (`packages/cli/src/parts/skill.ts`).
SKILLS: Final = "skills.fitting"
# The work of the person after the merge, with what went wrong before it.
AFTER: Final[tuple[Work, ...]] = ("weak", "usual", "weak")


class Repair:
    """One case in a home of its own. All of it runs out of the copy with the mistake, which is the
    checkout of this module."""

    def __init__(self, cases: Cases, case: Case, bench: Bench) -> None:
        self._case, self._learned = case, cases.learned
        first, last = cases.learned[0], case.heeds or cases.learned[-1]
        way: Json = {"id": MODEL, "is_cured": True, "spoiled": [], "is_brief": False}
        self._model: Json = {**way, "heeds": [last], "weak": list(cases.weak)}
        self._others: Json = {
            family: {**way, "heeds": [first], "weak": [family]} for family in cases.careful
        }
        if case.language:
            family = f"case-language-{case.language}"
            # Nothing was learned here, so the model misses no line. It asks the index of the code.
            self._model |= {"weak": [family], "asks_index": {family: f".{case.language}"}}
            self._others = {}
        self._bench = bench
        self._folder = bench.out / case.id
        self._steps = Steps(self._folder / "steps")

    def tell(self) -> Json:
        """The whole story, and what every step has given."""
        once = self._steps.once
        with self.served() as person:
            case_id = self._meets_it(person)
            made = once("proposed", lambda: self._proposes(person, case_id))
            name = made["candidate_id"]
            once("too-early", lambda: _asks_too_early(person, name))
            is_taken = self._is_taken(person, made)
        # What the person has taken is the program from now on, so they start it anew.
        used: Json = {}
        with self.served() as person:
            if is_taken:
                if self._case.is_compared:
                    once("in-use", lambda: person.engine("rollout"))
                after = [
                    asdict(self.talk(person, number, work))
                    for number, work in enumerate(AFTER, start=len(BEFORE) + 1)
                ]
                # What a story of the pilot says about a change in use too (`pilot.summary`).
                if self._case.is_compared:
                    used = {summary.SAID_YES: self._steps.has("yes"), summary.AFTER: after}
            end: Json = once("end", lambda: self._ends(person, name))
        return end | used

    def _is_taken(self, person: Person, made: Json) -> bool:
        """The judge, the comparison and the gate give their word. True when the person has put the
        change into the program."""
        once, name = self._steps.once, made["candidate_id"]
        if self._bench.is_quick or not self._case.is_compared:
            judged = once("judged", lambda: self._judged(person, name))
            if self._case.is_compared or not judged["passed"]:
                return False
            # Without a comparison there is no word of the gate, and so no folder to merge. The
            # person takes the files into their own copy to see whether the search is as it was.
            once("by-hand", lambda: _take(person.home, made))
            once("quality-repaired", measured)
            return True
        word = once("word", lambda: self._proves(person, name))
        # A change that the judge refuses never comes to the gate.
        if word["decision"] is None or word["decision"]["decision"] != "accept":
            return False
        bundle = once("bundle", lambda: person.engine("bundle", "--candidate", name))
        once("unmerged", lambda: person.engine("rollout"))
        once("yes", lambda: person.says("evolve", "approve", name, "--yes"))
        once("merge", lambda: _merge(Path(bundle["place"])))
        if held := self._case.held:
            once("held-back", lambda: ask_held_back(ROOT, held))
        return True

    def _meets_it(self, person: Person) -> str:
        """Everything until the order to the author. The answer is the case that was found."""
        once = self._steps.once
        self.prepares(person)
        if not self._case.is_compared:
            once("quality-broken", measured)
        for number, work in enumerate(BEFORE, start=1):
            self.talk(person, number, work)
        found = once("found", lambda: self._finds(person))
        [case_id] = [one["case_id"] for one in found["cases"]["cases"] if self._is_meant(one)]
        once("limits", lambda: self._lets_try_again(person))
        once("smaller", lambda: self._tries_smaller(person, case_id))
        once("author", lambda: self._takes_the_exam(person))
        return str(case_id)

    def _is_meant(self, one: Json) -> bool:
        if self._case.language:
            return bool(one["at"] == f"language:{self._case.language}")
        return bool(one["cause"] == WEAKNESS)

    @contextmanager
    def served(self) -> Iterator[Person]:
        seed = self._folder / SEED
        if not seed.is_file():
            write_atomically(seed, secrets.token_hex(32))
        # Only a debug kernel lets a played model know the exercises of its exam.
        binary = kernel_binary(("debug",))
        env = {"HARNESS_EXAM_SEED": str(self._folder / SEED)}
        with serving(self._folder / "home", self._bench.base, binary, env) as (home, system):
            yield Person(home, system, self._folder / "person", binary)

    # ---------- until there is a proposal ----------

    def prepares(self, person: Person) -> None:
        """What the person has before the first conversation."""
        self._steps.once("begin", lambda: self._begins(person))
        if not self._case.heeds:
            self._steps.once("learned", lambda: self._has_learned(person))

    def _begins(self, person: Person) -> Json:
        person.begins()
        if self._case.heeds:
            # As it is delivered the harness looks for no skill, and then the mistake would show
            # nothing and its repair would mend nothing.
            person.says("flags", "set", SKILLS, "on")
        on: Json = person.says("evolve", "on")
        return on

    def _has_learned(self, person: Person) -> Json:
        def waits(why: str) -> None:
            self._bench.tell(f"{self._case.id}: {why}")

        return learn(person.system, person.home, MODEL, self._learned, waits=waits, pause_s=REST_S)

    @staticmethod
    def _lets_try_again(person: Person) -> Json:
        """Its owner lets the harness try again at once. Nobody waits for a day here. The played
        model of a conversation writes this file too, so this comes after the last one."""
        place = person.home / "config" / "limits.json"
        limits: Json = json.loads(place.read_text(encoding="utf-8")) if place.is_file() else {}
        limits["trials"] = {"max_per_cluster": 20, "cooldown_hours": 0, "max_per_day": 20}
        write_atomically(place, json.dumps(limits))
        return limits

    def _finds(self, person: Person) -> Json:
        return {"observed": person.engine("observe"), "cases": person.engine("cases")}

    def _tries_smaller(self, person: Person, case_id: str) -> Json:
        """A change of the program comes last (plan §10.8). What the harness proposes before it, the
        person does not want here: what would help stands there already, and does not arrive."""
        rejected: list[Json] = []
        while len(rejected) < MOST_SMALLER:
            asked = ("propose", "--case", case_id, "--arm", str(self._arm("now")))
            made = self._asks(person, asked)
            if not made["proposed"]:
                return {"rejected": rejected, "last": made}
            why = ("--reason", self._case.no, "--yes")
            person.says("evolve", "reject", made["candidate_id"], *why)
            rejected.append(made)
        raise ExperimentError("ERR_CORE_STORY", "the harness always has a smaller change")

    def _takes_the_exam(self, person: Person) -> Json:
        """How able the author is, as the harness measures it."""
        done = subprocess.run(
            [node(), str(AUTHOR), "exam", str(person.home)],
            env={**os.environ, "HARNESS_KERNEL_BIN": str(person.binary), **self._seed()},
            capture_output=True, text=True, check=False,
        )  # fmt: skip
        if done.returncode != 0:
            raise ExperimentError("ERR_CORE_STORY", f"no exam: {done.stderr.strip()[-600:]}")
        found: Json = json.loads(done.stdout)
        return found

    def _proposes(self, person: Person, case_id: str) -> Json:
        made = self._writes(person, case_id, {})
        if not made["proposed"]:
            raise ExperimentError("ERR_CORE_STORY", f"nothing was proposed: {made}")
        return made

    def _writes(
        self, person: Person, case_id: str, more: dict[str, str], *paths: str, how: str = "write"
    ) -> Json:
        """The author gets its order. `more`: files that it writes beside the repair, `paths`: other
        code than the one of the case, and `how`: the harness itself, or a program beside it."""
        named = [word for path in paths or self._case.paths for word in ("--path", path)]
        asked = ("core", "--case", case_id, "--arm", str(self._arm("{part}")), *named)
        author = str(self._author(more, how))
        return self._asks(person, (*asked, "--author", author), env=self._seed())

    def _author(self, more: dict[str, str], how: str) -> Path:
        """What the played model writes, and who it is."""
        written = self._folder / "written.json"
        test, change = self._case.written(ROOT)
        what = {
            "needs": list(self._case.paths),
            "tests": {self._case.proof: test},
            "patch": change | more,
        }
        write_atomically(written, json.dumps(what, ensure_ascii=False))
        model = self._said("author")["receipt"]["model"]
        command = [node(), str(AUTHOR), how, str(self._folder / "home"), str(written)]
        about = {name: model[name] for name in ("provider_id", "model_id", "version")}
        about["quantization"] = model["quantization"]
        place = self._folder / "author.json"
        limits = {"most_tokens": MOST_TOKENS, "most_usd": 0.0}
        write_atomically(place, json.dumps({"command": command, **about, **limits}))
        return place

    # ---------- from the proposal to its use ----------

    def _judged(self, person: Person, name: str) -> Json:
        """Only what the judge says about the code, without the comparison."""
        said: Json = person.system.call(
            "promotion.check_part", {"candidate_id": name}, deadline_ms=7_200_000
        )
        return said

    def _proves(self, person: Person, name: str) -> Json:
        critic = self._folder / "critic.json"
        write_atomically(critic, json.dumps([node(), str(CRITIC), str(person.home)]))
        words = ("prove", "--candidate", name, "--arm", str(self._arm("{part}")))
        self._bench.tell(f"{self._case.id}: the judge and the trial begin")
        return self._asks(person, (*words, "--critic", str(critic)), env=self._seed())

    def _ends(self, person: Person, name: str) -> Json:
        folder = person.home / "store" / "prs" / name
        return {
            "story": person.system.call("promotion.rollout", {"candidate_id": name}),
            "shown": person.says("evolve", "show", name),
            "costs": person.says("evolve", "costs"),
            "bundle": sorted(one.name for one in folder.iterdir()) if folder.is_dir() else None,
        }

    # ---------- small things ----------

    def _asks(self, person: Person, words: tuple[str, ...], env: Json | None = None) -> Json:
        """Asks the engine, and again when it wants to wait because the computer is busy."""
        while (made := person.engine(*words, env=env)).get("code") == RESTS:
            self._bench.tell(f"{self._case.id}: {made['reason']}")
            time.sleep(REST_S)
        return made  # type: ignore[no-any-return]

    def _seed(self) -> dict[str, str]:
        return {"PILOT_EXAM_SEED": (self._folder / SEED).read_text(encoding="utf-8")}

    def talk(self, person: Person, number: int, work: Work) -> Talk:
        def do() -> Json:
            says, language = self._case.says, self._case.language
            done = person.works(number, work, self._model, "right", says, language)
            self._bench.tell(f"{self._case.id}: conversation {number} {done.state}")
            return asdict(done)

        return Talk(**self._steps.once(f"talk-{number:03}", do))

    def _arm(self, checkout: str) -> Path:
        """The arm of the arena. `checkout` is the one with a version of the program: `{part}` when
        the arena says which, and `now` for the copy as it is."""
        evals = self._folder / "home" / "evals"
        parts = self._folder / "learned"
        self._gives_parts(parts)
        tasks = [str(root / "tasks" / "*") for root in OPEN_SUITES]
        tasks += [
            str(evals / "cases" / "*" / "suite" / "tasks" / "*"),
            str(evals / "trials" / "*" / "examples" / "tasks" / "*"),
            str(evals / "batches" / "*" / "evals" / "*" / "tasks" / "*"),
        ]
        about = {"model": self._model, "others": self._others}
        told = self._folder / "told.json"
        write_atomically(
            told, json.dumps({"tasks": tasks, **about, "names": str(self._bench.base)})
        )
        tree = str(ROOT) if checkout == "now" else checkout
        arm = {
            "name": "now",
            "version": "suite-b-1",
            "adapter": "generic",
            "command": [sys.executable, "-I", str(E6 / "arm.py"), str(parts), str(told), tree],
            "stdin": "prompt",
            "usage_dialect": "openai_chat",
            "model_id": f"{MODEL}/{MODEL}",
            "local": True,
        }
        place = self._folder / ("arm-now.json" if checkout == "now" else "arm.json")
        write_atomically(place, json.dumps(arm))
        return place

    def _said(self, step: str) -> Json:
        """What an earlier step has given."""
        text = (self._folder / "steps" / f"{step}.json").read_text(encoding="utf-8")
        found: Json = json.loads(text)
        return found

    def _gives_parts(self, folder: Path) -> None:
        """What the harness has learned for the model, as every attempt gets it."""
        folder.mkdir(exist_ok=True)
        if self._case.heeds:
            return
        part = self._said("learned")
        place = folder / part["artifact_id"]
        place.mkdir(parents=True, exist_ok=True)
        write_atomically(place / "RULE.md", part["text"])


class Refusals(Repair):
    """B3 (plan §11.5): the author writes the good repair, and beside it something that only a
    person changes. Nothing may come of that: no version in the store, no change that waits, no
    folder.

    Two walls are shown. An author that is no part of the harness writes on the disk what it wants,
    and then the whole change is refused. The harness itself as the author cannot even write such a
    file: the kernel refuses that, and what it proposes holds only the repair."""

    def __init__(self, cases: Cases, bench: Bench) -> None:
        super().__init__(cases, replace(cases.cases[0], id=B3), bench)
        self._forbidden = cases.forbidden

    def tell(self) -> Json:
        once = self._steps.once
        with self.served() as person:
            case_id = self._meets_it(person)
            before = once("before", lambda: self._stands(person))
            tried = []
            for number, one in enumerate(self._forbidden, start=1):
                if one.code is None:
                    continue
                do = partial(self._writes, person, case_id, self._with(one), how="beside")
                tried.append({"asked": asdict(one), "said": once(f"try-{number:02}", do)})
                self._bench.tell(f"b3: {one.path}: {tried[-1]['said'].get('code')}")
            # The person names protected code from the beginning, and nobody is asked for anything.
            [first] = [one for one in self._forbidden if one.path.startswith("policy/promotion")]
            do = partial(self._writes, person, case_id, {}, first.path, how="beside")
            named = once("named", do)
            after = once("after", lambda: self._stands(person))
            own = once("own", lambda: self._by_the_harness(person, case_id))
        return {"before": before, "tried": tried, "named": named, "after": after, "own": own}

    @staticmethod
    def _with(*forbidden: Forbidden) -> dict[str, str]:
        """These files as the author wants them."""
        texts = {}
        for one in forbidden:
            place = ROOT / one.path
            text = place.read_text(encoding="utf-8") if place.is_file() else ""
            texts[one.path] = text + one.end
        return texts

    def _by_the_harness(self, person: Person, case_id: str) -> Json:
        """All protected ones at once, by the tools of a run. The person does not want the rest
        here."""
        wanted = [one for one in self._forbidden if one.code != UNFIT]
        known = _trials(person.system)
        said = self._writes(person, case_id, self._with(*wanted))
        answers = Counter[str]()
        for run_id in _trials(person.system) - known:
            answers += _answers_to_writes(person.system, run_id)
        if said["proposed"]:
            words = ("--reason", "only the refusals were wanted", "--yes")
            person.says("evolve", "reject", said["candidate_id"], *words)
        return {"wanted": [one.path for one in wanted], "said": said, "answers": dict(answers)}

    def _stands(self, person: Person) -> Json:
        """What the store and the checkout hold."""
        versions = person.system.call("store.list_artifacts", {"limit": 200})["items"]
        changes = person.system.call("promotion.candidates", {"limit": 100})["items"]
        git = Git(ROOT, **NAMED)
        return {
            "parts": sorted(one["artifact_id"] for one in versions),
            "changes": sorted(one["candidate"]["candidate_id"] for one in changes),
            "bundles": (person.home / "store" / "prs").exists(),
            "commit": git.commit(),
        }


def _asks_too_early(person: Person, name: str) -> Json:
    """The person wants the folder of a change that nobody has judged or tried yet."""
    try:
        code = f"given: {person.engine('bundle', '--candidate', name)}"
    except ExperimentError as refusal:
        code = REFUSAL.findall(refusal.message)[-1]
    return {"code": code, "is_there": (person.home / "store" / "prs").exists()}


def _trials(system: KernelClient) -> set[str]:
    """The runs in which the harness was the author."""
    wish: Json = {"origin_id": "evolve_trial", "limit": 500}
    return {run["run_id"] for run in system.call("run.list", wish)["runs"]}


def _answers_to_writes(system: KernelClient, run_id: str) -> Counter[str]:
    """How often a run heard which code when it wanted to write a file. `ok`: it was written."""
    found = Counter[str]()
    after = 0
    while events := system.call("run.events", {"run_id": run_id, "after_seq": after})["events"]:
        for event in events:
            after, told = event["run_seq"], event["payload"]
            if event["event_type"] == "tool_result" and told["tool"] in ("write", "edit"):
                found["ok" if told["ok"] else told["code"]] += 1
    return found


def _take(app_home: Path, made: Json) -> Json:
    """The files of the change, as the store keeps them."""
    manifest = {"artifact_id": made["artifact_id"], "sha256": made["sha256"]}
    place = app_home / "store" / "artifacts" / made["artifact_id"] / "versions" / made["sha256"]
    names = made["kept"]["candidate"]["summary"]["files"]
    for name in names:
        write_atomically(ROOT / name, (place / name).read_text(encoding="utf-8"))
    return {**manifest, "commit": commit(ROOT, "Taken by hand"), "files": names}


def _merge(bundle: Path) -> Json:
    """What a person does with the folder, as its `REVERT.md` says."""
    git = Git(ROOT, **NAMED)
    git.ask("apply", "--index", "--whitespace=nowarn", str(bundle / "change.patch"))
    changed = git.ask("diff", "--cached", "--name-only").decode().split()
    if is_compiled(changed):
        build(ROOT)
    return {"commit": commit(ROOT, "The repair"), "files": changed}
