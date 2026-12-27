"""Every number in the READMEs comes out of the file or the program that decides or holds it (R65).

What a landing changes (the parts, the tests, the stages) is in test_state.py. Here is the rest.
A number that no entry of `FROM` gives is an error, so nobody can write one down from memory.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tomllib
from functools import cache
from pathlib import Path

import pytest
from doc_check.state import PAGES, named_commit, state_at
from harness_eval.gate.policy import load
from harness_eval.gate.size import attempts_of
from harness_evolve.suites import protected_in, tasks_in

ROOT = Path(__file__).resolve().parents[4]
ENGLISH, GREEK = PAGES


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def prose(name: str) -> str:
    """The text without code, targets of links and HTML. Greek numbers as English ones."""
    body = re.sub(r"^```.*?^```$|<!--.*?-->|<[^>]+>|`[^`\n]*`", " ", text(name), flags=re.M | re.S)
    body = re.sub(r"\]\([^)]*\)", "]", body)
    if name == GREEK:
        body = re.sub(r"(\d)([.,])(?=\d)", lambda m: m[1] + {".": ",", ",": "."}[m[2]], body)
        # Versions are written with a point in both languages.
        for greek, real in (("1,95", "1.95"), ("3,12", "3.12"), ("1,0", "1.0")):
            body = body.replace(greek, real)
    return re.sub(r"\s+", " ", body)


def speeds(row: str) -> list[str]:
    """The middle and the 95th of a row of docs/SPEED.md."""
    found = re.search(
        rf"^\| {re.escape(row)}[^|]*\|[^|]*\| ([\d.]+), ([\d.]+) ms", text("docs/SPEED.md"), re.M
    )
    assert found is not None, row
    return [found[1], found[2]]


def allowed(row: str) -> str:
    found = re.search(rf"^\| {re.escape(row)}[^|]*\| (\d+) ms", text("docs/SPEED.md"), re.M)
    assert found is not None, row
    return found[1]


def later() -> str:
    """The places without a reason, as the program that looks for them counts them."""
    argv = [sys.executable, str(ROOT / "scripts" / "find_doubles.py")]
    said = subprocess.run(argv, capture_output=True, text=True, check=False, cwd=ROOT)
    found = re.search(r"(\d+) for later", said.stdout + said.stderr)
    assert found is not None, said
    return found[1]


def versions() -> list[str]:
    cargo = tomllib.loads(text("Cargo.toml"))["workspace"]["package"]["rust-version"]
    package = json.loads(text("package.json"))
    python = tomllib.loads(text("pyproject.toml"))["project"]["requires-python"]
    node = re.search(r"\d+", package["engines"]["node"])
    pnpm = re.search(r"pnpm@(\d+)", package["packageManager"])
    three = re.search(r"\d+\.\d+", python)
    assert node and pnpm and three
    return [cargo, node[0], pnpm[1], three[0]]


def pairs() -> list[str]:
    return sorted(set(re.findall(r"^(\d+) pairs of \d+ tasks", text("docs/EXPERIMENTS.md"), re.M)))


@cache
def stored() -> dict[str, list[str]]:
    """Where each number of a README comes from, and what stands there."""
    policy = load()
    promotion = json.loads(text("policy/promotion.json"))
    state = state_at(
        text("docs/EVIDENCE-LEDGER.md"), text("docs/HANDOFF.md"), named_commit(text(ENGLISH))
    )
    exam = re.search(
        r"attempts\)\.toHaveLength\((\d+)\)", text("packages/cli/test/bench-model.test.ts")
    )
    needed = re.search(r"the claim 'promotion' needs (\d+)", text("docs/EXPERIMENTS.md"))
    assert exam and needed
    saving = attempts_of(policy, "tokens", tasks_in(), protected_in())
    ready, first = speeds("Terminal ready for input"), speeds("The first screen")
    return {
        "the ledger and the table of the parts": [
            f"{state.tests:,}",
            *(str(n) for n in (sum(state.done.values()), sum(state.parts.values()))),
            *(str(n) for n in (*state.done.values(), *state.parts.values())),
        ],
        "the pairs that a promotion needs": [needed[1]],
        "a trial with half a minute for each attempt": [f"{saving * 31 / 3600:.0f}"],
        "the exam of a model": [exam[1]],
        "the share of new conversations": ["1", f"{1 / promotion['canary']['share']:.0f}"],
        "docs/SPEED.md": [
            *speeds("Permission check in the kernel"), allowed("Permission check in the kernel"),
            *ready, *first, allowed("Terminal ready for input"),
            *speeds("Overhead of a turn"), allowed("Overhead of a turn"),
        ],
        "docs/EXPERIMENTS.md": pairs(),
        "scripts/find_doubles.py": [later()],
        "what has to be installed": versions(),
        "what the words themselves say": ["95", "100", "0", "1.0", "2A", "2B"],
    }  # fmt: skip


NUMBER = re.compile(r"(?<![\w.,])(?:M\d\b|\d+(?:[.,]\d+)*[AB]?)(?![\w])")


@pytest.mark.parametrize("name", PAGES)
def test_no_number_stands_there_that_nothing_gives(name: str) -> None:
    given = {number for numbers in stored().values() for number in numbers}
    # The names of the stages and of the row in the ledger, the chip and "p95" are no results.
    names = r"\bM\d · |\b(?:row|γραμμή) (?:gate-)?M\d(?:[.,]\d+)?(?= \|)|\bM5 Max\b|\bp95\b"
    body = re.sub(names, " ", prose(name))

    assert sorted(set(NUMBER.findall(body)) - given) == []


@pytest.mark.parametrize("name", PAGES)
def test_every_number_that_is_stored_for_it_stands_there(name: str) -> None:
    body = set(re.findall(r"\d+(?:[.,]\d+)*", prose(name)))
    wanted = {where: [n for n in numbers if n[-1].isdigit()] for where, numbers in stored().items()}

    missing = {where: sorted(set(numbers) - body) for where, numbers in wanted.items()}
    assert {where: numbers for where, numbers in missing.items() if numbers} == {}


SENTENCES = [
    ("{pairs} pairs of runs", "{pairs} συγκρίσεις"),
    ("about {hours} hours", "περίπου {hours} ώρες"),
    ("up to {exam} fresh exercises", "ως και {exam} νέες ασκήσεις"),
    ("{few} or {many} pairs of runs each, and a promotion needs {pairs}",
     "{few} ή {many} ζευγάρια το καθένα, και χρειάζονται {pairs}"),
    ("{open} places still miss theirs", "Σε {open} σημεία λείπει ακόμα"),
    ("Rust {rust} or newer, Node {node}, pnpm {pnpm}, Python {python}",
     "Rust {rust} ή νεότερο, Node {node}, pnpm {pnpm}, Python {python}"),
]  # fmt: skip


@pytest.mark.parametrize(("english", "greek"), SENTENCES)
def test_the_numbers_stand_in_the_sentences_that_they_belong_to(english: str, greek: str) -> None:
    from_ = stored()
    rust, node, pnpm, python = from_["what has to be installed"]
    few, many = from_["docs/EXPERIMENTS.md"]
    words = {
        "pairs": from_["the pairs that a promotion needs"][0],
        "hours": from_["a trial with half a minute for each attempt"][0],
        "exam": from_["the exam of a model"][0],
        "open": from_["scripts/find_doubles.py"][0],
        **{"few": few, "many": many, "rust": rust, "node": node, "pnpm": pnpm, "python": python},
    }
    for name, sentence in ((ENGLISH, english), (GREEK, greek)):
        assert sentence.format(**words) in prose(name), name
