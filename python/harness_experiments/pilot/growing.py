"""G1 (plan §11.5): a tool that is missing again and again, on its way to the question to the owner.

One person works in a home of its own. The model asks for a tool that is not there, `grow` finds
the gap and looks for what is there already, a played model writes a pack, the kit judges it, and
the gate says its word after a whole trial. Then the pack waits for the yes of the person, and
nobody gives it here. Three other packs, each for a gap of its own, have one fault each.

Every step is written down when it is done, so after a stop the same command goes on where it was.
"""

from __future__ import annotations

import json
import re
import secrets
import sys
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from functools import partial
from typing import Any, Final

from harness_eval.arena.journal import write_atomically

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import kernel_binary, serving
from harness_experiments.pilot.gaps import FOLDER, Gap, Gaps
from harness_experiments.pilot.learning import (
    REST_S,
    RESTS,
    SEED,
    Bench,
    Steps,
    task_places,
    word_of_the_gate,
)
from harness_experiments.pilot.person import Json, Person, node
from harness_experiments.pilot.summary import G1, STAGED
from harness_experiments.pilot.wrong_programs import tested

# The model that works for the person. It is played, and it costs nothing.
MODEL: Final = "daily"
# A tool of a grown pack is only offered with both (docs/guides/PLUGINS.md).
FLAGS: Final = ("tools.deferral", "tools.grown")
# What a pack of the played writer answers.
ANSWER: Final = re.compile(r'\{"result":\d+\}')
# In front of each step that `grow` tells.
STEP: Final = "· "
# What the file for `grow --writer` says about a model.
OF_A_MODEL: Final = ("provider_id", "model_id", "version", "quantization")
WANTS_NOTHING: Final = {"steps": [], "text": ""}
MOST: Final = 100


