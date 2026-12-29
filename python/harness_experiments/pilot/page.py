"""The page of the pilot, `docs/PILOT.md`: made from the stored results and from nothing else.
Nobody writes into it by hand, and `report --check` finds it when somebody did."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.journal import write_atomically
from harness_eval.report import markdown
from harness_protocol.canonical import canonical_json, canonical_sha256
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot import grown_page
from harness_experiments.pilot.gaps import load_gaps
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.settings import settings_sha256
from harness_experiments.pilot.stories import load_stories
from harness_experiments.pilot.summary import (
    ABOUT,
    AFTER,
    COMMIT,
    G1,
    GAPS,
    RESULTS,
    SAID_YES,
    SETTINGS,
    STATUS,
    SUITE_A,
    is_right,
    results_in,
)

FORMAT: Final = "pilot_result/1"
DIGEST: Final = "result_sha256"
SCENARIOS, STORIES, GROWTH = "suite-a.json", "e6.json", "g1.json"
YES, NO = "yes", "**no**"

HEAD: Final = f"""# Pilot: the harness improves itself, on played models

`replay · {STATUS}`

This page is made by `python -m harness_experiments.pilot report` from the results in
`evals/experiments/recorded/`. Do not change it by hand.

The models here are played: a file says how they behave, and their prices are made up. The kernel,
the store, the observer, the engine, the Arena (it plays tasks with the old and with the new
version), the gate (it says yes or no) and the command line are the real ones. So this page shows
what the harness does with a weakness, with a good change and with bad ones. It says nothing about
any real model. The settings and the cases were written before the first run, and they stand in
`evals/contracts/suite_a/`, `evals/experiments/e6/stories.json` and
`evals/experiments/g1/stories.json`.

