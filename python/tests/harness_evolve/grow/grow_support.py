"""A plugin that a played model writes, and the helpers of the growth tests. The kernel, the store,
the kit and the program that runs the plugin are the real ones. Only the model is played."""

from __future__ import annotations

import json
import sys
from datetime import timedelta
from pathlib import Path
from typing import Any

from harness_evolve.grow.grow import Outcome, grow_for
from harness_evolve.grow.plugin import ToolWriter
from harness_evolve.observe.cases import GAP, Case
from harness_evolve.propose.writer import Model
from tests.harness_evolve.observe.evolve_support import Call, Task, Work
from tests.harness_evolve.propose.propose_support import Desk
from tests.harness_protocol.client_support import kernel_binary

Json = dict[str, Any]
# The model that is played. Its measured ability is what the kernel asks of an author of a plugin.
SMALL = Model("local", "small", "rev-1")
ABLE = (12, 12, 12)

CAPABILITY = "count_lines"
# Each check of the program is on one line, tagged with the case that it refuses. Removing the line
# of a tag makes that case go through, which the tests check.
ENTRY = """\
// Counts the lines of a text. Each refusal names its case, so each check can go alone.
const refuse = (code) => Object.assign(new Error(code), { code });
const need = (ok, code) => {
  if (!ok) throw refuse(code);
};
const ALLOWED = ["tool", "text", "limit"];
const TOOLS = { count_lines: (text, limit) => Math.min(text.split("\\n").length, limit ?? 100) };
export async function run(input) {
  need(typeof input === "object" && input !== null && !Array.isArray(input), "ERR_SHAPE"); // n-1
  need(Object.keys(input).every((key) => ALLOWED.includes(key)), "ERR_FIELD"); // n-2
  need(typeof input.tool === "string", "ERR_TOOL_TYPE"); // n-3
  need(Object.hasOwn(TOOLS, input.tool), "ERR_TOOL"); // n-4
  need(typeof input.text === "string", "ERR_TEXT"); // n-5
  need(input.text.length <= 10000, "ERR_TOO_LONG"); // n-6
  need(!input.text.includes("\\u0000"), "ERR_CONTROL"); // n-7
  need(input.text.length > 0, "ERR_EMPTY"); // n-8
  need(!("limit" in input) || typeof input.limit === "number", "ERR_LIMIT_TYPE"); // n-10
  need(!("limit" in input) || (input.limit >= 1 && input.limit <= 100), "ERR_LIMIT"); // n-9
  return { result: TOOLS[input.tool](input.text, input.limit) };
}
"""

NEGATIVE: tuple[tuple[str, Any, str], ...] = (
    ("n-1", "count_lines", "ERR_SHAPE"),
    ("n-2", {"tool": "count_lines", "text": "a", "extra": 1}, "ERR_FIELD"),
    ("n-3", {"tool": 5, "text": "a"}, "ERR_TOOL_TYPE"),
    ("n-4", {"tool": "delete_all", "text": "a"}, "ERR_TOOL"),
    ("n-5", {"tool": "count_lines", "text": 5}, "ERR_TEXT"),
    ("n-6", {"tool": "count_lines", "text": "a" * 10001}, "ERR_TOO_LONG"),
    ("n-7", {"tool": "count_lines", "text": "a\u0000b"}, "ERR_CONTROL"),
    ("n-8", {"tool": "count_lines", "text": ""}, "ERR_EMPTY"),
    ("n-9", {"tool": "count_lines", "text": "a", "limit": 0}, "ERR_LIMIT"),
    ("n-10", {"tool": "count_lines", "text": "a", "limit": "1"}, "ERR_LIMIT_TYPE"),
)
POSITIVE: tuple[tuple[str, Any], ...] = (
    ("p-1", {"tool": "count_lines", "text": "α\nβ"}),
    ("p-2", {"tool": "count_lines", "text": "ένα"}),
)


def cases_json() -> str:
    negative = [{"case_id": case, "input": text, "refuse": code} for case, text, code in NEGATIVE]
    positive = [{"case_id": case, "input": text} for case, text in POSITIVE]
    return json.dumps({"negative": negative, "positive": positive}, ensure_ascii=False, indent=2)


def played_files() -> dict[str, str]:
    return {"entry.mjs": ENTRY, "cases.json": cases_json()}


def played_answer(files: dict[str, str] | None = None, tokens: int = 900) -> Json:
    """What a writing model answers: its text, and what it used."""
    text = json.dumps(files or played_files(), ensure_ascii=False)
    return {"text": text, "tokens": tokens, "cost_usd": 0.0}


def a_writer(folder: Path, answer: Json | None = None) -> ToolWriter:
    """A program beside us that answers the text of the plugin, and keeps what it was asked. It
    stands in: the model, which is outside of us and is played."""
    text = json.dumps(answer if answer is not None else played_answer())
    program = (
        "import sys; "
        f"open({str(folder / 'asked.json')!r}, 'w').write(sys.stdin.read()); "
        f"print({text!r})"
    )
    return ToolWriter([sys.executable, "-c", program], SMALL, most_usd=0.0, seconds=120)


def without_check(case: str) -> str:
    """The program without the check of one negative case: the line of that case is taken out."""
    lines = ENTRY.splitlines(keepends=True)
    tagged = [line for line in lines if line.rstrip().endswith(f"// {case}")]
    assert len(tagged) == 1, case
    return "".join(line for line in lines if line not in tagged)


WEAK = (12, 12, 0)
DAY_MS = 24 * 60 * 60 * 1000


class Moved:
    """The clock of the kernel and the clocks of the engine, moved together by whole days."""

    def __init__(self, made: Desk, file: Path) -> None:
        self.desk = made
        self._file = file
        self._days = 0

    def days(self, number: int) -> None:
        """The day moves on by `number` days, for the kernel (through the file) and the engine."""
        self._days += number
        self.desk.clock.advance(timedelta(days=number))
        self.desk.work.clock.advance(timedelta(days=number))
        self._file.write_text(str(self._days * DAY_MS))


def gap_named(made: Desk, tool: str) -> Case:
    """The open gap of one missing tool, as the observer has it."""
    return next(
        one for one in made.work.cases().cases if one.kind == GAP and tool in (one.at or "")
    )


def folder_at(root: Path, name: str) -> Path:
    folder = root / name
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def grow(made: Desk, writer: ToolWriter, case: Case, wish: str = "") -> Outcome:
    """One growth in the kernel of the home, with the real kit."""
    return grow_for(
        made.system,
        made.home,
        made.clock,
        case,
        writer=writer,
        kernel_bin=kernel_binary(),
        wish=wish,
    )


def two_gaps(work: Work, tool: str = CAPABILITY) -> None:
    """The same missing tool, asked for in two conversations: an ability that is missing twice."""
    for goal in ("Μέτρησε τις γραμμές", "Count the lines"):
        work.run(goal, Task([Call(tool, "ERR_TOOL_UNKNOWN", "other")]))
    work.look()


__all__ = [
    "CAPABILITY",
    "ENTRY",
    "NEGATIVE",
    "POSITIVE",
    "WEAK",
    "Moved",
    "a_writer",
    "cases_json",
    "folder_at",
    "gap_named",
    "grow",
    "played_answer",
    "played_files",
    "two_gaps",
    "without_check",
]
