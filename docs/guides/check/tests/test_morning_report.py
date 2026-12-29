"""The report for the owner has every part that plan section 19.7 asks for, and claims no more than
the papers that it is made from: `docs/HANDOFF.md` for the chunks and the gates, and
`docs/IMPROVEMENTS.md` for the numbers of the rounds.

What only the end of the build knows stands there as `{{a word for it}}`, until somebody writes it.
The page is published with the code. What concerns only the owner stands in a page of its own that
is not.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
PARTS = {
    "how to try it": "Δοκίμασέ το",
    "what works": "Τι δουλεύει",
    "the table of the chunks": "Τα 61 κομμάτια",
    "build gates and live gates": "Οι πύλες",
    "the rounds of improvement": "Οι γύροι βελτίωσης",
    "decisions taken by default": "Αποφάσεις που πάρθηκαν χωρίς εσένα",
    "the problems": "Τι πήγε στραβά",
    "what the owner must do": "Τι πρέπει να κάνεις εσύ",
}
LONGEST, MOST_OPEN, FIRST_LINES = 250, 8, 10
READY, PASSED, LANDING = "έτοιμο", "πέρασε", "✱"
EXPLAINED = ("commit", "branch", "πύλ", "πυρήν")
# What only the owner should read: their keys, mail, account, other work and folders.
PRIVATE = {
    "a key of an account": r"token|\bpassword|συνθηματικ|gh[a-z]_\w|github_pat|\bsk-\w",
    "the store of keys": r"key ?chain|κλειδοθήκη|«Κλειδιά",
    "an address of mail": r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\be-?mail|\bgmail",
    "a folder of the home": r"~/|/Users/|/home/|\$\{?HOME\b|C:\\Users|\bLibrary\b|Βιβλιοθήκη",
    "an account or its settings": (
        r"Settings → |συνδρομής? σου|λογαριασμ(?:ό|ού) σου"
        r"|pull requests? (?:\{\{|#?\d)|\bPR #?\d"
    ),
    "a talk with an assistant": r"claude\.ai/|chatgpt\.com/|gemini\.google\.com/",
    "other work of the owner": r"άλλ(?:ο|α|ου|ων) έργ(?:ο|α|ου|ων) σου|GB\b",
}
OPEN = re.compile(r"\{\{(.*?)\}\}", re.DOTALL)
CHUNK = re.compile(r"(?m)^\| (M\d\.\d) \|(.*)\|$")
GATE = re.compile(r"(?m)^\| (M\d) \|(.*)\|$")


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def report() -> str:
    return text("docs/MORNING-REPORT.md")


def part(heading: str) -> str:
    _before, found, rest = report().partition(f"\n## {heading}\n")
    assert found, f"the report has no part '{heading}'"
    return rest.partition("\n## ")[0]


def rows(pattern: re.Pattern[str], body: str) -> list[tuple[str, str]]:
    """Each row by its name, with its last cell."""
    return [(name, rest.split("|")[-1].strip()) for name, rest in pattern.findall(body)]


def chunks_of_the_handoff() -> dict[str, str]:
    table = text("docs/HANDOFF.md").partition("<!-- table:start -->")[2]
    found = re.findall(r"(?m)^\| (M\d\.\d) \|(?:[^|]*\|){2} ([^|]*?) \|", table)
    assert len(found) == 61
    return dict(found)


def last_gate_that_passed() -> int:
    [(first, last)] = re.findall(r"tags `m(\d)-build` to `m(\d)-build`", text("docs/HANDOFF.md"))
    assert first == "0"
    return int(last)


@pytest.mark.parametrize("kind", PRIVATE)
def test_the_page_that_is_published_holds_nothing_that_is_only_for_the_owner(kind: str) -> None:
    found = re.findall(rf"(?i).{{0,30}}(?:{PRIVATE[kind]})", report())
    assert found == []
    # Whoever misses something here learns where it is.
    assert "σελίδα που δεν δημοσιεύεται" in report()


@pytest.mark.parametrize("asked", PARTS)
def test_the_report_has_the_part_and_something_in_it(asked: str) -> None:
    assert len(part(PARTS[asked]).split()) >= 20


def test_the_report_is_short_and_begins_with_what_matters() -> None:
    lines = report().splitlines()
    assert len(lines) <= LONGEST
    top = report().partition("\n## ")[0].splitlines()[1:]
    assert 0 < len([line for line in top if line.strip()]) <= FIRST_LINES


def test_each_chunk_stands_there_once_in_the_order_of_the_plan() -> None:
    told = [name for name, _state in rows(CHUNK, part(PARTS["the table of the chunks"]))]
    assert told == list(chunks_of_the_handoff())


def test_no_chunk_is_called_ready_before_the_handoff_calls_it_done() -> None:
    body = part(PARTS["the table of the chunks"])
    known = chunks_of_the_handoff()
    for name, state in rows(CHUNK, body):
        assert state.startswith((READY, LANDING)), (name, state)
        assert not state.startswith(READY) or known[name] == "done", (name, state)
    # A row with the mark says nothing by itself: one sentence above the table does.
    assert re.search(rf"(?m)^{re.escape(LANDING)} \S", body)


def test_no_gate_is_called_passed_before_the_handoff_has_its_tag() -> None:
    told = rows(GATE, part(PARTS["build gates and live gates"]))
    assert [name for name, _state in told] == [f"M{number}" for number in range(9)]
    for name, state in told:
        assert state.startswith((PASSED, LANDING)), (name, state)
        assert not state.startswith(PASSED) or int(name[1]) <= last_gate_that_passed(), name


def test_each_number_of_a_round_stands_on_the_page_of_the_rounds() -> None:
    page = text("docs/IMPROVEMENTS.md")
    greek_to_english = str.maketrans(".,", ",.")
    table = [line for line in part(PARTS["the rounds of improvement"]).splitlines() if "|" in line]
    # The table has a line of names, a line of dashes, and one line for each round.
    assert [line.split("|")[1].strip() for line in table[2:]] == ["1", "2", "3", "4", "5"]
    numbers = [
        number.translate(greek_to_english)
        for line in table[2:]
        for number in re.findall(r"\d[\d.,]*\d|\d", line.split("|", 3)[3])
    ]
    assert len(numbers) >= 10
    unknown = [one for one in numbers if not re.search(rf"(?<![\d.,]){one}(?!\d)", page)]
    assert unknown == []


def test_a_word_of_the_trade_is_explained_where_it_comes_first() -> None:
    # A heading has no room for it, and what stands in code is a name.
    shown = re.sub(r"`[^`\n]*`|(?m:^#.*$)", "", report())
    for word in EXPLAINED:
        first = next(line for line in shown.splitlines() if word in line.lower())
        after = first[first.lower().index(word) :]
        assert re.match(r"[\w*«»]*(?: M\d)? \([^)]{8,}\)", after), first


def test_what_is_not_known_yet_has_a_name_and_is_gone_when_the_build_is_over() -> None:
    names = [name.strip() for name in OPEN.findall(report())]
    assert all(len(name) >= 4 for name in names)
    assert len(names) <= MOST_OPEN
    if last_gate_that_passed() == 8:
        assert names == [], "the build is over, so somebody has to fill these in"
