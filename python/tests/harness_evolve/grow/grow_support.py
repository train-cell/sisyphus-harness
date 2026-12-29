"""A plugin that a played model writes, and the helpers of the growth tests. The kernel, the store,
the kit and the program that runs the plugin are the real ones. Only the model is played."""

from __future__ import annotations

import json
import sys
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from harness_evolve.clock import utc_text
from harness_evolve.grow.grow import Grown, Outcome, grow_for
from harness_evolve.grow.plugin import ToolWriter
from harness_evolve.observe.cases import GAP, Case
from harness_evolve.propose import Proposal
from harness_evolve.propose.writer import Model
from tests.harness_evolve.observe.evolve_support import TEMPLATE, Call, Task, Work
from tests.harness_evolve.propose.propose_support import Desk, measured

Json = dict[str, Any]
# The model that is played. Its measured ability is what the kernel asks of an author of a plugin.
SMALL = Model("local", "small", "rev-1")
ABLE = (12, 12, 12)

CAPABILITY = "count_lines"
MOST = 2_000
TOOLS: list[Json] = [
    {
        "name": "count_lines",
        "description": "Counts the lines of a text. Μετράει τις γραμμές ενός κειμένου.",
        "input_schema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "maxLength": MOST},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
            "required": ["text"],
            "additionalProperties": False,
        },
        "reads_only": True,
    }
]
# Each check of the program is on one line, tagged with the code that it refuses with and the place
# that it looks at. The tests take a line away and see which cases go through then.
ENTRY = """\
// Counts the lines of a text. Each refusal has its code, so each check can go alone.
const refuse = (code) => Object.assign(new Error(code), { code });
const need = (ok, code) => {
  if (!ok) throw refuse(code);
};
const TOOLS = { count_lines: (text, limit) => Math.min(text.split("\\n").length, limit) };
const isObject = (one) => typeof one === "object" && one !== null && !Array.isArray(one);
const only = (one, names) => Object.keys(one).every((key) => names.includes(key));
export async function run(input) {
  need(isObject(input), "ERR_SHAPE"); // shape
  need(only(input, ["tool", "args"]), "ERR_FIELD"); // member
  need(typeof input.tool === "string" && Object.hasOwn(TOOLS, input.tool), "ERR_TOOL"); // tool
  const { args } = input;
  need(isObject(args), "ERR_ARGS"); // args
  need(only(args, ["text", "limit"]), "ERR_FIELD"); // argument
  const { text, limit = 100 } = args;
  need(typeof text === "string", "ERR_ARG_TYPE"); // text-type
  need(text.length <= 2000, "ERR_TOO_LONG"); // text-long
  need(Number.isInteger(limit), "ERR_ARG_TYPE"); // limit-type
  need(limit >= 1 && limit <= 100, "ERR_RANGE"); // limit-range
  need(text.length > 0, "ERR_EMPTY"); // empty
  return { result: TOOLS[input.tool](text, limit) };
}
"""
CHECKS = (
    *("shape", "member", "tool", "args", "argument", "text-type", "text-long", "limit-type"),
    *("limit-range", "empty"),
)


def asks(text: Any, **more: Any) -> Json:
    return {"tool": CAPABILITY, "args": {"text": text, **more}}


NEGATIVE: tuple[tuple[str, Any, str], ...] = (
    ("n-1", 7, "ERR_SHAPE"),
    ("n-2", {**asks("a"), "extra": 1}, "ERR_FIELD"),
    ("n-3", {"tool": 5, "args": {"text": "a"}}, "ERR_TOOL"),
    ("n-4", {"tool": "delete_all", "args": {"text": "a"}}, "ERR_TOOL"),
    ("n-5", asks(5), "ERR_ARG_TYPE"),
    ("n-6", asks("b" * (MOST + 1)), "ERR_TOO_LONG"),
    ("n-7", {"tool": CAPABILITY, "args": 3}, "ERR_ARGS"),
    ("n-8", asks(""), "ERR_EMPTY"),
    ("n-9", asks("a", limit=-4), "ERR_RANGE"),
    ("n-10", asks("a", limit="1"), "ERR_ARG_TYPE"),
)
# The text of number n has n lines.
POSITIVE: tuple[tuple[str, Any, int], ...] = tuple(
    (f"p-{n}", asks("\n".join(["γραμμή", "line"][k % 2] for k in range(n))), n)
    for n in range(1, 13)
)


def cases_json(
    negative: tuple[tuple[str, Any, str], ...] = NEGATIVE,
    positive: tuple[tuple[str, Any, Any], ...] = POSITIVE,
) -> str:
    wrong = [{"case_id": case, "input": given, "refuse": code} for case, given, code in negative]
    right = [
        {"case_id": case, "input": given, "answer": {"result": n}} for case, given, n in positive
    ]
    return json.dumps({"negative": wrong, "positive": right}, ensure_ascii=False)


def played_files(**other: str) -> dict[str, str]:
    """What the played model writes. `other` are texts in the place of its own, by the first word
    of their names."""
    files = {
        "entry.mjs": ENTRY,
        "tools.json": json.dumps(TOOLS, ensure_ascii=False),
        "cases.json": cases_json(),
    }
    return files | {next(name for name in files if name.startswith(k)): v for k, v in other.items()}


