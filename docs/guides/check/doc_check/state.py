"""How far the work is, in README.md and README.el.md, out of the evidence ledger.

A landing writes one row into docs/EVIDENCE-LEDGER.md for each finished part, with the tests that
passed and its commit. A README names the commit of one row, and everything that it says about the
state is what the ledger said with that row as its last one. So a later landing makes the page old
and never wrong, and whoever wants to look finds the commit.

Bring both pages to the newest row, from docs/guides/check:
    python -m doc_check.state --write
"""

from __future__ import annotations

import re
import sys
from collections.abc import Callable
from dataclasses import dataclass

from doc_check.brand import REPO

LEDGER = "docs/EVIDENCE-LEDGER.md"
HANDOFF = "docs/HANDOFF.md"
ENGLISH, GREEK = "README.md", "README.el.md"
PAGES = (ENGLISH, GREEK)
PART = re.compile(r"M(\d)\.\d+$")
GATE = re.compile(r"gate-M(\d)$")
ROW = r"(?:gate-)?M\d(?:\.\d+)?"
PASSED = re.compile(r"\b(\d+) tests passed")
COMMIT = re.compile(r"\| `scripts/check\.sh --full` (?:at|στο) `([0-9a-f]{12})`")


@dataclass(frozen=True)
class State:
    """What the ledger says with the row of `commit` as its last one."""

    row: str
    commit: str
    tests: int
    done: dict[int, int]
    parts: dict[int, int]
    gates: frozenset[int]


def rows_of(ledger: str) -> list[list[str]]:
    found = [
        [cell.strip() for cell in line.split(" | ")]
        for line in ledger.splitlines()
        if re.match(r"\| (?:M\d\.\d+|gate-M\d) \|", line)
    ]
    return [[cell.strip("| ") for cell in row] for row in found]


def parts_of(handoff: str) -> dict[int, int]:
    """How many parts each stage has, from the table of all parts."""
    stages = [int(stage) for stage in re.findall(r"^\| M(\d)\.\d+ \|", handoff, re.MULTILINE)]
    return {stage: stages.count(stage) for stage in sorted(set(stages))}


def state_at(ledger: str, handoff: str, commit: str | None = None) -> State:
    """The state with the row of this commit as the last one, or with the newest row."""
    rows = rows_of(ledger)
    last = len(rows) - 1
    if commit is not None:
        at = [index for index, row in enumerate(rows) if row[-1] == commit]
        if not at:
            raise ValueError(f"{LEDGER} has no row with the commit {commit}")
        last = at[-1]
    seen = rows[: last + 1]
    names = {row[0] for row in seen}
    parts = parts_of(handoff)
    stages = [int(found[1]) for name in names if (found := PART.match(name))]
    passed = PASSED.search(seen[-1][4])
    if passed is None:
        raise ValueError(f"the row of {seen[-1][0]} in {LEDGER} names no tests that passed")
    return State(
        row=seen[-1][0],
        commit=seen[-1][-1],
        tests=int(passed[1]),
        done={stage: stages.count(stage) for stage in parts},
        parts=parts,
        gates=frozenset(int(found[1]) for name in names if (found := GATE.match(name))),
    )


def named_commit(text: str) -> str:
    found = COMMIT.search(text)
    if found is None:
        raise ValueError("the page names no commit for its tests")
    return found[1]


def _table(state: State, of: str, words: tuple[str, str]) -> Callable[[re.Match[str]], str]:
    def cells(match: re.Match[str]) -> str:
        stage = int(match[2])
        word = words[0] if stage in state.gates else words[1]
        return f"{match[1]}{state.done[stage]} {of} {state.parts[stage]} | {word} |"

    return cells


def filled(name: str, text: str, state: State) -> str:
    """The page with every number of the state in its place. A place that is gone is an error."""
    done, parts = sum(state.done.values()), sum(state.parts.values())
    is_greek = name == GREEK
    tests = f"{state.tests:,}".replace(",", "." if is_greek else ",")
    of, words = ("από", ("πέρασε", "ανοιχτή")) if is_greek else ("of", ("passed", "open"))
    places: list[tuple[str, str | Callable[[re.Match[str]], str], int]] = [
        (rf"(\| M(\d) · [^|]*\| [^|]*\| )\d+ {of} \d+ \| (?:{'|'.join(words)}) \|", "", 9),
        (r"(`scripts/check\.sh --full` (?:at|στο) `)[0-9a-f]{12}(`)", rf"\g<1>{state.commit}\2", 1),
    ]
    if is_greek:
        places += [
            (r"(Τα )\d+ από τα \d+( μέρη)", rf"\g<1>{done} από τα {parts}\g<2>", 1),
            (r"(\| πέρασαν )[\d.]+( \|)", rf"\g<1>{tests}\g<2>", 1),
            (rf"(, γραμμή ){ROW}( \|)", rf"\g<1>{state.row}\g<2>", 1),
        ]
    else:
        places += [
            (r"(parts-)\d+_of_\d+(-)", rf"\g<1>{done}_of_{parts}\g<2>", 1),
            (r'(alt=")\d+ of \d+( parts)', rf"\g<1>{done} of {parts}\g<2>", 1),
            (r"(\. )\d+ of the \d+( parts)", rf"\g<1>{done} of the {parts}\g<2>", 1),
            (r"(\| )[\d,]+( passed \|)", rf"\g<1>{tests}\g<2>", 1),
            (rf"(, row ){ROW}( \|)", rf"\g<1>{state.row}\g<2>", 1),
        ]
    for pattern, new, expected in places:
        text, count = re.subn(pattern, new or _table(state, of, words), text)
        if count != expected:
            raise ValueError(
                f"{name}: {count} places fit {pattern}, and there should be {expected}"
            )
    return text


def main(argv: list[str]) -> int:
    if argv != ["--write"]:
        print("usage: python -m doc_check.state --write", file=sys.stderr)
        return 2
    ledger, handoff = ((REPO / name).read_text(encoding="utf-8") for name in (LEDGER, HANDOFF))
    state = state_at(ledger, handoff)
    for name in PAGES:
        page = REPO / name
        page.write_text(filled(name, page.read_text(encoding="utf-8"), state), encoding="utf-8")
    done, parts = sum(state.done.values()), sum(state.parts.values())
    print(f"{done} of {parts} parts, {state.tests} tests, at {state.commit}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
