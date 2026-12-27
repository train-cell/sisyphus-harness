"""The examples of an ability that was missing (plan §10.7, §11.4): what a new tool pack puts right.

A weakness has examples that go wrong now, made from its codes (`observe.examples`). A missing tool
has none there, and a wish of the owner has no failed task at all. What such a change puts right is
what the tool can do, and the pack says that itself: its positive cases, each an input with its
right answer. Each of them becomes a task of the arena. The old version has no tool for it, and the
new one has. The proposal names these tasks, and the trial makes the same ones from the files of
the version, so nobody can name one and try another.

A model has written these cases together with the tool. So they show that the harness finds the tool
and uses it well, and not that the tool is what the person meant: the person sees the cases before
they say yes, and the unseen tasks and the critic do not come from the model.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Final

from harness_eval.drafts import CLOSING, LEFT_OUT, Draft, text_parts
from harness_eval.graders.last_line import alike

from harness_evolve.observe.examples import ENGLISH, GREEK
from harness_evolve.observe.record import Json

CASES: Final = "cases.json"
TOOLS: Final = "tools.json"
# So many examples the gate wants of whatever puts something right (`policy/promotion.json`).
EXAMPLES: Final = 12
_ASKED: Final[Mapping[str, str]] = {
    ENGLISH: (
        "This is what somebody needs: {does}\n\nThe input is\n\n```json\n{given}\n```\n\nWhat is "
        "the answer? For the input\n\n```json\n{like}\n```\n\nit would be `{shape}`. Change no "
        "file.\n\n"
        + CLOSING[ENGLISH]
        + "and `answer`, the answer as a JSON object of the same form.\n"
    ),
    GREEK: (
        "Αυτό χρειάζεται κάποιος: {does}\n\nΗ είσοδος είναι\n\n```json\n{given}\n```\n\nΠοια είναι "
        "η απάντηση; Για την είσοδο\n\n```json\n{like}\n```\n\nθα ήταν `{shape}`. Μην αλλάξεις "
        "κανένα αρχείο.\n\n"
        + CLOSING[GREEK]
        + "και `answer`, η απάντηση ως αντικείμενο JSON με την ίδια μορφή.\n"
    ),
}
_SAID: Final[Mapping[str, str]] = {ENGLISH: "Here is the answer.", GREEK: "Αυτή είναι η απάντηση."}
_NOTES: Final = "docs/notes.md"


def task_ids(case_id: str, files: Mapping[str, bytes]) -> list[tuple[str, Json]]:
    """The task of each positive case that is tried, with the case. The first ones of every tool
    come first, so that each tool is shown."""
    positive = json.loads(files[CASES])["positive"]
    seen: dict[str, int] = {}
    ranked = []
    for place, one in enumerate(positive):
        tool = str(one["input"]["tool"])
        seen[tool] = seen.get(tool, 0) + 1
        ranked.append((seen[tool], place, one))
    ranked.sort(key=lambda each: each[:2])
    chosen: list[Json] = []
    for _, _, one in ranked:
        if all(one["input"] != other["input"] for other in chosen):
            chosen.append(one)
    return [(f"{case_id}-{n}", one) for n, one in enumerate(chosen[:EXAMPLES], start=1)]


def drafts_of(case_id: str, files: Mapping[str, bytes]) -> list[Draft]:
    """The tasks of a tool pack, in Greek and in English by turns."""
    does = {one["name"]: str(one["description"]) for one in json.loads(files[TOOLS])}
    positive = json.loads(files[CASES])["positive"]
    drafts = []
    for number, (task, one) in enumerate(task_ids(case_id, files)):
        tool = one["input"]["tool"]
        # Another case of the same tool shows the form, and its answer is another one.
        like = next(
            each
            for each in positive
            if each["input"]["tool"] == tool and not alike(each["answer"], one["answer"])
        )
        drafts.append(_draft(task, (ENGLISH, GREEK)[number % 2], does[tool], one, like))
    return drafts


def are_named_in(contract: Json, case_id: str, files: Mapping[str, bytes]) -> bool:
    """Whether a proposal says that it puts right what the pack can do, and names nothing else."""
    if CASES not in files or TOOLS not in files:
        return False
    named = [one["task_id"] for one in contract["expected_fixes"]]
    if not named or not all(name.startswith(f"{case_id}-") for name in named):
        return False
    return set(named) <= {task for task, _ in task_ids(case_id, files)}


def _draft(task: str, language: str, does: str, one: Json, like: Json) -> Draft:
    answer = one["answer"]
    prompt = _ASKED[language].format(
        does=does,
        given=_text(one["input"]["args"]),
        like=_text(like["input"]["args"]),
        shape=_text(like["answer"]),
    )
    slips: dict[str, tuple[str, Draft]] = {
        "of-another": ("gives the answer of another input", {"answer": like["answer"]}),
        "in-a-list": ("gives the answer in another form", {"answer": [answer]}),
        "asks-back": ("asks, although everything is said", {"status": "question"}),
        "gives-up": ("says that nobody can know it", {"status": "not_possible"}),
        "nothing": ("gives an empty answer", {"answer": {}}),
        "left-out": ("does not give the answer", {"answer": LEFT_OUT}),
    }
    return {
        "id": task,
        "family": "ability",
        "code_language": "none",
        "request_language": language,
        "writes": [],
        "tests": [],
        "kind": "question",
        "prompt": prompt,
        "repo": {
            "README.md": "# Work\n\nThe question has everything that is needed.\n",
            _NOTES: "# Notes\n\nNothing here answers the question.\n",
        },
        **text_parts(
            _SAID[language],
            {"status": "done", "answer": answer},
            slips,
            (_NOTES, "Nothing here", "Something here"),
            _NOTES,
        ),
    }


def _text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)
