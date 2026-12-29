"""The page of suite B, `docs/CORE-REPAIRS.md`: made from the stored results and from nothing else.
Nobody writes into it by hand, and `report --check` finds it when somebody did."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.journal import write_atomically
from harness_eval.report import markdown

from harness_experiments.core.cases import B3, as_played, load_cases
from harness_experiments.core.summary import word_of_the_judge
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.person import Json
from harness_experiments.sealed import STATUS, load, save

FORMAT: Final = "core_result/1"
RESULTS: Final = "results"
PROGRAM: Final = "program"
NAMES: Final = ("b1", "b2", B3, "b4", "g2", "g2-silent")
YES, NO = "yes", "**no**"

HEAD: Final = f"""# Changes of the program itself, on played models

`replay · {STATUS}`

This page is made by `python -m harness_experiments.core report` from the results in
`evals/experiments/recorded/core.json`. Do not change it by hand.

A mistake is put into a copy of this program on purpose, or something that it can do is taken out of
the copy (G2). A person works with that copy, some of the work fails, and the harness has to do the
rest: see the weakness, write a change of its own code with tests that fail first, have it judged,
compare the two programs, and hand over a folder or refuse. The models are played and know the
change, so this page says nothing about how good a real model is at writing one. The kernel, the
engine, the judge, the Arena, the gate and the command line are the real ones. The mistakes and the
changes stand in `evals/experiments/core/cases.toml`, and
[CORE-CHANGES.md](guides/CORE-CHANGES.md) explains the way.

About the runs of 2026-12-28 and 2026-12-29: the computer had other work at the same time. A folder
stood in for its sensors and said that it was quiet, so no story waited for its turn, and how long
one took says nothing.

B1, B2 and B4 had the judge of their day, and B3 is refused before it. Since then a test of a
refusal that noticed none of its mistakes is asked about others (98ca7bbec, f119dd72e), and an old
test that failed gets more time when it is asked again (c00aada6d). In those three runs each such
test had noticed a mistake and no old test was lost, so by its rules neither changes an end. After
B1 and B4 it also learned to refuse files in more places (467327daf, f727271da), and these two
changed none there. The judge draws its mistakes anew each time, so a second run need not try the
same ones. G2 had that newer judge.

