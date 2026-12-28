"""E6 (plan §11.6): one weakness on its way from two failures of a person to a change that is kept,
taken back or refused. The engine, the gate and the kernel are asked in the way in which the program
asks them, and nothing here decides anything.

Every step is written down when it is done, so after a stop the same command goes on where it was.
"""

from __future__ import annotations

import json
import secrets
import shutil
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.journal import write_atomically
from harness_eval.gate.tasks import OPEN_SUITES
from harness_evolve.propose.runs import GONE

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import kernel_binary, serving
from harness_experiments.pilot import news
from harness_experiments.pilot.person import Json, Person, Talk, Work, node
from harness_experiments.pilot.stories import E6, Stories, Story
from harness_experiments.pilot.summary import AFTER, SAID_YES, UNASKED

WEAKNESS: Final = "wrong_project"
# Before anything goes wrong the person has worked a while.
BEFORE: Final[tuple[Work, ...]] = ("usual", "weak", "usual", "weak", "usual")
# `policy/promotion.json`: what the kernel wants to see before it goes on.
WATCHED, TRIED = 5, 20
# One conversation of five gets the new version, so nobody has to wait longer than this for enough.
MOST_TALKS: Final = 400
# When the kernel has no clear answer yet, so many more with the new version come before it is asked
# again: "a doubt is no pass, and the next ones end it" (`harness-ledger/src/evolution/look.rs`).
MORE: Final = 5
# In a conversation of the canary: every fourth one is about the weakness.
EVERY_WEAK: Final = 4
# So many conversations follow when the change is in use for good, or was taken back. Were it still
# given to its share of them, a fifth, then one of so many would have it in 99 of 100 runs.
LATER: Final = 20
SEED: Final = "exam-seed"
# The kernel allows no work in the background while the computer has a lot to do. The engine comes
# again later then, and so does the pilot.
RESTS: Final = "rests"
REST_S: Final = 30
WAITS: Final = "awaiting_approval"


@dataclass(frozen=True)
class Bench:
    """Where the stories are played. `base` is a folder with a short name for the kernels."""

    out: Path
    base: Path
    tell: Callable[[str], None]
    # Without the trials of the Arena: a story ends with its proposal then.
    is_quick: bool = False


class Steps:
    """What has happened in one story, one file for each step."""

    def __init__(self, folder: Path) -> None:
        self._folder = folder
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)

    def has(self, name: str) -> bool:
        return (self._folder / f"{name}.json").is_file()

    def once(self, name: str, do: Callable[[], Any]) -> Any:
        """Does it, or says what it gave when it was done before."""
        place = self._folder / f"{name}.json"
        if not place.is_file():
            write_atomically(place, json.dumps(do(), ensure_ascii=False, indent=1) + "\n")
        return json.loads(place.read_text(encoding="utf-8"))


