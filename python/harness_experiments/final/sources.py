"""Where each number of the README comes from (plan §0.2, §0.3, M8 build gate).

The other pages are made from the stored files, and `check` compares each with its data, so a wrong
number there is always seen. The README is written by hand. Each of its numbers has to stand in one
of the claims below: a claim says in which words the number stands, and in which place of which file
the same number has to be found. It is not enough that a number is somewhere in the data: nearly
every small number is.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from harness_eval.stats import Claim as Trial

README = "README.md"
PLAN = "docs/PLAN.md"
TRACES = "docs/trace"
SPEED = "docs/SPEED.md"
# What is no text of the page: code, comments, tags and the targets of links.
HIDDEN = re.compile(r"```.*?```|<!--.*?-->|<[^>\n]+>|`[^`\n]*`|(?<=\])\([^)\n]*\)", re.DOTALL)
# A date, or a name such as M8.4, E1, §1.2 and Ring 2A, is no number.
NAME = re.compile(r"\d{4}-\d{2}-\d{2}|\bRings? \d\w?(?: and \d)?|\b(?:level|version) \d\b")
NUMBER = re.compile(r"(?<![\w.§#/-])\d+(?:[.,]\d+)*(?![\w/])")


@dataclass(frozen=True)
class Claim:
    """Words of the README with their numbers in named groups. `find` holds the same groups in the
    words of `file`, and may use a group of the README, for example the row that it names."""

    words: str
    file: str = ""
    find: str = ""
    reason: str = ""


CLAIMS = (
    Claim(
        r"(?P<n>[\d,]+) passed \| .*row (?P<row>(?:gate-)?M[\d.]+)",
        "docs/EVIDENCE-LEDGER.md",
        r"\| {row} \|.*?(?P<n>\d+) tests passed",
    ),
    Claim(
        r"at half a minute .*\n?.*about (?P<h>\d+) hours",
        "docs/guides/PROMOTION.md",
        r"\| 30 seconds \| (?P<h>\d+) hours",
    ),
    Claim(
        r"up to (?P<n>\d+) fresh exercises", "docs/guides/CLI.md", r"up to (?P<n>\d+) new exercises"
    ),
    Claim(r"Rust (?P<v>[\d.]+) or newer", "Cargo.toml", r'rust-version = "(?P<v>[\d.]+)"'),
    Claim(r"Node (?P<v>\d+),", "package.json", r'"node": ">=(?P<v>\d+)\.'),
    Claim(r"pnpm (?P<v>\d+),", "package.json", r'"pnpm@(?P<v>\d+)\.'),
    Claim(r"Python (?P<v>[\d.]+),", "pyproject.toml", r'requires-python = ">=(?P<v>[\d.]+),'),
    Claim(
        r"permission check in the kernel \| (?P<m>[\d.]+) ms.*?, (?P<s>[\d.]+) ms at p95; "
        r"(?P<b>\d+) allowed",
        SPEED,
        r"\| Permission check in the kernel \| (?P<b>\d+) ms \| (?P<m>[\d.]+), (?P<s>[\d.]+) ms",
    ),
    Claim(
        r"Terminal ready for input \| (?P<m>\d+) ms.*?, (?P<s>\d+) ms at p95; (?P<b>\d+) allowed",
        SPEED,
        r"\| Terminal ready for input, a new program \| (?P<b>\d+) ms \| (?P<m>\d+), (?P<s>\d+) ms",
    ),
    Claim(
        r"Its first screen with all answers: (?P<m>\d+) and (?P<s>\d+) ms",
        SPEED,
        r"\| The first screen with what the kernel says \| \d+ ms \| (?P<m>\d+), (?P<s>\d+) ms",
    ),
    Claim(
        r"adds to a turn \| (?P<m>\d+) ms.*?, (?P<s>\d+) ms at p95; \*\*(?P<b>\d+) allowed",
        SPEED,
        r"\| Overhead of a turn \| (?P<b>\d+) ms \| (?P<m>\d+), (?P<s>\d+) ms",
    ),
    Claim(
        r"(?P<a>\d+) or (?P<b>\d+) pairs of runs each",
        "docs/EXPERIMENTS.md",
        r"(?s)\n- (?P<a>15) pairs .*\n- (?P<b>21) pairs ",
    ),
    Claim(
        r"beside it; (?P<n>\d+)\s+places still miss",
        "docs/guides/REAL-TESTS.md",
        r"\| all \|.*\| (?P<n>\d+) \|\n",
    ),
    Claim(r"means that 95 of 100 are", reason="what the word p95 means"),
    Claim(r"The road to 1\.0|Release 1\.0", reason="the name of the release"),
)
# Places that say how many parts of the plan are finished, of one milestone or of all.
PARTS = re.compile(
    r"^\| (?P<one>M\d) · .*\| (?P<done>\d+) of (?P<all>\d+) \|"
    r"|(?P<d>\d+)(?: of the | of |_of_)(?P<a>\d+)(?: parts|-\w+\?style)",
    re.MULTILINE,
)
PAIRS = re.compile(r"fewer than (?P<n>\d+) pairs|a promotion needs (?P<m>\d+)")


def wrong_numbers(root: Path) -> list[str]:
    """Each number of the README that has no place it comes from, or that says something else."""
    text = (root / README).read_text(encoding="utf-8")
    known: set[int] = set()
    found: list[str] = []
    for start, end, error in (*_claims(root, text), *_parts(root, text), *_pairs(text)):
        known.update(range(start, end))
        if error:
            found.append(f"{_line(text, start)}: {error}")
    for match in NUMBER.finditer(_visible(text)):
        if match.start() not in known:
            found.append(f"{_line(text, match.start())}: {match.group()} has no source")
    return found


def _visible(text: str) -> str:
    """The text with everything else blanked out, each character where it was."""
    for pattern in (HIDDEN, NAME):
        text = pattern.sub(lambda match: re.sub(r"[^\n]", " ", match.group()), text)
    return text


def _line(text: str, place: int) -> str:
    return f"{README}:{text.count(chr(10), 0, place) + 1}"


Found = Iterator[tuple[int, int, str]]


def _claims(root: Path, text: str) -> Found:
    """The places that a claim covers, with what is wrong there."""
    for claim in CLAIMS:
        for match in re.finditer(claim.words, text):
            if claim.reason:
                yield match.start(), match.end(), ""
                continue
            groups = {name: value.replace(",", "") for name, value in match.groupdict().items()}
            pattern = claim.find
            for name, value in groups.items():
                pattern = pattern.replace("{" + name + "}", re.escape(value))
            path = root / claim.file
            source = re.search(pattern, path.read_text("utf-8")) if path.is_file() else None
            for name, value in groups.items():
                if name not in re.compile(pattern).groupindex:
                    continue
                there = "nothing" if source is None else source[name]
                error = "" if there == value else f"{value}, and {claim.file} says {there}"
                yield *match.span(name), error


def _parts(root: Path, text: str) -> Found:
    """The README may know less than the traces, because it is written after a landing. It may not
    say more, and its places have to agree with each other."""
    planned = Counter(
        re.findall(r"^\| \*\*(M\d)\.\d+", (root / PLAN).read_text("utf-8"), re.MULTILINE)
    )
    done = Counter(
        path.name[:2]
        for path in (root / TRACES).glob("M*.md")
        if re.search(r"^Status: done$", path.read_text("utf-8"), re.MULTILINE)
    )
    places = list(PARTS.finditer(text))
    together = sum(int(match["done"]) for match in places if match["one"])
    for match in places:
        names = ("done", "all") if match["one"] else ("d", "a")
        said, of = (int(match[name]) for name in names)
        most = done[match["one"]] if match["one"] else min(together, done.total())
        want = planned[match["one"]] if match["one"] else planned.total()
        wrong = said > most or (not match["one"] and said != together)
        yield *match.span(names[0]), f"{said} finished, and {most} are" if wrong else ""
        yield *match.span(names[1]), f"{of} parts, and the plan has {want}" if of != want else ""


def _pairs(text: str) -> Found:
    """How many pairs a promotion needs stands in the code of the judge."""
    needed = Trial.PROMOTION.pairs
    for match in PAIRS.finditer(text):
        name = "n" if match["n"] else "m"
        said = int(match[name])
        yield (
            *match.span(name),
            "" if said == needed else f"{said}, and the judge asks for {needed}",
        )