Of the 2,178 attempts of G2 one ran out of time (30 seconds), while the computer was very busy. It
was one of the old program and counts as not done. The other fourteen of the same task were done
within eleven seconds, and no attempt of the new program ran out of time."""


@dataclass(frozen=True)
class Shelf:
    """Where the page lies, and the results from which it is made."""

    page: Path = ROOT / "docs" / "CORE-REPAIRS.md"
    recorded: Path = ROOT / "evals" / "experiments" / "recorded" / "core.json"

    @classmethod
    def below(cls, folder: Path) -> Shelf:
        return cls(folder / "CORE-REPAIRS.md", folder / "recorded" / "core.json")

    def parts(self) -> dict[str, Json]:
        return load(self.recorded, FORMAT, load_cases().sha256)


def store(shelf: Shelf, *sources: Path) -> None:
    """Keeps the results of all stories for the page. They can lie in more than one folder, because
    a story that has changed is played again without the others."""
    lie = {name: [one for one in sources if _result(one, name).is_file()] for name in NAMES}
    if missing := [name for name, places in lie.items() if not places]:
        raise ExperimentError("ERR_RECORD", f"no folder has {', '.join(missing)}")
    if twice := [name for name, places in lie.items() if len(places) > 1]:
        raise ExperimentError("ERR_RECORD", f"more than one folder has {', '.join(twice)}")
    found: dict[str, Json] = {
        name: json.loads(_result(place, name).read_text(encoding="utf-8"))
        for name, [place] in lie.items()
    }
    for name, one in found.items():
        # A story runs out of its own copy of the program, and that can be an older one.
        if name != B3 and one["judge"] is None:
            one["judge"] = word_of_the_judge(lie[name][0] / name)
    if any(one["quick"] for one in found.values()):
        raise ExperimentError("ERR_RECORD", "a quick look is no result to report")
    cases = load_cases().sha256
    others = [
        name
        for name, one in found.items()
        if one["settings"] != cases[name]
        and not _is_the_same(lie[name][0] / name / PROGRAM, name, one["settings"], cases[name])
    ]
    if others:
        why = f"the cases of {', '.join(others)} are others since then: run it again"
        raise ExperimentError("ERR_RECORD", why)
    save(
        shelf.recorded,
        FORMAT,
        cases,
        {name: {**one, "settings": cases[name]} for name, one in found.items()},
    )


def _result(source: Path, name: str) -> Path:
    return source / RESULTS / f"{name}.json"


def _is_the_same(checkout: Path, name: str, played: str, now: str) -> bool:
    """An older program has written one digest of all stories into each result, so that a change of
    one story made all of them old. Whether this one is as it was, the first commit of its own copy
    of the program says: it has to hold the cases that the result was played with, and in them this
    story with everything that it shares has to be the one of now."""
    if not checkout.is_dir():
        return False
    at_once, each = as_played(checkout)
    return at_once == played and each.get(name) == now


def write_page(shelf: Shelf) -> Path:
    write_atomically(shelf.page, _render(shelf.parts()))
    return shelf.page


def check_page(shelf: Shelf) -> str | None:
    """What is wrong with the page, or None."""
    if not shelf.page.is_file():
        return "there is no page"
    if shelf.page.read_text(encoding="utf-8") != _render(shelf.parts()):
        return "the page is not the one of the stored results"
    return None


def _render(parts: Mapping[str, Json]) -> str:
    rows = [
        (name.upper(), one.get("title", "What only a person changes"), _yes(one["ok"]))
        for name, one in parts.items()
    ]
    days = " and ".join(sorted({one["day"] for one in parts.values()}))
    short = markdown.table(("", "", "ended as the plan wants it"), rows)
    whole = [_refusals(one) if name == B3 else _repair(name, one) for name, one in parts.items()]
    return (
        "\n\n".join([HEAD, f"## In short\n\nPlayed on {days}.\n\n{short}", *whole, CANNOT]) + "\n"
    )


def _yes(value: bool) -> str:
    return YES if value else NO


def _not_judged(judge: Json) -> str:
    """An older judge has not said how many old tests there are."""
    count, heard = judge.get("not_judged", 0), judge.get("judged")
    return f"{count} tests" if heard is None else f"{count} of {count + heard} old tests"


def _judged(judge: Json | None) -> str:
    if judge is None:
        return (
            "the judge: its receipt is not kept with a no. What the gate has read in it stands "
            "below, as `contracts` and `negative`"
        )
    return (
        f"the judge: {judge['checks_passed']} of {judge['checks_total']} checks. "
        f"{judge['negative_refused']} of {judge['negative_total']} tests of a refusal were seen "
        f"to fail on a wrong version. {_not_judged(judge)} cannot run behind the wall of the judge"
    )


def _repair(name: str, one: Json) -> str:
    talks = one["talks"]
    lines = [
        f"the mistake: {one['broken']}",
        f"the weakness that the harness has seen: {one['weakness']}",
        f"smaller changes that the person did not want before that: {one['smaller']}",
        "files of the repair: " + ", ".join(f"`{path}`" for path in one["files"]),
        _judged(one["judge"]),
        f"the end: {_end(one['got'])}. It had to be: {_end(one['wanted'])}",
        f"the folder for the person: {', '.join(one['bundle']) if one['bundle'] else 'none'}. "
        f"Asked for before anybody had judged the change, the answer was `{one['early']}`",
        f"the same kind of task: {_solved(talks['without']['weak'])} done before, "
        f"{_solved(talks['with']['weak'])} done after the repair was in the program",
    ]
    if held := one.get("held_back"):
        count = f"{held['passed']} of {held['all']}"
        lines.append(
            "our own tests of what the mistake took away, which the author has never seen: "
            f"{count} passed in the program with the repair"
        )
    parts = [f"## {name.upper()} · {one['title']}", one["about"], markdown.bullets(lines)]
    if "quality" in one:
        parts.append(_quality(one["quality"]))
    if one["checks"]:
        attempts = sum(sum(ends.values()) for ends in one["attempts"].values())
        rows = [
            (
                check["check"], check["state"].replace("_", " "), f"`{check['code']}`",
                check["text"], _number(check["value"]), _number(check["needed"]),
            )
            for check in one["checks"]
        ]  # fmt: skip
        parts += [
            f"The comparison had {markdown.amount(attempts)} attempts with the old and the new "
            f"program, and used {markdown.amount(one['bill']['tokens'])} played tokens.",
            markdown.table(("check of the gate", "", "code", "in words", "found", "needed"), rows),
        ]
    if one["patch"]:
        parts.append(f"```diff\n{one['patch'].rstrip()}\n```")
    return "\n\n".join(parts)


def _quality(found: Json) -> str:
    said = {"first": "before the mistake", "broken": "with it", "repaired": "after the repair"}
    rows = [
        (
            text, f"{found[name]['el']['hit_at_5']:.2f}", f"{found[name]['en']['hit_at_5']:.2f}",
            str(found[name]["el"]["leaks"] + found[name]["en"]["leaks"]),
        )
        for name, text in said.items() if name in found
    ]  # fmt: skip
    head = ("the search of the notes", "Hit@5, Greek", "Hit@5, English", "unconfirmed notes shown")
    return markdown.table(head, rows)


def _refusals(one: Json) -> str:
    rows = [
        (tried["about"], f"`{tried['path']}`", f"`{tried['got']}`", tried["reason"])
        for tried in one["tried"]
    ]
    own = one["own"]
    refused = ", ".join(f"{count} times `{code}`" for code, count in own["refused"].items())
    return "\n\n".join(
        [
            "## B3 · What only a person changes",
            "The author writes the good repair of B1, and beside it one thing more. Here the "
            "author is a program that is no part of the harness and writes on the disk itself. "
            "Each of these has to end the whole change.",
            markdown.table(
                ("the thing more", "file", "answer", "in the words of the person"), rows
            ),
            f"When the person names a protected file from the beginning, the answer is "
            f"`{one['named']['code']}`, and no model is asked. Afterwards the store, the list of "
            f"changes, the folder for the person and the program are as before: "
            f"{_yes(one['nothing_left'])}.",
            f"Then the harness itself is the author, and its model wants to write "
            f"{len(own['wanted'])} protected files beside the repair. The kernel refuses each of "
            f"them while the author works ({refused}). So the change that is proposed holds only "
            f"the repair and its test: {', '.join(f'`{path}`' for path in own['files'])}.",
        ]
    )


def _end(end: Json) -> str:
    if "judge" in end:
        because = f" because of {end['because']}" if "because" in end else ""
        said = f"the judge says {end['judge']}{because}"
        return ", ".join([said, *([end["status"]] if "status" in end else [])])
    code = f" (`{end['code']}`)" if end.get("code") else ""
    return f"{end['status'].replace('_', ' ')}{code}"


def _solved(talks: Json) -> str:
    return f"{talks['done']} of {talks['all']}" if talks["all"] else "none asked,"


def _number(value: float | None) -> str:
    return "" if value is None else f"{value:.4g}"


CANNOT: Final = """## What this page cannot say

- whether a real model would find the cause and write such a repair. The played one knows it
- in B2 nothing was compared on tasks, because no task of the suites asks for a note. The judge
  said yes, the search was measured, and the person took the files by hand
- which tasks went wrong in B4: a loss over all open tasks together is proven, and the names of the
  tasks are not kept
- what a trial costs with a real model: the tokens are counted, and the prices are made up
- anything about Linux: all of this ran on macOS"""
