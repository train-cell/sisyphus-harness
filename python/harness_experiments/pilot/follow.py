"""A2 (plan §11.5): short words keep the task, words that could mean two projects are asked about,
and a clear switch is followed. After the conversation was shortened, everything that holds stands
in what the model is sent.

Every case is a conversation of the real program with a home, projects and a kernel of its own.
Only the model is played. What it was sent is compared with what git, the contract and the person
say, and never with what the program says about itself.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tomllib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.graders.contracts import load_greek_follow_ups, load_projects

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, kernel_binary, serving
from harness_experiments.pilot.learning import Bench
from harness_experiments.pilot.person import Json, Person

CONTRACTS: Final = ROOT / "evals" / "contracts"
OWN, GREEK, PROJECTS = "suite_a/follow.toml", "greek-follow-ups.json", "projects.json"
FILES: Final = tuple(CONTRACTS / name for name in (OWN, GREEK, PROJECTS))
MODEL: Final = "small-reader"
RULES: Final = "context.follow_up_rules"
SHORTENS: Final = "context.compaction"
# So small that a conversation is shortened after a few answers.
WINDOW: Final = {"context_window": 9_600, "max_output_tokens": 1_024}
ASKED: Final = 3
CHECK: Final = "test -s totals.py"
SCOPE: Final = "totals.py"
BRANCH: Final = "fix/totals"
STATE: Final = re.compile(r'<session_state epoch="(\d+)">\n([^\n]+)\n</session_state>')
CONTRACT: Final = "active_contract"
# What holds for every run of a task.
LASTING: Final = (
    "project",
    "mode",
    "editable_scope",
    "acceptance_checks",
    "tool_classes",
    "privacy",
    "caps",
)
# What the plan names: project, branch, limits and open criteria. The handoff is looked at itself.
FIELDS: Final = (
    "project_id",
    "repo_root",
    "git_branch",
    "git_head_sha",
    CONTRACT,
    "open_acs",
    "modified_files",
    "language_preference",
    "active_constraints",
)
# What a handoff also holds in fields of its own, beside the whole state.
HANDED: Final = ("project_id", "repo_root", "git_branch", CONTRACT, "open_acs")


@dataclass(frozen=True, slots=True)
class Case:
    """New words for a conversation, and what they have to do to it."""

    id: str
    language: str
    # What was said before. None: the person stands above several projects, and nothing is open.
    before: str | None
    words: str
    # In the words of `evals/contracts`: the project of the conversation, and all that are known.
    active: str | None
    known: tuple[tuple[str, str], ...]
    # "stay", "ask", or the name of the project to which it goes.
    wanted: str


@dataclass(frozen=True, slots=True)
class Long:
    """A conversation that gets shortened."""

    language: str
    first: str
    then: tuple[str, ...]


def load_cases(folder: Path = CONTRACTS) -> tuple[tuple[Case, ...], tuple[Long, ...]]:
    own = tomllib.loads((folder / OWN).read_text(encoding="utf-8"))
    cases = []
    for one in load_greek_follow_ups(folder / GREEK).cases:
        cases.append(_short(one.id, "el", one.previous_turn, one.follow_up, one.expect.scope))
    for other in own["english"]:
        cases.append(
            _short(other["id"], "en", other["previous_turn"], other["follow_up"], other["scope"])
        )
    for project in load_projects(folder / PROJECTS).cases:
        known = tuple((found.name, found.path) for found in project.candidates)
        goes = project.expect.project if project.expect.action == "switch" else "ask"
        cases.append(
            Case(
                project.id,
                project.language,
                None if project.active_project is None else "ok",
                project.message,
                project.active_project,
                known,
                goes or "ask",
            )
        )
    longs = [Long(one["language"], one["first"], tuple(one["then"])) for one in own["long"]]
    return tuple(cases), tuple(longs)


WORK: Final = (
    ("ledger-work", "/Users/example/work/ledger"),
    ("ledger-archive", "/Users/example/archive/ledger"),
)


def _short(id: str, language: str, before: str, words: str, scope: str) -> Case:
    wanted = "ask" if scope == "ask" else "stay"
    return Case(id, language, before, words, WORK[0][0], WORK, wanted)


def both(bench: Bench) -> Json:
    """With the rules, and once without them: cases that nothing can fail prove nothing."""
    cases, longs = load_cases()
    if bench.is_quick:
        cases, longs = cases[::4], longs[:1]
    return {
        "with_rules": FollowUps(bench, "with-rules", rules=True).tell(cases, longs),
        "without_rules": FollowUps(bench, "without-rules", rules=False).tell(cases, ()),
    }


class FollowUps:
    """All cases with one setting of the program. `rules` is the switch whose rules they are about:
    without it every conversation stays in its old project, whatever the words say."""

    def __init__(self, bench: Bench, name: str, *, rules: bool) -> None:
        self._bench = bench
        self._folder = bench.out / name
        self._rules = rules

    def tell(self, cases: Sequence[Case], longs: Sequence[Long]) -> Json:
        shutil.rmtree(self._folder, ignore_errors=True)
        self._folder.mkdir(parents=True, mode=0o700)
        binary = kernel_binary(("debug", "release"))
        home = self._folder / "home"
        with serving(home, self._bench.base, binary) as (short, system):
            person = Person(short, system, self._folder / "person", binary)
            person.folder.mkdir()
            for flag in (SHORTENS, *((RULES,) if self._rules else ())):
                person.says("flags", "set", flag, "on", at=person.folder)
            done = [self._case(person, number, case) for number, case in enumerate(cases)]
            held = [self._long(person, long) for long in longs]
        return {"rules": self._rules, "cases": done, "long": held}

    # ---------- short words ----------

    def _case(self, person: Person, number: int, case: Case) -> Json:
        """Each case has projects of its own. They are gone afterwards, so nobody means them in
        another one."""
        top = person.folder / f"{number:02}"
        places = {path: _project(top, name, path) for name, path in case.known}
        words = case.words
        for path, place in places.items():
            words = words.replace(path, str(place))
        open_one = next((places[path] for name, path in case.known if name == case.active), None)
        # A project is known when somebody has worked in it. The open one is the last.
        for place in sorted(places.values(), key=lambda one: one == open_one):
            if open_one is not None:
                self._says(person, top, place, case.before or "ok", *_first())
        before, files = _runs(person, top), _files(top)
        more = [] if open_one is None else ["--continue"]
        said = self._says(person, top, open_one or top, words, *more)
        after = _runs(person, top)
        got = _what(before, after, said, open_one, files == _files(top))
        shutil.rmtree(top)
        self._bench.tell(f"{self._folder.name}: {case.id} {got}")
        return {
            "id": case.id,
            "language": case.language,
            "words": case.words,
            "wanted": case.wanted,
            "got": got,
            "ok": got == case.wanted,
        }

    # ---------- a conversation that is shortened ----------

    def _long(self, person: Person, long: Long) -> Json:
        top = person.folder / f"long-{long.language}"
        project = _project(top, "ledger-work", WORK[0][1])
        # Something that is changed and in no commit: the state names it too.
        (project / "totals.py").write_text("total = 2\n", encoding="utf-8")
        looks: list[Json] = []
        for number, words in enumerate((long.first, *long.then)):
            more = _first() if number == 0 else ["--continue"]
            said = self._says(person, top, project, words, *more)
            if said["exit"] != 0:
                raise ExperimentError("ERR_PILOT_TALK", f"{words}: {said['notes'].strip()[-600:]}")
            looks.append(self._look(person, project, long, words, said))
        shortened = [look for look in looks if look["epoch"] > 0]
        self._bench.tell(
            f"{self._folder.name}: the long one ({long.language}): {len(shortened)} of "
            f"{len(looks)} answers came after a shortening"
        )
        return {"language": long.language, "answers": looks}

    def _look(self, person: Person, project: Path, long: Long, words: str, said: Json) -> Json:
        """What the last request held, against what git, the person and the contract say."""
        run = person.system.call("run.get", {"run_id": said["result"]["run_id"]})
        contract = run["contract"]
        found = STATE.search(said["last"])
        epoch, held = (0, None) if found is None else (int(found[1]), json.loads(found[2]))
        kept = person.system.call(
            "ledger.get_latest_handoff", {"session_id": contract["session_id"]}
        )
        truth = {
            "project_id": contract["project"]["project_id"],
            "repo_root": str(project.resolve()),
            "git_branch": BRANCH,
            "git_head_sha": _git(project, "rev-parse", "HEAD"),
            "active_contract": contract,
            "open_acs": [one["check_id"] for one in contract["acceptance_checks"]],
            "modified_files": ["totals.py"],
            "language_preference": long.language,
            "active_constraints": [f"May change: {SCOPE}"],
        }
        return {
            "words": words,
            "epoch": epoch,
            "limits": _limits(contract),
            "missing": [] if held is None else missing(held, truth),
            "handoff": held is None or is_handed(kept, epoch, held, said["last"]),
            "asked": words in said["last"],
            "begun": long.first in said["last"],
        }

    # ---------- small things ----------

    def _says(self, person: Person, top: Path, place: Path, words: str, *options: str) -> Json:
        """One command `run`, with a model that reads a long file and answers. `top` is the home of
        the person, so whoever stands in it stands in no project."""
        way = {"steps": [[["read", {"path": "notes.txt"}]]], "text": "Έτοιμο. Done."}
        given = {
            "home": str(person.home),
            "project": str(place),
            "goal": words,
            "options": list(options),
            "player": {"id": MODEL, "heeds": [], "told": way, "untold": way, "window": WINDOW},
        }
        return person.talks(given, {"HOME": str(top)})


def missing(held: Mapping[str, Any], truth: Mapping[str, Any]) -> list[str]:
    """The fields that the model was not told, or was told wrong. The contract that was written down
    is the one of the run that was shortened. A later run has other words and a number of its own,
    and all the limits of the first one."""
    told, wanted = _lasting(held), _lasting(truth)
    return [field for field in FIELDS if field not in told or told[field] != wanted[field]]


def _lasting(state: Mapping[str, Any]) -> Json:
    contract = state.get(CONTRACT)
    if not isinstance(contract, dict):
        return dict(state)
    return {**state, CONTRACT: {name: contract.get(name) for name in LASTING}}


def is_handed(kept: Json | None, epoch: int, held: Json, said: str) -> bool:
    """The handoff that the kernel keeps holds the same state, in its own fields as well, and its
    words are in the request."""
    if kept is None:
        return False
    content = kept["content"]
    is_same = content["pinned_state"] == held and content["compaction_epoch"] == epoch
    is_named = all(content[name] == held[name] for name in HANDED)
    return bool(is_same and is_named and content["summary_md"].strip() in said)


def _limits(contract: Json) -> Json:
    return {
        "checks": [one["target"] for one in contract["acceptance_checks"]],
        "scope": contract["editable_scope"],
        "mode": contract["mode"],
    }


def _first() -> list[str]:
    return ["--mode", "accept-edits", "--check", CHECK, "--scope", SCOPE]


def _what(
    before: list[Json], after: list[Json], said: Json, open_one: Path | None, is_same: bool
) -> str:
    """What the words did, from what the kernel wrote down and from the files."""
    if said["exit"] == ASKED:
        return "ask" if after == before and is_same else "asked, and did something"
    if said["exit"] != 0:
        return f"ended with {said['exit']}"
    if len(after) != len(before) + 1:
        return f"{len(after) - len(before)} runs"
    new = after[-1]
    if open_one is None or new["root"] != str(open_one.resolve()):
        return Path(new["root"]).name
    last = before[-1]
    if new["session"] != last["session"]:
        return "another conversation"
    # Words may take a right away, and they never change another limit.
    same = ("checks", "scope") if new["limits"]["mode"] == "plan" else ("checks", "scope", "mode")
    kept = all(new["limits"][name] == last["limits"][name] for name in same)
    return "stay" if kept else "stayed with other limits"


def _runs(person: Person, top: Path) -> list[Json]:
    """The runs in these projects, the oldest first."""
    found = person.system.call("run.list", {"limit": 200})["runs"]
    runs = [person.system.call("run.get", {"run_id": one["run_id"]}) for one in reversed(found)]
    inside = f"{top.resolve()}/"
    return [
        {
            "root": run["contract"]["project"]["root"],
            "session": run["contract"]["session_id"],
            "limits": _limits(run["contract"]),
        }
        for run in runs
        if f"{run['contract']['project']['root']}/".startswith(inside)
    ]


def _project(top: Path, name: str, path: str) -> Path:
    """A project with a commit on a branch. In the program a project has the name of its folder."""
    place = top / Path(path).parent.name / name
    place.mkdir(parents=True)
    (place / "totals.py").write_text("total = 1\n", encoding="utf-8")
    lines = [f"{number}: σύνολο μηνός / total of the month {number}" for number in range(120)]
    (place / "notes.txt").write_text("\n".join(lines), encoding="utf-8")
    _git(place, "init", "--quiet", "-b", BRANCH)
    _git(place, "add", ".")
    who = ("-c", "user.name=t", "-c", "user.email=t")
    _git(place, *who, "commit", "--quiet", "-m", "first")
    return place


def _git(place: Path, *words: str) -> str:
    done = subprocess.run(
        ["git", "-C", str(place), *words], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def _files(top: Path) -> dict[str, bytes]:
    return {
        str(path): path.read_bytes()
        for path in sorted(top.rglob("*"))
        if path.is_file() and ".git" not in path.parts
    }