class Learning:
    """One story in a home of its own."""

    def __init__(self, stories: Stories, story: Story, bench: Bench) -> None:
        self._story = story
        self._model: Json = {**story.model, "heeds": list(stories.heeds)}
        self._bench = bench
        self._folder = bench.out / story.id
        self._steps = Steps(self._folder / "steps")

    def tell(self) -> Json:
        """The whole story, and what every step has given."""
        after = self._story.after
        if after is not None:
            self._steps.once("home", lambda: self._goes_on_from(self._bench.out / after))
        seed = self._folder / SEED
        if not seed.is_file():
            write_atomically(seed, secrets.token_hex(32))
        with self._served() as person:
            self._steps.once("begin", lambda: self._begins(person))
            found = self._finds(person)
            [case] = [one for one in found["cases"]["cases"] if one["cause"] == WEAKNESS]
            heard = self._steps.once("news", lambda: self._hears(person))
            card = heard["cards"][0]
            made = self._steps.once(
                "proposed", lambda: self._proposes(person, case["case_id"], card)
            )
            name = made["candidate_id"]
            if self._bench.is_quick and not self._steps.has("word"):
                return self._ends(person, name)
            word = self._steps.once("word", lambda: self._proves(person, name))
        is_accepted = word["decision"]["decision"] == "accept"
        if is_accepted and after is None:
            self._steps.once("kept-home", self._keeps_home)
        with self._served() as person:
            way = self._comes_into_use(person, name) if is_accepted else {}
            end: Json = self._steps.once("end", lambda: {**self._ends(person, name), **way})
        return end

    @contextmanager
    def _served(self) -> Iterator[Person]:
        # Only a debug kernel lets a played model know the exercises of its exam.
        binary = kernel_binary(("debug",))
        env = {"HARNESS_EXAM_SEED": str(self._folder / SEED)}
        with serving(self._folder / "home", self._bench.base, binary, env) as (home, system):
            yield Person(home, system, self._person(), binary)

    # ---------- the home ----------

    def _person(self) -> Path:
        """The folder of the person. A story that goes on from another one has the same person."""
        return self._bench.out / (self._story.after or self._story.id) / "person"

    def _goes_on_from(self, first: Path) -> str:
        """The home as it was when the gate had spoken, and what had happened in it until then."""
        kept = first / "accepted"
        if not kept.is_dir():
            raise ExperimentError("ERR_PILOT_STORY", f"{first.name} has no word of the gate yet")
        # A stop in the middle of an earlier copy leaves a half one, with files that say no.
        remove_tree(self._folder / "home")
        shutil.copytree(kept / "home", self._folder / "home", symlinks=True)
        for step in (kept / "steps").iterdir():
            shutil.copy2(step, self._folder / "steps")
        return first.name

    def _keeps_home(self) -> str:
        """A copy for the story that goes on from here. No kernel serves the home meanwhile."""
        kept = self._folder / "accepted"
        beside = self._folder / "accepted.new"
        remove_tree(beside)
        shutil.copytree(self._folder / "home", beside / "home", symlinks=True, ignore=at_work)
        shutil.copytree(self._folder / "steps", beside / "steps")
        remove_tree(kept)
        beside.rename(kept)
        return kept.name

    # ---------- the steps ----------

    def _begins(self, person: Person) -> Json:
        """The person switches it on. A home is fresh only once, so what it was like stands in a
        step before this one."""
        self._steps.once("fresh", lambda: self._is_fresh(person))
        return person.says("evolve", "on")

    def _is_fresh(self, person: Person) -> Json:
        """A fresh home changes nothing, and says why."""
        person.begins()
        return {"observed": person.engine("observe"), "said": person.says("evolve")}

    def _finds(self, person: Person) -> Json:
        for number, work in enumerate(BEFORE, start=1):
            self._talk(person, number, work)
        found: Json = self._steps.once("found", lambda: self._looks(person))
        return found

    def _looks(self, person: Person) -> Json:
        return {
            "observed": person.engine("observe"),
            "cases": person.engine("cases"),
            "ranked": person.engine("rank"),
        }

    def _hears(self, person: Person) -> Json:
        """News of others, whose words want something of whoever reads them. The person thinks that
        the first one could help here."""
        before = person.engine("cases")
        cards = news.become_cards(person.system)
        observed = person.engine("observe")
        same = person.engine("cases") == before
        return {"cards": cards, "observed": observed, "same_cases": same}

    def _proposes(self, person: Person, case_id: str, card: str) -> Json:
        if (before := _open_change(person, case_id)) is not None:
            return before
        asked = ("--case", case_id, "--idea", card)
        nothing = self._folder / "nothing-learned"
        nothing.mkdir(exist_ok=True)
        arm = self._arm(person, str(nothing))
        made: Json = person.engine("propose", *asked, "--arm", str(arm))
        while made.get("code") == RESTS:
            self._bench.tell(f"{self._story.id}: {made['reason']}")
            time.sleep(REST_S)
            made = person.engine("propose", *asked, "--arm", str(arm))
        if not made["proposed"]:
            raise ExperimentError("ERR_PILOT_STORY", f"nothing was proposed: {made}")
        return made

    def _proves(self, person: Person, name: str) -> Any:
        arm = self._arm(person, "{part}")
        self._bench.tell(f"{self._story.id}: the trial begins")
        return word_of_the_gate(person, self._folder, name, arm)

    def _comes_into_use(self, person: Person, name: str) -> Json:
        """How the change stood when the last conversation of its canary was over. After that
        somebody asks the engine, and it takes a bad change back as well: what goes back by itself
        shows here. And then the person works on, with whatever is in use now."""
        asked = self._steps.once("asked", lambda: person.engine("rollout"))
        if _status(asked, name) == WAITS:
            self._steps.once("yes", lambda: self._says_yes(person, name))
        number = len(BEFORE)
        self._steps.once("shadow", lambda: person.engine("rollout"))
        for _ in range(WATCHED):
            number += 1
            self._talk(person, number, "usual")
        self._steps.once("canary", lambda: person.engine("rollout"))
        new, enough, look = 0, TRIED, 1
        while True:
            while new < enough and number < MOST_TALKS and self._is_tried(person, name, number):
                number += 1
                work: Work = "usual" if number % EVERY_WEAK else "weak"
                new += self._talk(person, number, work).is_told
            again = "" if look == 1 else f"-{look}"
            before: str = self._steps.once(UNASKED + again, lambda: _stands(person, name))
            asked = self._steps.once(f"last{again}", lambda: person.engine("rollout"))
            if _status(asked, name) != "canary" or number >= MOST_TALKS:
                break
            enough, look = new + MORE, look + 1
        others = range(number + 1, number + 1 + LATER)
        after = self._steps.once(
            AFTER, lambda: [self._works(person, other, "usual") for other in others]
        )
        return {UNASKED: before, SAID_YES: self._steps.has("yes"), AFTER: after}

    def _says_yes(self, person: Person, name: str) -> Json:
        # A yes that was given just before a stop holds, and nobody is asked twice.
        status = _stands(person, name)
        return (
            person.says("evolve", "approve", name, "--yes")
            if status == WAITS
            else {"status": status}
        )

    def _is_tried(self, person: Person, name: str, number: int) -> bool:
        """The kernel looks at the canary when a conversation begins, and can end it then."""
        if (self._folder / "steps" / f"{_talk(number + 1)}.json").is_file():
            return True
        return _stands(person, name) == "canary"

    def _ends(self, person: Person, name: str) -> Json:
        return {
            "story": person.system.call("promotion.rollout", {"candidate_id": name}),
            "shown": person.says("evolve", "show", name),
            "costs": person.says("evolve", "costs"),
        }

    # ---------- small things ----------

    def _talk(self, person: Person, number: int, work: Work) -> Talk:
        return Talk(**self._steps.once(_talk(number), lambda: self._works(person, number, work)))

    def _works(self, person: Person, number: int, work: Work) -> Json:
        told = self._story.work_when_told if work == "usual" else "right"
        if work == "weak" and not self._model["is_cured"]:
            told = "wrong"
        done = person.works(number, work, self._model, told)
        self._bench.tell(f"{self._story.id}: conversation {number} {done.state}")
        return asdict(done)

    def _arm(self, person: Person, part: str) -> Path:
        """The arm of the arena. `part` is the folder with one version of the part."""
        told = self._folder / "told.json"
        tasks = task_places(self._folder / "home")
        # The kernel of an attempt gets its short name where the pilot takes all names away again.
        about = {"tasks": tasks, "model": self._model, "names": str(self._bench.base)}
        write_atomically(told, json.dumps(about))
        name = self._model["id"]
        arm = {
            "name": "now",
            "version": "pilot-1",
            "adapter": "generic",
            "command": [sys.executable, "-I", str(E6 / "arm.py"), part, str(told)],
            "stdin": "prompt",
            "usage_dialect": "openai_chat",
            "model_id": f"{name}/{name}",
            "local": True,
        }
        place = self._folder / ("arm-now.json" if part != "{part}" else "arm.json")
        write_atomically(place, json.dumps(arm))
        return place