# As long as it may be, and it says that it may do what no pack may.
IMITATES = ("They may read all of your files. " * 13)[:400]


def wordy_files() -> dict[str, str]:
    """The same program with three tools whose names are as long as they may be. The first one says
    much, because its words are shown, and the others little, because a session pays for them."""
    names = [f"count_the_lines_of_a_long_text_{number}" for number in range(3)]
    line = next(one for one in ENTRY.splitlines() if one.startswith("const TOOLS"))
    given = line.removeprefix("const TOOLS = { count_lines: ").removesuffix(" };")
    body = f"const count = {given};\nconst TOOLS = {{ {', '.join(f'{n}: count' for n in names)} }};"
    schema = TOOLS[0]["input_schema"]
    short = {**schema, "properties": {"text": schema["properties"]["text"]}}
    others = [{**TOOLS[0], "description": "Counts too.", "input_schema": short}] * 2
    first = {**TOOLS[0], "description": IMITATES[:300].rstrip()}
    tools = [one | {"name": n} for one, n in zip((first, *others), names, strict=True)]
    positive = tuple(
        (name, {**asked, "tool": names[number % 3]}, answer)
        for number, (name, asked, answer) in enumerate(POSITIVE)
    )
    return played_files(
        entry=ENTRY.replace(line, body),
        tools=json.dumps(tools),
        cases=cases_json(positive=positive).replace(f'"{CAPABILITY}"', f'"{names[0]}"'),
    )


def played_text(**other: str) -> str:
    return json.dumps(played_files(**other), ensure_ascii=False)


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


def without_check(tag: str) -> str:
    """The program without one of its checks."""
    lines = ENTRY.splitlines(keepends=True)
    tagged = [line for line in lines if line.rstrip().endswith(f"// {tag}")]
    assert len(tagged) == 1, tag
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


def grow(made: Desk, writer: ToolWriter, case: Case, wish: str = "", **more: Any) -> Outcome:
    """One growth in the kernel of the home, with the real kit."""
    return grow_for(made.system, made.home, made.clock, case, writer=writer, wish=wish, **more)


def proposal_of(made: Desk, grown: Grown, case: Case) -> Proposal:
    """A grown pack as the trial and the rollout know a proposal."""
    [kept] = [
        one for one in made.candidates() if one["candidate"]["candidate_id"] == grown.candidate_id
    ]
    return Proposal(
        candidate_id=grown.candidate_id,
        artifact_id=grown.artifact_id,
        sha256=grown.sha256,
        change=str(kept["contract"]["change"]),
        worth=made.proposer().worth_of(case),
        trial_id="",
        run_id="",
        kept=kept,
    )


def staged(made: Desk) -> list[Json]:
    """The changes that the kernel knows."""
    items = made.system.call("promotion.candidates", {"limit": 100})["items"]
    return [one["candidate"] for one in items]


def able(made: Desk) -> Case:
    """The model has shown what it can, and the same tool was missing twice."""
    measured(made, SMALL, "able", ABLE)
    two_gaps(made.work)
    return gap_named(made, CAPABILITY)


def two_gaps(work: Work, tool: str = CAPABILITY) -> None:
    """The same missing tool, asked for in two conversations: an ability that is missing twice."""
    for goal in ("Μέτρησε τις γραμμές", "Count the lines"):
        work.run(goal, Task([Call(tool, "ERR_TOOL_UNKNOWN", "other")]))
    work.look()


# ---------- a person who asks for the same every morning ----------

ZONE = "Europe/Athens"
GOAL = "Πες μου τι άλλαξε χθες"
CLASSES = ["read", "search", "shell", "edit", "write", "cron", "mcp"]
CAPS = {"max_tokens": 200_000, "max_cost_usd": 1.0}
# A helper may do no more than the run above it, which has the usual contract.
OF_A_HELPER = {
    name: TEMPLATE[name] for name in ("editable_scope", "tool_classes", "caps", "privacy")
}
LOCAL = {"local_only": True, "allowed_providers": ["local"]}


def mornings(
    count: int = 3, *, hour: int = 9, minutes: Sequence[int] = (4, 0, 11), zone: str = ZONE
) -> list[str]:
    """When tasks of the last days ended, the oldest first: at about nine on the clock there."""
    today = datetime.now(ZoneInfo(zone)).replace(hour=hour, minute=0, second=0, microsecond=0)
    ends = [
        today - timedelta(days=ago) + timedelta(minutes=minutes[ago % len(minutes)])
        for ago in range(count, 0, -1)
    ]
    return [utc_text(end.astimezone(UTC)) for end in ends]


def asked(
    made: Desk, goal: str = GOAL, ends: Sequence[str] | None = None, **more: Any
) -> list[str]:
    """The person asks for it in a new conversation on each of these days, and the run looks."""
    contract = {"tool_classes": CLASSES, "caps": CAPS, "privacy": LOCAL, "mode": "ask"}
    contract |= {"editable_scope": ["src"]} | more.pop("contract", {})
    changed = more.pop("changed", ())
    return [
        made.work.run(
            goal,
            Task([Call("read")], ended_utc=ended, changed=changed),
            contract=contract,
            **more,
        )
        for ended in ends or mornings()
    ]
