"""The part of `docs/PILOT.md` about G1: from the gap to the question to the owner."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Final

from harness_eval.report import markdown

from harness_experiments.pilot.grown import NOT_MADE, faults_in
from harness_experiments.pilot.person import Json

INTRO: Final = """## G1 · A new tool for a gap that comes again and again

A model asks for a tool that is not there, in three tasks of one person. `grow` finds the gap,
looks for a tool, a skill, a switch, a command or a guide that does it already, and has a pack
written. The kit judges the pack, the Arena tries it, and the gate says its word. Then the person is
asked. Nobody says yes in this story, so nothing new is in use at its end.

**All models are played.** The writer gives a pack that stands in this repository. The model that
solves the tasks of the trial is a small program: it can do the examples of a pack only by calling
the real program of the pack, and every other task it does right by itself. It calls that program
directly, and not through the harness and its sandbox. The kit runs it in the sandbox."""

NOT_SHOWN: Final = """What G1 does not show:

- that a real model writes such a pack, or that it finds and uses it. That needs a real model
- that the regression suite would notice a harm that only a real model has. The played one does all
  the other work right with and without the pack, but for the one pack that is made to harm
- how the pack does in real work after a yes. That has its own test
  (`packages/cli/test/grow/story.test.ts`)
- a cron blueprint for a gap that a tool cannot fill, which the plan wants from M6 on"""


def section(found: Json, played: str) -> str:
    packs: Sequence[Json] = found["packs"]
    rows = [
        (
            one["title"],
            _end(one["wanted"]),
            _end(one["got"]),
            markdown.amount(sum(sum(ends.values()) for ends in one["attempts"].values())),
            one["reason"] or "",
        )
        for one in packs
    ]
    parts = [
        INTRO,
        played,
        markdown.table(("pack", "wanted", "came", "attempts", "the reason"), rows),
    ]
    if faults := faults_in(found):
        parts.append("**Not as the plan wants it:**\n\n" + markdown.bullets(faults))
    for one in packs:
        parts.append(_pack(one))
        if found["tests"] is not None and one["got"]["status"] != NOT_MADE and one is packs[0]:
            parts.append(_tests(found["tests"]))
    return "\n\n".join([*parts, NOT_SHOWN])


def _pack(one: Json) -> str:
    lines = [
        f"the model asked for `{one['tool']}` in {one['tasks']} tasks, and it was not there",
        f"what `grow` said first: {next(iter(one['steps']), 'nothing')}",
    ]
    if one["got"]["status"] == NOT_MADE:
        lines.append(f"nothing was made, and the kernel knows no change: {one['reason']}")
        return "\n\n".join([f"### {one['title']}", one["about"], markdown.bullets(lines)])
    kit, bill = one["kit"], one["bill"]
    rights = ", ".join(
        f"`{right['permission']}` for {' and '.join(f'`{name}`' for name in right['scopes'])}"
        for right in one["rights"]
    )
    lines += [
        f"weakness: {one['weakness']}",
        f"change: {one['change']}",
        f"its rights: {rights}, and nothing else",
        f"the kit: {kit['checks_passed']} of {kit['checks_total']} checks have passed, and "
        f"{kit['negative_refused']} of {kit['negative_total']} wrong inputs were refused as they "
        "have to be",
        f"its cost: {one['price']} tokens in each task that loads it, and "
        f"{markdown.amount(bill['tokens'])} tokens for the whole trial",
        f"the way back: {'; '.join(one['undo'])}",
    ]
    if one["protected"]:
        lines.append(
            "the protected tasks, solved with the pack and without it: "
            + "; ".join(
                f"`{each['task']}` {_share(each['with'])} and {_share(each['without'])}"
                for each in one["protected"]
            )
        )
    new = one["new_run"]
    is_seen = new["is_offered"] or new["is_answered"]
    lines.append(f"in a new task of the person: {'**it is there**' if is_seen else 'not there'}")
    parts = [f"### {one['title']}", one["about"], markdown.bullets(lines)]
    if one["attempts"]:
        parts.append(_checks(one))
        parts.append(_attempts(one["attempts"]))
    else:
        parts.append("There was no trial.")
    parts.append(
        "What the person reads first (`evolve show`). Every line of every file comes after it:\n\n"
        f"```text\n{one['card']}\n```"
    )
    return "\n\n".join(parts)


def _share(count: Sequence[int]) -> str:
    return f"{count[0]} of {count[1]}"


def _checks(one: Json) -> str:
    rows = [
        (check["check"], check["state"].replace("_", " "), f"`{check['code']}`", check["text"])
        for check in one["checks"]
    ]
    return markdown.table(("check of the gate", "result", "code", "in words"), rows)


def _attempts(attempts: Mapping[str, Mapping[str, int]]) -> str:
    names = {
        "baseline": "without the pack",
        "baseline-again": "without it, once more",
        "candidate": "with the pack",
    }
    ends = sorted({end for counts in attempts.values() for end in counts})
    rows = [
        (names[arm], *(markdown.amount(counts.get(end, 0)) for end in ends))
        for arm, counts in attempts.items()
    ]
    return markdown.table(("attempts", *ends), rows)


def _tests(tests: Json) -> str:
    """What each wrong input is good for."""
    rows = [
        (
            f"`{one['id']}`",
            one["by"],
            f"`{one['input'].replace('|', '/')}`",
            f"`{one['refuse']}`",
            "**nothing notices**" if one["without"] is None else f"`{one['without']}`",
            _then(one["then"]),
        )
        for one in tests["cases"]
    ]
    count = len(tests["wrong_programs"])
    return "\n\n".join(
        [
            "#### Its wrong inputs, and what each one is good for",
            f"The program has {count} checks. For each of them the kit was given the same pack "
            "without this one check, and it refused every such pack. The table says for each wrong "
            "input which check it needs, and what the program does with it when that check is "
            "gone. To refuse with another code is wrong too: the model reads the code, and then it "
            "mends the wrong thing.",
            markdown.table(
                (
                    *("wrong input", "written by", "what is given", "has to be refused with"),
                    *("the check", "without the check"),
                ),
                rows,
            ),
        ]
    )


def _then(then: Json | None) -> str:
    if then is None:
        return ""
    [(what, value)] = then.items()
    if what == "answers":
        return "answers as if it were right"
    return f"refuses with `{value}`" if what == "refuses" else f"falls over (`{value}`)"


def _end(end: Json) -> str:
    code = f" (`{end['code']}`)" if end["code"] else ""
    return f"{str(end['status']).replace('_', ' ')}{code}"
