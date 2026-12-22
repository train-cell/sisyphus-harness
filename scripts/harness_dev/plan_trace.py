"""Check that every requirement of the plan is linked to code, a test and a result (plan §19.3).

Without options it checks the chunks marked done. `--all` demands the complete plan. A test counts
only when it passed in the last `scripts/check.sh --full`.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

from harness_dev.plan import Plan, load_plan
from harness_dev.repo import DEFAULT_ROOT, CheckError, code_tree, git

COLUMNS = ("ID", "Plan", "Covers", "Requirement", "Code", "Test", "Result")
STATES = {"planned", "building", "done"}
CODE = re.compile(r"`([^`]+)`")
SECTION = re.compile(r"§(\d+:[a-z0-9-]+|\d+(?:\.\d+)?|[A-D](?::[a-z0-9-]+)?|H\d+)|\b(H\d+)\b")
LIVE = "pending-live"
PHASE_MILESTONES = {
    "P0": ("M0",),
    "P1": ("M1", "M2"),
    "P2": ("M1", "M2"),
    "P3": ("M3", "M4"),
    "P4": ("M3", "M6"),
    "P5": ("M5", "M2"),
    "P6": ("M7", "M8"),
    "P7": ("M8",),
}


@dataclass(frozen=True)
class Row:
    file: str
    line: int
    values: dict[str, str]

    @property
    def place(self) -> str:
        return f"{self.file}:{self.line} {self.values.get('ID', '?')}"

    def names(self, column: str) -> list[str]:
        return [item.strip() for item in CODE.findall(self.values.get(column, ""))]

    @property
    def covers(self) -> list[str]:
        return re.findall(
            r"(?:I:M\d\.\d#\d+|G:M\d#\d+|S:[ABG]\d|H14:P\d#[DE]\d+)", self.values["Covers"]
        )

    @property
    def sections(self) -> set[str]:
        return {first or second for first, second in SECTION.findall(self.values["Plan"])}


@dataclass
class TraceFile:
    name: str
    path: Path
    header: dict[str, str] = field(default_factory=dict)
    rows: list[Row] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)

    @property
    def status(self) -> str:
        return self.header.get("Status", "")


@dataclass
class Results:
    tests: dict[str, str]
    steps: dict[str, str]
    code_tree: str
    mode: str

    @staticmethod
    def load(path: Path) -> Results | None:
        if not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        steps = {name: item["status"] for name, item in data["steps"].items()}
        return Results(data["tests"], steps, data.get("code_tree", ""), data["mode"])

    def problem_with_group(self, prefix: str) -> str | None:
        found = {key: value for key, value in self.tests.items() if key.startswith(prefix)}
        if not found:
            return f"test {prefix.rstrip('[:')} did not run in the last full check"
        bad = [key for key, value in found.items() if value != "passed"]
        return f"did not pass: {', '.join(bad[:3])}" if bad else None

    def problem_with(self, reference: str) -> str | None:
        if reference.startswith("check:"):
            state = self.steps.get(reference.removeprefix("check:"))
            return None if state == "passed" else f"check step {reference} is {state or 'unknown'}"
        if "::" not in reference:
            return f"{reference!r} is not a test reference (path::name or check:step)"
        path, _, name = reference.partition("::")
        if name == "*":
            return self.problem_with_group(path + "::")
        if reference not in self.tests and not name.endswith("]"):
            # A test with parameters is recorded once for each parameter set.
            return self.problem_with_group(reference + "[")
        state = self.tests.get(reference)
        return None if state == "passed" else f"test {reference} {state or 'did not run'}"


def split_row(line: str) -> list[str]:
    cells = re.split(r"(?<!\\)\|", line.strip().strip("|"))
    return [cell.strip().replace("\\|", "|") for cell in cells]


def read_trace(path: Path, root: Path) -> TraceFile:
    trace = TraceFile(path.stem, path)
    relative = path.relative_to(root).as_posix()
    columns: list[str] = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        header = re.match(r"^(Status|Merge|Reviews|Verified): (.+)$", line)
        if header:
            trace.header[header.group(1)] = header.group(2).strip()
        if not line.startswith("|"):
            columns = [] if not line.strip() else columns
            continue
        cells = split_row(line)
        if cells[0] == "ID":
            columns = cells
            if tuple(cells) != COLUMNS:
                trace.problems.append(f"{relative}:{number}: columns must be {', '.join(COLUMNS)}")
        elif columns and not set(line) <= set("|-: "):
            if len(cells) != len(columns):
                trace.problems.append(
                    f"{relative}:{number}: {len(cells)} cells, not {len(columns)}"
                )
                continue
            trace.rows.append(Row(relative, number, dict(zip(columns, cells, strict=True))))
    if trace.status not in STATES:
        trace.problems.append(f"{relative}: Status must be one of {', '.join(sorted(STATES))}")
    return trace


def check_row(row: Row, root: Path, plan: Plan, results: Results | None) -> list[str]:
    problems: list[str] = []
    values = row.values
    if not re.fullmatch(r"(?:M\d\.\d|gate-M\d|sections)-R\d+", values["ID"]):
        problems.append("ID must look like M1.4-R1")
    if not values["Requirement"]:
        problems.append("has no requirement text")
    if not row.sections:
        problems.append("has no plan section (write §7.3, §B:sandbox or H6)")
    known = section_names(plan)
    problems += [f"plan has no section {name}" for name in row.sections if name not in known]
    problems += [f"plan has no anchor {name}" for name in row.covers if name not in plan.anchors]
    result = values["Result"]
    if result.startswith(LIVE):
        if not re.match(rf"{LIVE}: \S.+", result):
            problems.append(f"{LIVE} needs a reason: `{LIVE}: needs a phone`")
        only_live = [name for name in row.covers if not name.startswith("H14:")]
        if only_live:
            problems.append(
                f"{', '.join(only_live)} belongs to a build gate and cannot stay pending"
            )
        return [f"{row.place}: {text}" for text in problems]
    if not re.match(r"(?:pass|replaced: D\d+)$", result):
        problems.append(f"result is {result or 'missing'!r}, not pass")
    code = row.names("Code")
    if not code:
        problems.append("names no code")
    problems += [text for item in code for text in [missing_code(item, root)] if text]
    tests = row.names("Test")
    if not tests:
        problems.append("names no test")
    for reference in tests:
        path = reference.partition("::")[0]
        if "::" in reference and not (root / path).is_file():
            problems.append(f"test file {path} does not exist")
        elif results is None:
            problems.append("there is no result of a full check; run scripts/check.sh --full")
        else:
            text = results.problem_with(reference)
            if text:
                problems.append(text)
    return [f"{row.place}: {text}" for text in problems]


def missing_code(item: str, root: Path) -> str | None:
    path, _, symbol = item.partition("#")
    target = root / path
    if not target.exists():
        return f"{path} does not exist"
    if symbol and (not target.is_file() or symbol not in target.read_text(encoding="utf-8")):
        return f"{path} does not contain {symbol!r}"
    return None


def section_names(plan: Plan) -> set[str]:
    names = set(plan.sections)
    names |= {name.split(":")[0] for name in names} | {name.split(".")[0] for name in names}
    untraced = {f"{major}.{minor}" for major in (1, 2, 18, 19) for minor in range(10)}
    return names | {str(number) for number in range(22)} | untraced


def check_header(trace: TraceFile, root: Path) -> list[str]:
    problems: list[str] = []
    merge = trace.header.get("Merge", "")
    if not re.fullmatch(r"[0-9a-f]{7,40}", merge):
        problems.append(f"{trace.name}: done without a merge commit")
    else:
        known = subprocess.run(
            ["git", "-C", str(root), "merge-base", "--is-ancestor", merge, "HEAD"],
            capture_output=True,
            check=False,
        )
        if known.returncode != 0:
            problems.append(f"{trace.name}: merge commit {merge} is not part of this history")
        elif trace.name.startswith("M") and trace.name not in git(
            root, "log", "-1", "--format=%B", merge
        ):
            problems.append(f"{trace.name}: merge commit {merge} does not name the chunk")
    problems += [
        f"{trace.name}: done without a line '{key}: ...'"
        for key in ("Reviews", "Verified")
        if not trace.header.get(key)
    ]
    return problems


def uncovered(anchors: Iterable[str], rows: list[Row], plan: Plan) -> list[str]:
    covered = {name for row in rows for name in row.covers}
    return [
        f"{name}: no row covers: {plan.anchors[name]}" for name in anchors if name not in covered
    ]


def phase_done(phase: str, passed: set[str]) -> bool:
    return all(milestone in passed for milestone in PHASE_MILESTONES[phase])


def verify(root: Path, everything: bool, only: str | None) -> tuple[list[str], str]:
    plan = load_plan(root / "docs" / "PLAN.md")
    folder = root / "docs" / "trace"
    traces = {path.stem: read_trace(path, root) for path in sorted(folder.glob("*.md"))}
    results = Results.load(root / ".cache" / "check" / "last-full.json")
    problems: list[str] = []
    chosen = [traces[only]] if only and only in traces else list(traces.values())
    if only and only not in traces:
        return [f"{only}: has no trace file"], ""
    done = {name for name, trace in traces.items() if trace.status == "done"}
    active = [trace for trace in chosen if trace.status == "done" or only]
    for trace in chosen:
        problems += trace.problems
    for trace in active:
        if trace.status == "done":
            problems += check_header(trace, root)
        if not trace.rows:
            problems.append(f"{trace.name}: has no requirement rows")
        for row in trace.rows:
            problems += check_row(row, root, plan, results)
        ids = [row.values["ID"] for row in trace.rows]
        problems += [f"{trace.name}: {name} appears twice" for name in ids if ids.count(name) > 1]
        if trace.name in plan.cards:
            problems += uncovered(plan.anchors_of_chunk(trace.name), trace.rows, plan)
    if only:
        return sorted(set(problems)), f"{len(chosen[0].rows)} rows"
    rows = [row for trace in active for row in trace.rows]
    passed = {name.removeprefix("gate-") for name in done if name.startswith("gate-")}
    for milestone in sorted(passed):
        problems += uncovered(plan.anchors_with(f"G:{milestone}#"), rows, plan)
        wanted = [f"S:{k}" for k, v in plan.scenario_milestone.items() if v == milestone]
        problems += uncovered(wanted, rows, plan)
    for phase in PHASE_MILESTONES:
        if everything or phase_done(phase, passed):
            problems += uncovered(plan.anchors_with(f"H14:{phase}#"), rows, plan)
    if everything:
        problems += check_everything(plan, traces, done, rows, passed)
        if results and results.code_tree != code_tree(root):
            problems.append("the last full check ran on other code; run scripts/check.sh --full")
    summary = f"{len(done & set(plan.cards))}/{len(plan.cards)} chunks done, {len(rows)} rows"
    return sorted(set(problems)), summary


def check_everything(
    plan: Plan, traces: dict[str, TraceFile], done: set[str], rows: list[Row], passed: set[str]
) -> list[str]:
    problems: list[str] = []
    for chunk in plan.cards:
        if chunk not in traces:
            problems.append(f"{chunk}: has no trace file")
        elif chunk not in done:
            problems.append(f"{chunk}: is not done")
    milestones = {chunk[:2] for chunk in plan.cards}
    problems += [f"build gate {name}: has not passed" for name in sorted(milestones - passed)]
    problems += uncovered(plan.anchors, rows, plan)
    named = {name for row in rows for name in row.sections}
    problems += [
        f"§{name}: no row refers to this section ({title})"
        for name, title in plan.sections.items()
        if name not in named
    ]
    return problems


def skeleton(plan: Plan, chunk: str) -> str:
    card = plan.cards[chunk]
    lines = [
        f"# {chunk} · {plan.titles.get(chunk, '')}",
        "",
        "Status: planned",
        f"Sections to read: {card.read}",
        "",
        "| " + " | ".join(COLUMNS) + " |",
        "|" + "---|" * len(COLUMNS),
    ]
    for number, (anchor, text) in enumerate(plan.anchors_of_chunk(chunk).items(), start=1):
        safe = text.replace("|", "\\|")
        lines.append(f"| {chunk}-R{number} | §? | {anchor} | {safe} |  |  | open |")
    return "\n".join(lines) + "\n"


def table(root: Path, plan: Plan) -> str:
    folder = root / "docs" / "trace"
    lines = ["| Chunk | Title | Plan | Status | Merge | Check |", "|---|---|---|---|---|---|"]
    for chunk, card in plan.cards.items():
        path = folder / f"{chunk}.md"
        trace = read_trace(path, root) if path.is_file() else None
        status = trace.status if trace else "not started"
        merge = trace.header.get("Merge", "-") if trace else "-"
        check = "check.sh --full passed" if status == "done" else "-"
        title = plan.titles.get(chunk, "")
        lines.append(f"| {chunk} | {title} | {card.read} | {status} | {merge} | {check} |")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--all", action="store_true", help="demand the complete plan")
    parser.add_argument("--chunk", help="check one trace file, also while it is being built")
    parser.add_argument(
        "--anchors", metavar="PREFIX", help="list anchors, for example I:M1.4 or G:M1"
    )
    parser.add_argument("--new", metavar="CHUNK", help="write a trace file with the card's rows")
    parser.add_argument("--table", action="store_true", help="print the table of all chunks")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        plan = load_plan(root / "docs" / "PLAN.md")
        if options.anchors is not None:
            for name, text in plan.anchors_with(options.anchors).items():
                print(f"{name}\t{text}")
            return 0
        if options.table:
            print(table(root, plan))
            return 0
        if options.new:
            target = root / "docs" / "trace" / f"{options.new}.md"
            if options.new not in plan.cards or target.exists():
                print(f"trace: {options.new} is unknown or already has a file", file=sys.stderr)
                return 2
            target.write_text(skeleton(plan, options.new), encoding="utf-8")
            print(target.relative_to(root))
            return 0
        problems, summary = verify(root, options.all, options.chunk)
    except (CheckError, OSError, ValueError, KeyError) as error:
        print(f"trace: could not run: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    for problem in problems:
        print(problem)
    print(f"trace: {len(problems)} problem(s); {summary}", file=sys.stderr)
    return 1 if problems else 0