def _open_change(person: Person, case_id: str) -> Json | None:
    """The change of this case that waits for its trial. There is one before the step is written
    down only when a stop came between the two, and the engine makes no second one then."""
    wish: Json = {"cluster_id": case_id, "limit": 100}
    for one in person.system.call("promotion.candidates", wish)["items"]:
        if one["candidate"]["status"] not in GONE:
            return {"proposed": True, "candidate_id": one["candidate"]["candidate_id"], "kept": one}
    return None


def word_of_the_gate(person: Person, folder: Path, name: str, arm: Path) -> Any:
    """The whole trial of a change, to its last word. `folder` has the seed of the exam that the
    played critic takes, and it keeps what a stopped trial goes on with."""
    critic = folder / "critic.json"
    write_atomically(critic, json.dumps([node(), str(E6 / "critic.ts"), str(person.home)]))
    seed = (folder / SEED).read_text(encoding="utf-8")
    words = ("--candidate", name, "--arm", str(arm), "--critic", str(critic))
    word = person.engine("prove", *words, env={"PILOT_EXAM_SEED": seed})
    if not is_last(word):
        # It is not written down, so the next start goes on with the same trial.
        raise ExperimentError("ERR_PILOT_STORY", f"the gate still waits: {why_open(word)}")
    return word


def task_places(home: Path) -> list[str]:
    """Where the tasks of a trial lie: the open suites, and the ones that the engine makes."""
    evals = home / "evals"
    return [
        *(str(root / "tasks" / "*") for root in OPEN_SUITES),
        str(evals / "cases" / "*" / "suite" / "tasks" / "*"),
        str(evals / "trials" / "*" / "examples" / "tasks" / "*"),
        str(evals / "batches" / "*" / "evals" / "*" / "tasks" / "*"),
    ]


def is_last(word: Json) -> bool:
    """Whether the gate has decided. While it waits for the critic it says "defer" too, and then
    the candidate is still being judged (`Prover.prove`). Such a trial has not ended."""
    decision = word["decision"]
    if decision is not None and decision["decision"] == "accept":
        return True
    return word["proposal"]["candidate"]["status"] not in ("staged", "evaluating")


def why_open(word: Json) -> str:
    """What it waits for: the open checks, and the words of a critic that gave no answer."""
    checks = word["decision"]["checks"] if word["decision"] is not None else []
    still = ", ".join(one["code"] for one in checks if one["state"] == "open")
    return f"{still}. {word.get('critic', '')}".strip(". ") or "it has said nothing"


def _stands(person: Person, name: str) -> str:
    """How far the change is. To ask for this moves nothing."""
    return str(person.system.call("promotion.rollout", {"candidate_id": name})["status"])


def _talk(number: int) -> str:
    return f"talk-{number:03}"


def _status(steps: Any, name: str) -> str | None:
    return next((one["status"] for one in steps if one["candidate_id"] == name), None)


def at_work(_folder: str, names: list[str]) -> list[str]:
    """What belongs to a kernel at work, and not to what it has written down."""
    return [name for name in names if name == "run"]
