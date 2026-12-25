"""One mistake on its way (plan §10.8): it is put into a copy of the program, a person meets it, the
harness proposes a change of its own code, and the judge, the comparison and the gate give their
word. What was accepted the person merges, and then the same work is done again.

Every step is written down when it is done, so after a stop the same command goes on where it was.
"""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Final

from harness_eval.arena.journal import write_atomically
from harness_eval.core.objects import Git
from harness_eval.core.room import NAMED
from harness_eval.gate.tasks import OPEN_SUITES

from harness_experiments.core.cases import Case, Cases, edited
from harness_experiments.core.checkout import commit
from harness_experiments.core.learned import learn
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, kernel_binary, serving
from harness_experiments.pilot.learning import BEFORE, REST_S, RESTS, SEED, WEAKNESS, Bench, Steps
from harness_experiments.pilot.person import Json, Person, Talk, Work, node
from harness_experiments.pilot.stories import E6

AUTHOR: Final = ROOT / "evals" / "experiments" / "core" / "author.ts"
MODEL: Final = "small-strays"
MOST_TOKENS: Final = 200_000
# A setting, a skill and some rules: there are never more smaller changes for one case.
MOST_SMALLER: Final = 10
# The work of the person after the merge, with what went wrong before it.
AFTER: Final[tuple[Work, ...]] = ("weak", "usual", "weak")


class Repair:
    """One case in a home of its own. All of it runs out of the copy with the mistake, which is the
    checkout of this module."""

    def __init__(self, cases: Cases, case: Case, bench: Bench) -> None:
        self._case, self._learned = case, cases.learned
        first, last = cases.learned[0], cases.learned[-1]
        way: Json = {"id": MODEL, "is_cured": True, "spoiled": [], "is_brief": False}
        self._model: Json = {**way, "heeds": [last], "weak": list(cases.weak)}
        self._others: Json = {
            family: {**way, "heeds": [first], "weak": [family]} for family in cases.careful
        }
        self._bench = bench
        self._folder = bench.out / case.id
        self._steps = Steps(self._folder / "steps")

    def tell(self) -> Json:
        """The whole story, and what every step has given."""
        once = self._steps.once
        seed = self._folder / SEED
        if not seed.is_file():
            write_atomically(seed, secrets.token_hex(32))
        with self._served() as person:
            once("begin", lambda: self._begins(person))
            once("learned", lambda: learn(person.system, person.home, MODEL, self._learned))
            for number, work in enumerate(BEFORE, start=1):
                self._talk(person, number, work)
            found = once("found", lambda: self._finds(person))
            [case] = [one for one in found["cases"]["cases"] if one["cause"] == WEAKNESS]
            once("smaller", lambda: self._tries_smaller(person, case["case_id"]))
            once("author", lambda: self._takes_the_exam(person))
            made = once("proposed", lambda: self._proposes(person, case["case_id"]))
            name = made["candidate_id"]
            if self._bench.is_quick:
                once("judged", lambda: self._judged(person, name))
                end: Json = once("end", lambda: self._ends(person, name))
                return end
            word = once("word", lambda: self._proves(person, name))
            if word["decision"]["decision"] == "accept":
                self._comes_into_use(person, name)
            whole: Json = once("end", lambda: self._ends(person, name))
        return whole

    @contextmanager
    def _served(self) -> Iterator[Person]:
        # Only a debug kernel lets a played model know the exercises of its exam.
        binary = kernel_binary(("debug",))
        env = {"HARNESS_EXAM_SEED": str(self._folder / SEED)}
        with serving(self._folder / "home", self._bench.base, binary, env) as (home, system):
            yield Person(home, system, self._folder / "person", binary)

    # ---------- until there is a proposal ----------

    def _begins(self, person: Person) -> Json:
        person.begins()
        on: Json = person.says("evolve", "on")
        return on

    def _finds(self, person: Person) -> Json:
        return {"observed": person.engine("observe"), "cases": person.engine("cases")}

    def _tries_smaller(self, person: Person, case_id: str) -> Json:
        """A change of the program comes last (plan §10.8). What the harness proposes before it, the
        person does not want here: the line that is missed stands in the store already."""
        rejected: list[Json] = []
        while len(rejected) < MOST_SMALLER:
            asked = ("propose", "--case", case_id, "--arm", str(self._arm("now")))
            made = self._asks(person, asked)
            if not made["proposed"]:
                return {"rejected": rejected, "last": made}
            why = ("--reason", "Αυτό υπάρχει ήδη.", "--yes")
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
        paths = [word for path in self._case.paths for word in ("--path", path)]
        asked = ("core", "--case", case_id, "--arm", str(self._arm("{part}")), *paths)
        made = self._asks(person, (*asked, "--author", str(self._author())), env=self._seed())
        if not made["proposed"]:
            raise ExperimentError("ERR_CORE_STORY", f"nothing was proposed: {made}")
        return made

    def _author(self) -> Path:
        """What the played model writes, and who it is."""
        written = self._folder / "written.json"
        what = {
            "needs": list(self._case.paths),
            "tests": {self._case.proof: self._case.test},
            "patch": edited(self._case.repair, ROOT),
        }
        write_atomically(written, json.dumps(what, ensure_ascii=False))
        exam = self._said("author")
        command = [node(), str(AUTHOR), "write", str(self._folder / "home"), str(written)]
        about = {name: exam["model"][name] for name in ("provider_id", "model_id", "version")}
        about["quantization"] = exam["model"]["quantization"]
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
        write_atomically(critic, json.dumps([node(), str(E6 / "critic.ts"), str(person.home)]))
        words = ("prove", "--candidate", name, "--arm", str(self._arm("{part}")))
        self._bench.tell(f"{self._case.id}: the judge and the trial begin")
        return self._asks(person, (*words, "--critic", str(critic)), env=self._seed())

    def _comes_into_use(self, person: Person, name: str) -> None:
        """The person reads the folder, says yes, merges it, and works on."""
        once = self._steps.once
        bundle = once("bundle", lambda: person.engine("bundle", "--candidate", name))
        once("unmerged", lambda: person.engine("rollout"))
        once("yes", lambda: person.says("evolve", "approve", name, "--yes"))
        once("merge", lambda: _merge(Path(bundle["folder"])))
        once("in-use", lambda: person.engine("rollout"))
        for number, work in enumerate(AFTER, start=len(BEFORE) + 1):
            self._talk(person, number, work)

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

    def _talk(self, person: Person, number: int, work: Work) -> Talk:
        def do() -> Json:
            done = person.works(number, work, self._model, "right")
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
        part = self._said("learned")
        place = folder / part["artifact_id"]
        place.mkdir(parents=True, exist_ok=True)
        write_atomically(place / "RULE.md", part["text"])


def _merge(bundle: Path) -> Json:
    """What a person does with the folder, as its `REVERT.md` says."""
    git = Git(ROOT, **NAMED)
    git.ask("apply", "--index", "--whitespace=nowarn", str(bundle / "change.patch"))
    changed = git.ask("diff", "--cached", "--name-only").decode().split()
    return {"commit": commit(ROOT, "The repair"), "files": changed}
