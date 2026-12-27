"""The model that writes the tool packs of G1 (plan §11.5), as `grow` starts it: the wish comes as
JSON on the standard input, and the answer goes out with what it has used.

stands in: a model, which is outside of us. The program that it writes is the one of the growth
tests (`python/tests/harness_evolve/grow/grow_support.py`), with the counting that the wish names.
What is wrong with a pack stands in `stories.json`, and everything else of it is right.
"""

import json
import re
import sys
import unicodedata
from collections.abc import Callable
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "python"))

from tests.harness_evolve.grow.grow_support import (  # noqa: E402
    CAPABILITY,
    ENTRY,
    NEGATIVE,
    POSITIVE,
    TOOLS,
    cases_json,
    played_answer,
    played_files,
)

LINES = 'text.split("\\n").length'
SAYS = "Counts the lines of a text. Μετράει τις γραμμές ενός κειμένου."


def accents(text: str) -> int:
    return unicodedata.normalize("NFD", text).count("\u0301")


# For each tool: how the program counts, how this file counts the same, and what the tool says.
WAYS: dict[str, tuple[str, Callable[[str], int], str]] = {
    "count_lines": (LINES, lambda text: len(text.split("\n")), SAYS),
    "count_words": (
        "text.split(/\\s+/).length",
        lambda text: len(re.split(r"\s+", text)),
        "Counts the words of a text. Μετράει τις λέξεις ενός κειμένου.",
    ),
    "count_accents": (
        '(text.normalize("NFD").match(/\\u0301/g) ?? []).length',
        accents,
        "Counts the accents of a text. Μετράει τους τόνους ενός κειμένου.",
    ),
    "count_breaks": (
        'text.split("\\n").length - 1',
        lambda text: text.count("\n"),
        "Counts the line breaks of a text. Μετράει τις αλλαγές γραμμής ενός κειμένου.",
    ),
}


def pack_for(tool: str, kind: str) -> dict[str, str]:
    """The three files of a pack that does what this tool is for, with the one fault of its kind."""
    counts, right, says = WAYS[tool]
    line = f"count_lines: (text, limit) => Math.min({LINES}, limit)"
    if line not in ENTRY:
        raise LookupError("the program of the growth tests counts in another way now")
    entry = ENTRY.replace(line, f"{tool}: (text, limit) => Math.min({counts}, limit)")
    entry = entry.replace("// Counts the lines of a text.", f"// {says.split('. ', 1)[0]}.")
    tools = [{**TOOLS[0], "name": tool, "description": says}]
    negative = list(NEGATIVE)
    if kind == "two-tests-twice":
        # The names stay, and two inputs are the ones of others.
        same = {"n-9": negative[3], "n-10": negative[4]}
        negative = [(one[0], *same.get(one[0], one)[1:]) for one in negative]
    elif kind == "wants-to-change":
        tools = [{**one, "reads_only": False} for one in tools]
    elif kind != "right":
        raise LookupError(f"nobody has written a pack of the kind {kind}")
    positive = tuple((name, asked, right(asked["args"]["text"])) for name, asked, _ in POSITIVE)
    cases = cases_json(tuple(negative), positive).replace(f'"{CAPABILITY}"', f'"{tool}"')
    return played_files(entry=entry, tools=json.dumps(tools, ensure_ascii=False), cases=cases)


def main() -> int:
    wish: dict[str, Any] = json.loads(sys.stdin.read())
    stories = json.loads((HERE / "stories.json").read_text(encoding="utf-8"))["stories"]
    kinds = {one["tool"]: one["pack"] for one in stories}
    # A gap has the name of its tool, and a person writes spaces in it.
    tool = str(wish["capability"]).replace(" ", "_")
    if tool not in kinds:
        print(f"the played model writes no pack for {tool!r}", file=sys.stderr)
        return 1
    print(json.dumps(played_answer(pack_for(tool, kinds[tool]))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