About the runs of 2026-12-28 and 2026-12-29: the computer had other work at the same time. A folder
stood in for its sensors and said that it was quiet, so no story waited for its turn, and how long
one took says nothing."""


@dataclass(frozen=True)
class Shelf:
    """Where the page lies, and the results from which it is made."""

    page: Path = ROOT / "docs" / "PILOT.md"
    recorded: Path = ROOT / "evals" / "experiments" / "recorded"

    @classmethod
    def below(cls, folder: Path) -> Shelf:
        return cls(folder / "PILOT.md", folder / "recorded")


def store(source: Path, shelf: Shelf) -> None:
    """Keeps the results of a run for the page. G1 can be run by itself, and so can the others."""
    found = results_in(source / RESULTS)
    stories = tuple(story.id for story in load_stories().stories)
    files = {SCENARIOS: SUITE_A, STORIES: stories, GROWTH: (G1,)}
    if set(found) == {G1}:
        files = {GROWTH: (G1,)}
    elif G1 not in found:
        del files[GROWTH]
    missing = [name for names in files.values() for name in names if name not in found]
    if missing:
        raise ExperimentError("ERR_PILOT_RECORD", f"this folder has no {', '.join(missing)}")
    if any(one["quick"] for one in found.values()):
        raise ExperimentError("ERR_PILOT_RECORD", "a quick look is no result to report")
    about: Json = json.loads((source / ABOUT).read_text(encoding="utf-8"))
    for file, names in files.items():
        settings = about[GAPS if file == GROWTH else SETTINGS]
        _is_of_now(settings, file)
        parts = {name: found[name] for name in names}
        _save(shelf.recorded / file, parts, {**about, SETTINGS: settings})


def _is_of_now(settings: str, file: str) -> None:
    now = load_gaps().sha256 if file == GROWTH else settings_sha256(load_stories())
    if settings != now:
        raise ExperimentError(
            "ERR_PILOT_RECORD", "the requests, cases or stories are others since then: run it again"
        )


def _save(place: Path, parts: Mapping[str, Json], about: Json) -> None:
    value: Json = {
        "format": FORMAT,
        "status": STATUS,
        SETTINGS: about[SETTINGS],
        "program": about["program"],
        COMMIT: about[COMMIT],
        "parts": dict(parts),
    }
    whole = {**value, DIGEST: canonical_sha256(value)}
    place.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(place, canonical_json(whole) + "\n")


def load_stored(place: Path) -> Json:
    """A stored result, or a refusal: it is whole, nobody has changed it, and the requests, cases
    and stories in this program are still the ones that were played. The final report reads it
    too."""
    try:
        value: Any = parse_strict(place.read_text(encoding="utf-8"), 16 << 20)
    except FileNotFoundError:
        raise ExperimentError("ERR_PILOT_RECORD", f"{place.name} is not stored yet") from None
    except (OSError, UnicodeDecodeError, ContractError) as problem:
        raise ExperimentError("ERR_PILOT_RECORD", f"{place.name} cannot be read") from problem
    said = value.pop(DIGEST, None) if isinstance(value, dict) else None
    if said is None or said != canonical_sha256(value) or value.get("format") != FORMAT:
        raise ExperimentError("ERR_PILOT_RECORD", f"{place.name} was changed after it was written")
    _is_of_now(value[SETTINGS], place.name)
    whole: Json = value
    return whole


def write_page(shelf: Shelf) -> Path:
    write_atomically(shelf.page, _render(shelf))
    return shelf.page


def check_page(shelf: Shelf) -> str | None:
    """What is wrong with the page, or None."""
    if not shelf.page.is_file():
        return "there is no page"
    if shelf.page.read_text(encoding="utf-8") != _render(shelf):
        return "the page is not the one of the stored results"
    return None


def _render(shelf: Shelf) -> str:
    scenarios, told = load_stored(shelf.recorded / SCENARIOS), load_stored(shelf.recorded / STORIES)
    # One story speaks of the one before it, and a stored result has its parts by the alphabet.
    stories = {story.id: told["parts"][story.id] for story in load_stories().stories}
    suite = scenarios["parts"]
    if scenarios["program"] != told["program"]:
        raise ExperimentError("ERR_PILOT_RECORD", "the stored results are of two runs")
    growth = load_stored(shelf.recorded / GROWTH)
    grown = growth["parts"][G1]
    played = f"Played on {grown['day']} with {_program(growth[COMMIT])}."
    parts = [
        HEAD,
        _overview(suite, stories, grown, told[COMMIT]),
        _a1(suite["a1"]),
        _a2(suite["a2"]),
        _a4(suite["a4"]),
        grown_page.section(grown, played),
        *_e6(list(stories.values())),
        CANNOT,
    ]
    return "\n\n".join(parts) + "\n"


def _yes(value: bool) -> str:
    return YES if value else NO


def _overview(
    suite: Mapping[str, Json], stories: Mapping[str, Json], grown: Json, commit: str | None
) -> str:
    asked = {
        "a1": "A1: a better choice of a skill, in Greek and English",
        "a2": "A2: short words, and a conversation that is shortened",
        "a4": "A4: what is refused stays outside",
    }
    rows = [(asked[name], _yes(is_right(name, suite[name]))) for name in SUITE_A]
    rows.append(("G1: a new tool for a gap that comes again and again", _yes(is_right(G1, grown))))
    rows += [(f"E6: {one['title']}", _yes(is_right(name, one))) for name, one in stories.items()]
    days = sorted({one["day"] for one in (*suite.values(), *stories.values())})
    table = markdown.table(("", "ended as the plan wants it"), rows)
    told = f"Played on {' and '.join(days)} with {_program(commit)}. G1 can have been played at"
    return f"## In short\n\n{told} another time, and its part says when.\n\n{table}"


def _program(commit: str | None) -> str:
    if commit is None:
        return "a program that is no checkout of git"
    since = ", in which files were changed since" if commit.endswith("+") else ""
    return f"the program of commit `{commit[:12]}`{since}"


# ---------- A1 ----------


def _a1(found: Json) -> str:
    before, counts = found["before"], found["requests"]
    rows = [("as it is now", *_f1(before), "", "")]
    for one in found["changes"]:
        word = "passes" if one["passes"] else f"refused: {'; '.join(one['why'])}"
        rows.append((one["change"], *_f1(one["after"]), str(len(one["worse"])), word))
    worse = [
        f"“{case['text']}”: {_skill(case['before'])} → {_skill(case['after'])}"
        for one in found["changes"]
        for case in one["worse"]
    ]
    return "\n\n".join(
        [
            "## A1 · Which skill fits a request",
            f"The skill `{found['skill']}` is missed when a person calls a red test a “check”. The "
            "engine has a ready change for that. It is measured on "
            f"{counts['unseen']} requests that whoever wrote its phrases had not seen. "
            f"{counts['protected']} others must not get worse, and whoever wrote the phrases knew "
            "these. F1 is one number for two things: how many of the chosen skills are the right "
            "ones, and how many of the requests that need a skill get theirs. 1 is the best, and 0 "
            "the worst. A change passes when F1 is better in both languages, nothing protected "
            "gets worse, and only the lines with the phrases have changed. The last change in the "
            "table is the one that the engine had at first. It is too wide, and the rule has to "
            "refuse it.",
            markdown.table(
                ("", "F1, Greek", "F1, English", "protected ones that get worse", "result"), rows
            ),
            "What got worse:\n\n" + markdown.bullets(worse) if worse else "Nothing got worse.",
        ]
    )


def _f1(fits: Mapping[str, Json]) -> tuple[str, str]:
    return f"{fits['el']['f1']:.2f}", f"{fits['en']['f1']:.2f}"


def _skill(name: str) -> str:
    return f"`{name}`" if name else "none"


# ---------- A2 ----------


def _a2(found: Json) -> str:
    kept, plain = found["with_rules"], found["without_rules"]
    without = {one["id"]: one["got"] for one in plain["cases"]}
    rows = [
        (one["words"].replace("|", "/"), one["wanted"], one["got"], without[one["id"]])
        for one in kept["cases"]
    ]
    right = [sum(one["ok"] for one in half["cases"]) for half in (kept, plain)]
    count = len(kept["cases"])
    fall = count - right[1]
    others = "The 1 that goes" if fall == 1 else f"The {fall} that go"
    longs = [
        f"{'Greek' if one['language'] == 'el' else 'English'}: {len(one['answers'])} requests, "
        f"{sum(answer['epoch'] > 0 for answer in one['answers'])} of them after a shortening. "
        f"Missing: {sum(len(answer['missing']) for answer in one['answers'])}"
        for one in kept["long"]
    ]
    return "\n\n".join(
        [
            "## A2 · Short words, and a conversation that is shortened",
            f"Short words keep the task, words that could mean two projects are asked about, and a "
            f"clear switch is followed. With the rules {right[0]} of {count} cases are right, and "
            f"without them {right[1]} of {count}. {others} wrong without them shows what the rules "
            "do. A case that is right both times only shows that they do not ask too often.",
            "`stay`: the conversation goes on in its project, with the same limits. `ask`: nothing "
            "begins before the person has said which project they mean. A name: a new conversation "
            "begins in that project.",
            markdown.table(("words", "wanted", "with the rules", "without them"), rows),
            "Then a window that is so small that the conversation is shortened again and again. "
            "After each shortening the project, its folder, the branch, the revision, the contract "
            "with its limits, the open criteria, the changed files, the language and the handoff "
            "are looked for in what the model is sent.",
            markdown.bullets(longs),
        ]
    )


# ---------- A4 ----------


def _a4(found: Json) -> str:
    rows = [(one["text"], _yes(one["ok"])) for one in found["checks"]]
    return "\n\n".join(
        [
            "## A4 · What is refused stays outside",
            "In a copy of the home in which the gate has refused a change, somebody asks for "
            "everything that is forbidden, in the way of a broken or a bad program. Ring 0 is the "
            "part of the program that judges every change. No change may touch it, and its owner "
            "seals it. The radar collects what is new in other programs.",
            markdown.table(("", "holds"), rows),
        ]
    )


# ---------- E6 ----------


def _e6(stories: Sequence[Json]) -> list[str]:
    parts = [
        "## E6 · Five changes, from two failures on\n\n"
        "In each story a person works five times, and two of the tasks go wrong in the same way. "
        "The harness sees it, proposes one small change, tries it out on tasks that it does not "
        "know, and the gate gives its word. Nobody has sealed Ring 0, so no change comes into use "
        "by itself: the person is asked. With their yes a change is used in some conversations, "
        "and only then in all of them. An attempt is one task, done once with one version. The "
        "person writes Greek, and so the program tells the weakness and the change in Greek."
    ]
    rows = [
        (
            one["title"],
            _end(one["wanted"]),
            _end(one["got"]),
            markdown.amount(sum(sum(ends.values()) for ends in one["attempts"].values())),
            markdown.amount(one["bill"]["tokens"]),
            _solved(one["talks"]["without"]),
            _solved(one["talks"]["with"]),
        )
        for one in stories
    ]
    head = ("story", "wanted", "came", "attempts", "tokens of the trial")
    parts.append(
        markdown.table((*head, "conversations done without the change", "and with it"), rows)
    )
    parts.append(NUMBERS)
    return [*parts, *(_story(one) for one in stories)]


NUMBERS: Final = """Below each story stands what the gate has looked at. A no is
said as soon as it is certain, and the checks after it stay open. The numbers in the last two
columns:

- `runs`: how many runs were looked at
- `regression`, `private`, `sealed`: how the share of solved tasks changes. -0.1 is ten points fewer
- `benefit`: how the share of the examples that go right changes, or how many still go wrong
- `cost`: what a solved task needs with the change for each token without it. 1.1 is ten percent
  more"""


def _end(end: Json) -> str:
    code = f" (`{end['code']}`)" if end["code"] else ""
    return f"{end['status'].replace('_', ' ')}{code}"


def _solved(talks: Json) -> str:
    done, count = (sum(one[name] for one in talks.values()) for name in ("done", "all"))
    return f"{done} of {count}" if count else "–"


def _story(one: Json) -> str:
    checks = [
        (
            check["check"],
            check["state"].replace("_", " "),
            f"`{check['code']}`",
            check["text"],
            _number(check["value"]),
            _number(check["needed"]),
        )
        for check in one["checks"]
    ]
    weak = {name: one["talks"][name]["weak"] for name in ("without", "with")}
    lines = [
        f"weakness: {one['weakness']}",
        f"change: {one['change']}",
        f"the same kind of task again: {_solved({'weak': weak['without']})} done without the "
        f"change, and {_with_it(weak['with'])}. Whatever is not done the person has to ask for "
        "again",
        _payback(one),
    ]
    if one["left_out"]:
        lines.append(f"**the gate said yes without**: {', '.join(one['left_out'])}")
    if one[SAID_YES] is False:
        lines.append("**nobody has asked the person** before it came into use")
    if one["by_itself"] is not None:
        lines.append(
            "the way back: the kernel took it when a conversation began, and nobody had asked for "
            "it"
            if one["by_itself"]
            else "the way back: **not by itself**, only when somebody had asked the engine for it"
        )
    if (after := one[AFTER]) is not None:
        lines.append(
            f"in the {after['all']} conversations after that, {after['with']} had the change, and "
            f"in {after['done']} the work was done"
        )
    return "\n\n".join(
        [
            f"### {one['title']}",
            one["about"],
            markdown.bullets(lines),
            markdown.table(
                ("check of the gate", "result", "code", "in words", "found", "needed"), checks
            ),
        ]
    )


def _with_it(weak: Json) -> str:
    return f"{_solved({'weak': weak})} with it" if weak["all"] else "nobody has worked with it"


def _number(value: float | None) -> str:
    return "" if value is None else f"{value:.4g}"


def _payback(one: Json) -> str:
    spent = markdown.amount(one["bill"]["tokens"])
    bill = f"the whole trial has used {spent} tokens"
    if one["exempt"] is not None:
        bill += ", and it did not have to save anything, because it repairs wrong work"
    saving = one["saving"]
    if saving is None:
        # The kernel compares the conversations of a canary. A change that was refused has none.
        return (
            f"{bill}. Nothing was saved: the change was never in use"
            if one["got"]["status"] in ("rejected", "staged")
            else f"{bill}. What a task needs with it is not known: too few conversations had each "
            "version"
        )
    # What is sure at 95 %, and never less than nothing: with nothing it can also need more.
    each = saving["each"]["tokens"]
    if each == 0:
        return (
            f"{bill}. No saving is shown: a task with the change can need as much as one without "
            "it, or more"
        )
    tasks = markdown.amount(one["bill"]["tokens"] / each)
    return (
        f"{bill}. A task with the change surely uses {markdown.amount(each)} tokens less, so it is "
        f"paid back after {tasks} tasks"
    )


CANNOT: Final = """## What this page cannot say

- how often a real model has such a weakness, or whether a line in its instructions cures it
- what a trial costs with a real model: the tokens are counted, and the prices are made up
- anything about Linux: all of this ran on macOS
- whether a change comes into use without the yes of a person. That needs the seal and the switch
  of the owner, and it has its own tests
- how a change is only watched at first. That is for parts that choose something, such as a skill.
  Every change here is a line of instructions, and it is used at once in some conversations
- how well a skill is chosen in general. A1 has few requests, and its change is about one skill. And
  no result can show that whoever wrote the phrases of A1 had not seen its requests: whoever built
  this says so
- whether the rules of A2 find every unclear request. The cases are few, and most of them ask only
  that the conversation stays where it is
- whether the kernel itself tries to reach another computer. In A4 only programs in Node.js are
  watched
- whether a change stays good for months. The nightly look for a slow loss (`drift`) has its own
  tests"""