class Growing:
    """The whole of G1 in one home."""

    def __init__(self, gaps: Gaps, bench: Bench) -> None:
        self._gaps = gaps.all
        self._bench = bench
        self._folder = bench.out / G1
        self._steps = Steps(self._folder / "steps")

    def tell(self) -> Json:
        seed = self._folder / SEED
        if not seed.is_file():
            write_atomically(seed, secrets.token_hex(32))
        with self._served() as person:
            self._steps.once("begin", lambda: self._begins(person))
            writer = self._steps.once("exam", lambda: self._is_examined(person))
            made = {gap.id: self._grows(person, gap, writer) for gap in self._gaps}
            packs = [gap for gap in self._gaps if made[gap.id]["said"]["outcome"] == STAGED]
            for gap in packs[:1]:
                said = made[gap.id]["said"]
                version = person.home / "store/artifacts" / said["artifact_id"]
                version = version / "versions" / said["sha256"]
                self._bench.tell(f"{G1}: one wrong program for each check of {gap.tool}")
                tests = tested(version, self._folder / "wrong", person.binary, self._steps.once)
                self._steps.once("tests", partial(dict, tests))
            for gap in () if self._bench.is_quick else packs:
                self._steps.once(f"word-{gap.id}", partial(self._proves, person, gap))
            end: Json = self._steps.once("end", lambda: self._ends(person))
        return end

    @contextmanager
    def _served(self) -> Iterator[Person]:
        # Only a debug kernel lets a played model know the exercises of its exam.
        binary = kernel_binary(("debug",))
        env = {"HARNESS_EXAM_SEED": str(self._folder / SEED)}
        with serving(self._folder / "home", self._bench.base, binary, env) as (home, system):
            yield Person(home, system, self._folder / "person", binary)

    # ---------- the steps ----------

    def _begins(self, person: Person) -> Json:
        person.begins()
        on = person.says("evolve", "on")
        for flag in FLAGS:
            person.says("flags", "set", flag, "on")
        return on

    def _is_examined(self, person: Person) -> Json:
        """What a model may write is measured first. The played writer takes the real exam."""
        self._bench.tell(f"{G1}: the model that writes takes its exam")
        seed = (self._folder / SEED).read_text(encoding="utf-8")
        words = [node(), str(FOLDER / "exam.ts"), str(person.home)]
        found: Json = person.runs(words, {"PILOT_EXAM_SEED": seed})
        model = {name: found["model"][name] for name in OF_A_MODEL}
        return {"model": model, "level": found["level"]}

    def _grows(self, person: Person, gap: Gap, writer: Json) -> Json:
        """The tasks in which the tool was missing, and then `grow`. The first gap is found without
        a word of the person, because it is the only one then. A later one is named."""
        for number, goal in enumerate(gap.goals, start=1):
            misses = partial(self._misses, person, gap.tool, goal)
            self._steps.once(f"{gap.id}-task-{number}", misses)
        words = [] if gap is self._gaps[0] else gap.tool.split("_")
        grown: Json = self._steps.once(f"{gap.id}-grow", lambda: self._asks(person, words, writer))
        return grown

    def _misses(self, person: Person, tool: str, goal: str) -> Json:
        text = "Αυτό το εργαλείο δεν υπάρχει εδώ."
        said = self._talks(person, goal, [[[tool, {"text": "α"}]]], text)
        self._bench.tell(f"{G1}: a task without {tool}")
        return said

    def _asks(self, person: Person, words: Sequence[str], writer: Json) -> Json:
        file = self._folder / "writer.json"
        command = [sys.executable, "-I", str(FOLDER / "writer.py")]
        write_atomically(file, json.dumps({"command": command, "most_usd": 0, **writer["model"]}))
        while True:
            done = person.asks("grow", *words, "--writer", str(file))
            if done.returncode != 0:
                raise ExperimentError("ERR_PILOT_COMMAND", f"grow: {done.stderr.strip()[-600:]}")
            said = json.loads(done.stdout)
            if said.get("code") != RESTS:
                break
            # The kernel allows no work in the background now. The person comes again later.
            self._bench.tell(f"{G1}: {said['why']}")
            time.sleep(REST_S)
        steps = [line.removeprefix(STEP) for line in done.stderr.splitlines() if STEP in line]
        self._bench.tell(f"{G1}: grow {' '.join(words)}: {said['outcome']}")
        return {"said": said, "steps": steps}

    def _proves(self, person: Person, gap: Gap) -> Any:
        name = self._made(gap)["candidate_id"]
        told, arm = (self._folder / f"{what}-{gap.id}.json" for what in ("told", "arm"))
        about = {"tasks": task_places(self._folder / "home"), "harms": gap.harms}
        write_atomically(told, json.dumps(about))
        solver = {
            "name": "now",
            "version": "pilot-1",
            "adapter": "generic",
            "command": [sys.executable, "-I", str(FOLDER / "solver.py"), "{part}", str(told)],
            "stdin": "prompt",
            "usage_dialect": "openai_responses",
            "model_id": f"{MODEL}/{MODEL}",
            "local": True,
        }
        write_atomically(arm, json.dumps(solver))
        self._bench.tell(f"{G1}: the trial of {gap.id} begins")
        return word_of_the_gate(person, self._folder, name, arm)

    def _made(self, gap: Gap) -> Json:
        said: Json = self._steps.once(f"{gap.id}-grow", dict)["said"]
        return said

    # ---------- what there is at the end ----------

    def _ends(self, person: Person) -> Json:
        """What the person sees of every pack, and what the kernel has of it. The word of the gate
        alone asks nobody: the next step of the engine does, and it takes no other one without a
        yes."""
        person.engine("rollout")
        known = person.system.call("promotion.candidates", {"limit": MOST})["items"]
        stored = person.system.call("store.list_artifacts", {"limit": MOST})["items"]
        packs = {}
        for gap in self._gaps:
            name = self._made(gap).get("candidate_id")
            if name is not None:
                packs[gap.id] = {
                    "shown": person.says("evolve", "show", name),
                    "card": person.reads("evolve", "show", name),
                    "new_run": self.works_on(person, gap),
                }
        return {
            "packs": packs,
            "changes": [one["candidate"]["candidate_id"] for one in known],
            "in_use": [one["artifact_id"] for one in stored if one["current_sha256"] is not None],
            "status": person.says("evolve"),
            "costs": person.says("evolve", "costs"),
        }

    def works_on(self, person: Person, gap: Gap) -> Json:
        """A new task of the person, in which the model looks for the tool, loads it and calls it.
        It does so by the name of the tool, which somebody could have told it."""
        name = f"organ__{self._made(gap)['artifact_id']}__{gap.tool}"
        steps: list[Any] = [
            {"query": gap.tool.replace("_", " ")},
            {"load": [name]},
            {"call": name, "arguments": {"text": "α"}},
        ]
        asked = [[["tool_search", one]] for one in steps]
        last = self._talks(person, gap.goals[0], asked, "Έτοιμο.")["last"]
        return {
            # A list of tools has the name and then what the tool does. A refusal only names it.
            "is_offered": f"{name}: " in last,
            "is_answered": ANSWER.search(last) is not None,
            # The newest thing that the model was told stands at the end.
            "said": last.rstrip().splitlines()[-1],
        }

    def _talks(self, person: Person, goal: str, steps: list[Any], text: str) -> Json:
        """One conversation of the person with a model that does these steps, whatever it reads."""
        player = {"id": MODEL, "heeds": [], "told": WANTS_NOTHING}
        given = {
            "home": str(person.home),
            "project": str(person.project),
            "goal": goal,
            "options": ["--mode", "ask"],
            "player": {**player, "untold": {"steps": steps, "text": text}},
        }
        said = person.talks(given)
        if said["result"] is None:
            raise ExperimentError("ERR_PILOT_TALK", f"no receipt: {said['notes'].strip()[-600:]}")
        result = said["result"]
        return {name: result[name] for name in ("run_id", "terminal_state")} | {
            "last": said["last"]
        }
