"""Check that every requirement of the plan is linked to code, a test and a result (plan §19.3).

Without options it checks the chunks marked done. `--all` demands the complete plan. A test counts
only when it passed in the last `scripts/check.sh --full`, and only while the code stays the same.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

from harness_dev.plan import Plan, load_plan
from harness_dev.repo import (
    DEFAULT_ROOT,
    CheckError,
    code_tree,
    git,
    is_ancestor,
    only_records_since,
    tracked_and_new_files,
    uncommitted_files,
)
from harness_dev.results import RESULT_FILE

COLUMNS = ("ID", "Plan", "Covers", "Requirement", "Code", "Test", "Result")
STATES = {"planned", "building", "done"}
CODE = re.compile(r"`([^`]+)`")
SECTION = re.compile(r"§(\d+:[a-z0-9-]+|\d+(?:\.\d+)?|[A-D](?::[a-z0-9-]+)?|[HJ]\d+)|\b([HJ]\d+)\b")
ROW_ID = re.compile(r"(?:M\d\.\d|gate-M\d|sections)-R\d+")
LIVE = "pending-live"
FOLDER = "docs/trace"
LEDGER = "docs/EVIDENCE-LEDGER.md"
DECISIONS = "docs/DECISIONS.md"
RUN_CHECK = "run scripts/check.sh --full"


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

    @property
    def is_live(self) -> bool:
        return self.values["Result"].startswith(LIVE)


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
    dirty: bool
    ok: bool
    commit: str
    # Tests that passed only when they ran once more, alone (docs/DECISIONS.md, D53).
    seen_twice: list[str]

    @staticmethod
    def load(root: Path, name: str = RESULT_FILE) -> Results | None:
        path = root / name
        if not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        steps = {name: item["status"] for name, item in data["steps"].items()}
        return Results(
            data["tests"],
            steps,
            data["code_tree"],
            data["mode"],
            data["dirty"],
            data["ok"],
            data["commit"],
            [name for look in data.get("second_look", []) for name in look["tests"]],
        )

    def doubts(self, root: Path, final: bool, run: str, again: str) -> list[str]:
        """Why this run says nothing about the code in `root`. `final` wants it committed too.

        A failed trace is no doubt: whoever asks here checks the same rows again.
        """
        failed = [name for name, state in self.steps.items() if state == "failed"]
        found = [f"step {name} failed in the {run}" for name in failed if name != "trace"]
        if not self.ok and not failed:
            found.append(f"the {run} failed; {again}")
        if self.code_tree != code_tree(root):
            found.append(f"the {run} ran on other code; {again}")
        if final and self.dirty:
            found.append(f"the {run} ran with uncommitted changes; commit and {again}")
        changed = uncommitted_files(root) if final else []
        if changed:
            names = ", ".join(changed[:3])
            found.append(f"there are uncommitted changes now ({names}); commit and {again}")
        if final and not only_records_since(root, self.commit):
            found.append(f"the {run} ran on another commit; {again}")
        return found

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


@dataclass
class Evidence:
    """What a row is compared with: the plan, the last full check, the files and the decisions."""

    root: Path
    plan: Plan
    results: Results | None
    files: set[str]
    decisions: set[str]

    @staticmethod
    def load(root: Path) -> Evidence:
        decisions = root / DECISIONS
        text = decisions.read_text(encoding="utf-8") if decisions.is_file() else ""
        return Evidence(
            root,
            load_plan(root / "docs" / "PLAN.md"),
            Results.load(root),
            set(tracked_and_new_files(root)),
            set(re.findall(r"(?m)^\|\s*(D\d+)\s*\|", text)),
        )

    def problems_with_results(self, final: bool = False) -> list[str]:
        """Why the last full check says nothing about this code. `final` also wants a clean copy."""
        if self.results is None:
            return [f"there is no result of a full check; {RUN_CHECK}"]
        found = self.results.doubts(self.root, final, "last full check", RUN_CHECK)
        if self.results.mode != "full":
            found.append(f"the last report is not a full check; {RUN_CHECK}")
        return found

    def missing_code(self, item: str) -> str | None:
        """Only files of the repository count: spelled exactly, not ignored and not outside."""
        path, _, text = item.partition("#")
        folder = path.rstrip("/") + "/"
        if path not in self.files and not any(name.startswith(folder) for name in self.files):
            return f"{path or item} does not exist"
        if text and (
            path not in self.files or text not in (self.root / path).read_text(encoding="utf-8")
        ):
            return f"{path} does not contain {text!r}"
        return None

    def check_row(self, row: Row) -> list[str]:
        problems = self.check_links(row)
        problems += self.check_live(row) if row.is_live else self.check_proof(row)
        return [f"{row.place}: {text}" for text in problems]

    def check_links(self, row: Row) -> list[str]:
        problems: list[str] = []
        prefix = f"{Path(row.file).stem}-R"
        if not re.fullmatch(re.escape(prefix) + r"\d+", row.values["ID"]):
            problems.append(f"ID must look like {prefix}1")
        if not row.values["Requirement"]:
            problems.append("has no requirement text")
        if not row.sections:
            problems.append("has no plan section (write §7.3, §B:sandbox or H6)")
        known = self.plan.headings | set(self.plan.sections)
        problems += [
            f"plan has no section {name}" for name in sorted(row.sections) if name not in known
        ]
        return problems + [
            f"plan has no anchor {name}" for name in row.covers if name not in self.plan.anchors
        ]

    @staticmethod
    def check_live(row: Row) -> list[str]:
        problems: list[str] = []
        if not re.match(rf"{LIVE}: \S.+", row.values["Result"]):
            problems.append(f"{LIVE} needs a reason: `{LIVE}: needs a phone`")
        built = [name for name in row.covers if not name.startswith("H14:")]
        if built:
            problems.append(f"{', '.join(built)} belongs to a build gate and cannot stay pending")
        if not row.covers:
            problems.append(f"only a further check of Appendix H14 may be {LIVE}")
        return problems

    def check_proof(self, row: Row) -> list[str]:
        problems: list[str] = []
        result = row.values["Result"]
        replaced = re.fullmatch(r"replaced: (D\d+)", result)
        if replaced and replaced.group(1) not in self.decisions:
            problems.append(f"{replaced.group(1)} is not in {DECISIONS}")
        elif not replaced and result != "pass":
            problems.append(f"result is {result or 'missing'!r}, not pass")
        code, tests = row.names("Code"), row.names("Test")
        if not code:
            problems.append("names no code")
        problems += [text for item in code for text in [self.missing_code(item)] if text]
        if not tests:
            problems.append("names no test")
        for reference in tests:
            path = reference.partition("::")[0]
            if "::" in reference and path not in self.files:
                problems.append(f"test file {path} does not exist")
            elif self.results is not None:
                text = self.results.problem_with(reference)
                problems += [text] if text else []
        return problems


def split_row(line: str) -> list[str]:
    cells = re.split(r"(?<!\\)\|", line.strip().strip("|"))
    return [cell.strip().replace("\\|", "|") for cell in cells]


def read_trace(path: Path, root: Path) -> TraceFile:
    trace = TraceFile(path.stem, path)
    relative = path.relative_to(root).as_posix()
    columns: list[str] = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        header = re.match(r"^(Status|Merge|Reviews|Verified): (.+)$", line)
        if header and header.group(1) in trace.header:
            trace.problems.append(f"{relative}:{number}: {header.group(1)} is written twice")
        elif header:
            trace.header[header.group(1)] = header.group(2).strip()
        if not line.strip():
            columns = []
        cells = split_row(line)
        if not line.lstrip().startswith("|"):
            # Markdown shows such a line as a row of the table, so it must not get lost here.
            is_row = columns or len(cells) == len(COLUMNS) or ROW_ID.match(cells[0])
            if "|" in line and is_row:
                trace.problems.append(f"{relative}:{number}: this row does not begin with |")
            continue
        if cells[0] == "ID":
            columns = cells
            if tuple(cells) != COLUMNS:
                trace.problems.append(f"{relative}:{number}: columns must be {', '.join(COLUMNS)}")
        elif set(line) <= set("|-: "):
            continue
        elif len(cells) == len(columns):
            trace.rows.append(Row(relative, number, dict(zip(columns, cells, strict=True))))
        elif columns:
            trace.problems.append(f"{relative}:{number}: {len(cells)} cells, not {len(columns)}")
        elif len(cells) == len(COLUMNS) or ROW_ID.match(cells[0]):
            # A blank line ends a table. Its lost rows must not look like finished work.
            trace.problems.append(f"{relative}:{number}: this row stands outside the table")
    if trace.status not in STATES:
        trace.problems.append(f"{relative}: Status must be one of {', '.join(sorted(STATES))}")
    return trace


def read_traces(root: Path) -> dict[str, TraceFile]:
    return {path.stem: read_trace(path, root) for path in sorted((root / FOLDER).glob("*.md"))}


def is_chunk_done(root: Path, chunk: str) -> bool:
    path = root / FOLDER / f"{chunk}.md"
    return path.is_file() and read_trace(path, root).status == "done"


def check_header(trace: TraceFile, root: Path) -> list[str]:
    problems: list[str] = []
    merge = trace.header.get("Merge", "")
    if not re.fullmatch(r"[0-9a-f]{7,40}", merge):
        problems.append(f"{trace.name}: done without a merge commit")
    else:
        if not is_ancestor(root, merge):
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


def check_trace(trace: TraceFile, evidence: Evidence) -> list[str]:
    """Everything about one chunk that is done or being built."""
    problems = check_header(trace, evidence.root) if trace.status == "done" else []
    if not trace.rows:
        problems.append(f"{trace.name}: has no requirement rows")
    for row in trace.rows:
        problems += evidence.check_row(row)
    ids = [row.values["ID"] for row in trace.rows]
    problems += [f"{trace.name}: {name} appears twice" for name in set(ids) if ids.count(name) > 1]
    if trace.name in evidence.plan.cards:
        wanted = evidence.plan.anchors_of_chunk(trace.name)
        problems += uncovered(wanted, trace.rows, evidence.plan)
    named = {name for row in trace.rows for name in row.sections}
    return problems + [
        f"{trace.name}: no row refers to §{name}, which it builds"
        for name in evidence.plan.built_by.get(trace.name, ())
        if name not in named
    ]


def check_ledger(root: Path, done: set[str]) -> list[str]:
    """The ledger and the traces tell the same story, so that no finished chunk can disappear."""
    path = root / LEDGER
    text = path.read_text(encoding="utf-8") if path.is_file() else ""
    recorded = set(re.findall(r"(?m)^\|\s*(M\d\.\d|gate-M\d)\s*\|", text))
    problems = [
        f"{name}: is in the evidence ledger, but its trace is not done" for name in recorded - done
    ]
    finished = {name for name in done if name != "sections"}
    return problems + [
        f"{name}: is done, but has no row in the evidence ledger" for name in finished - recorded
    ]


def uncovered(anchors: Iterable[str], rows: list[Row], plan: Plan) -> list[str]:
    covered = {name for row in rows for name in row.covers}
    return [
        f"{name}: no row covers: {plan.anchors[name]}" for name in anchors if name not in covered
    ]


def verify(root: Path, everything: bool, only: str | None) -> tuple[list[str], str]:
    evidence = Evidence.load(root)
    plan = evidence.plan
    traces = read_traces(root)
    if only and only not in traces:
        return [f"{only}: has no trace file"], ""
    chosen = [traces[only]] if only else list(traces.values())
    active = [trace for trace in chosen if trace.status == "done" or only]
    problems = [text for trace in chosen for text in trace.problems]
    problems += [
        f"{FOLDER}/{name}.md: the plan has no such chunk or gate"
        for name in traces
        if name not in plan.cards and not re.fullmatch(r"gate-M[0-8]|sections", name)
    ]
    if active or everything:
        problems += evidence.problems_with_results(final=everything)
    for trace in active:
        problems += check_trace(trace, evidence)
    if only:
        return sorted(set(problems)), f"{len(chosen[0].rows)} rows"
    done = {name for name, trace in traces.items() if trace.status == "done"}
    problems += check_ledger(root, done)
    rows = [row for trace in active for row in trace.rows]
    passed = {name.removeprefix("gate-") for name in done if name.startswith("gate-")}
    for milestone in passed:
        problems += uncovered(plan.anchors_of_gate(milestone, passed), rows, plan)
    if everything:
        problems += check_everything(plan, traces, done, rows, passed)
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


def skeleton(plan: Plan, name: str) -> str:
    """A trace file with one open row for each anchor of a chunk or a gate."""
    if name in plan.cards:
        title = plan.titles.get(name, "")
        read = ", ".join([plan.cards[name].read, *plan.built_by.get(name, ())])
        anchors = plan.anchors_of_chunk(name)
    else:
        milestone = name.removeprefix("gate-")
        title, read = f"Build gate {milestone}", "§18, §11.5, H14"
        anchors = plan.anchors_of_gate(milestone, {item[:2] for item in plan.cards})
    lines = [
        f"# {name} · {title}",
        "",
        "Status: planned",
        f"Sections to read: {read}",
        "",
        "| " + " | ".join(COLUMNS) + " |",
        "|" + "---|" * len(COLUMNS),
    ]
    for number, (anchor, text) in enumerate(anchors.items(), start=1):
        safe = text.replace("|", "\\|")
        lines.append(f"| {name}-R{number} | §? | {anchor} | {safe} |  |  | open |")
    return "\n".join(lines) + "\n"


def table(root: Path, plan: Plan) -> str:
    traces = read_traces(root)
    lines = ["| Chunk | Title | Plan | Status | Merge |", "|---|---|---|---|---|"]
    for chunk, card in plan.cards.items():
        trace = traces.get(chunk)
        status = trace.status if trace else "not started"
        merge = trace.header.get("Merge", "-") if trace else "-"
        lines.append(
            f"| {chunk} | {plan.titles.get(chunk, '')} | {card.read} | {status} | {merge} |"
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--all", action="store_true", help="demand the complete plan")
    parser.add_argument("--chunk", help="check one trace file, also while it is being built")
    parser.add_argument(
        "--anchors", metavar="PREFIX", help="list anchors, for example I:M1.4 or G:M1"
    )
    parser.add_argument("--new", metavar="NAME", help="write a trace file for M1.4 or gate-M1")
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
            target = root / FOLDER / f"{options.new}.md"
            known = options.new in plan.cards or re.fullmatch(r"gate-M[0-8]", options.new)
            if not known or target.exists():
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
