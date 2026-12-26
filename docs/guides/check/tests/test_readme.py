"""README.md and README.el.md: the same facts in two languages, and what they may not promise.

R14 to R25, R34, R47, R69, R73, R75, R79 and R83 of docs/trace/M8.3.md. A sentence is looked for in
both languages, so that none of them says less than the other.
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

import pytest
from doc_check.blocks import find_blocks
from doc_check.brand import BRAND
from doc_check.links import links_in

ROOT = Path(__file__).resolve().parents[4]
ENGLISH, GREEK = "README.md", "README.el.md"
SECTIONS = [
    ("What makes it different", "Τι το κάνει διαφορετικό"),
    ("See it work", "Δες το να δουλεύει"),
    ("Start from a clone", "Ξεκίνα από ένα αντίγραφο"),
    ("What leaves your computer", "Τι φεύγει από τον υπολογιστή σου"),
    ("How it improves itself", "Πώς βελτιώνει τον εαυτό του"),
    ("What works today", "Τι δουλεύει σήμερα"),
    ("Numbers, and where they come from", "Αριθμοί, και από πού βγαίνουν"),
    ("How it is built", "Πώς είναι φτιαγμένο"),
    ("The road to 1.0", "Ο δρόμος ως το 1.0"),
    ("Documentation", "Τεκμηρίωση"),
    ("License, and closed for now", "Άδεια, και κλειστό προς το παρόν"),
]
FENCED = re.compile(r"^```.*?^```$", re.MULTILINE | re.DOTALL)
HTML = re.compile(r"<!--.*?-->|<[^>]+>", re.DOTALL)
LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")


def text(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8")


def words(name: str) -> str:
    """The text for people alone: no code block, no comment, and each link as its words."""
    body = LINK.sub(r"\1", HTML.sub("", FENCED.sub("", text(name))))
    return re.sub(r"\s+", " ", body.replace("> ", " ").replace("**", ""))


def numbers(name: str) -> list[str]:
    """The numbers for people in their order, each as English writes it."""
    body = re.sub(r"\bM\d\.\d", "", words(name))
    if name == GREEK:
        body = re.sub(r"(\d)([.,])(?=\d)", lambda m: m[1] + {".": ",", ",": "."}[m[2]], body)
        body = body.replace("3,12", "3.12").replace("1,95", "1.95").replace("1,0", "1.0")
    return sorted(set(re.findall(r"\d+(?:[.,]\d+)*", body)))


def test_both_have_the_same_sections_in_the_same_order() -> None:
    found = [re.findall(r"^## (.+)$", text(name), re.MULTILINE) for name in (ENGLISH, GREEK)]

    assert found[0] == [english for english, _ in SECTIONS]
    assert found[1] == [greek for _, greek in SECTIONS]


def test_both_show_the_same_commands_and_the_same_output() -> None:
    shown = [
        [(b.language, b.kind, b.arg, b.body, b.shows) for b in find_blocks(name, text(name))[0]]
        for name in (ENGLISH, GREEK)
    ]

    assert len(shown[0]) == 4
    assert shown[0] == shown[1]


def test_both_lead_to_the_same_pages() -> None:
    pages = [
        {
            target.replace(".el.md", ".md").split("#")[0]
            for _, target in links_in(text(name))
            if not target.startswith(("#", "http")) and not target.startswith("README")
        }
        for name in (ENGLISH, GREEK)
    ]

    assert len(pages[0]) > 40
    assert pages[0] == pages[1]


def test_both_have_the_same_numbers() -> None:
    assert numbers(ENGLISH) == numbers(GREEK)


@pytest.mark.parametrize("name", [ENGLISH, GREEK])
def test_the_first_words_say_in_five_sentences_what_it_is_and_for_whom(name: str) -> None:
    first = text(name).split("\n# ", 1)[1].split("\n\n", 2)[1]
    sentences = re.findall(r"[^.]+\.(?=\s|\*|$)", first)

    assert len(sentences) == 5
    assert {"README.md": "one person", "README.el.md": "έναν άνθρωπο"}[name] in sentences[-1]


# What a reader has to find: the row, where it stands, and the words in both languages.
SAID = [
    ("R14", "Proven with tests:", "Έχει αποδειχθεί με ελέγχους:"),
    ("R14", "Not proven yet:", "Δεν έχει αποδειχθεί ακόμα:"),
    ("R14", "Try it in one command", "Δοκίμασέ το με μία εντολή"),
    ("R15", "independent personal project", "ανεξάρτητο προσωπικό έργο"),
    ("R15", "not a competing product", "Δεν ανταγωνίζεται κανένα προϊόν"),
    ("R15", "not affiliated with any provider", "δεν έχει σχέση με καμία εταιρεία"),
    ("R16", "It is a recording:", "Είναι μια εγγραφή:"),
    ("R17", "Tested on macOS with Apple silicon only", "μόνο σε Mac με επεξεργαστή της Apple"),
    ("R18", "Nobody has tried it on Linux", "Σε Linux δεν το έχει δοκιμάσει κανείς"),
    ("R18", "does not work on Windows yet", "σε Windows δεν δουλεύει ακόμα"),
    ("R18", "no provider on the internet was ever asked", "δεν ρωτήθηκε ποτέ"),
    ("R18", "more correct work for each hour and each euro", "για κάθε ώρα και κάθε ευρώ"),
    ("R20", "Nothing of it starts by itself", "Τίποτα από αυτά δεν αρχίζει μόνο του"),
    ("R20", "is never changed this way", "δεν αλλάζει ποτέ έτσι"),
    ("R21", "There is no telemetry", "Δεν σε παρακολουθεί"),
    ("R21", "It shows first what is in it", "δείχνει πρώτα τι έχει μέσα"),
    ("R73", "needs no model, no account and no network", "δεν χρειάζεται μοντέλο, λογαριασμό"),
    ("R79", "The project contributors", "The project contributors"),
    ("R83", "Nothing, until you allow it", "Τίποτα, μέχρι να το επιτρέψεις"),
    ("R83", "only through the program of its own provider", "της ίδιας της εταιρείας"),
]


@pytest.mark.parametrize(("row", "english", "greek"), SAID)
def test_both_say_what_the_plan_asks(row: str, english: str, greek: str) -> None:
    assert english in words(ENGLISH), row
    assert greek in words(GREEK), row


# §16.3 of the plan, and the words of the two texts. The switches themselves are read from the
# program: the block with the command `flags` in docs/guides/CLI.md runs in a new home.
OFF = {
    "analytics": ("sends no numbers about its use", "Δεν στέλνει αριθμούς για τη χρήση"),
    "external diagnostics": ("it sends the file nowhere", "δεν το στέλνει πουθενά"),
    "cloud fallback": ("a model on the internet in place of", "ένα μοντέλο στο ίντερνετ στη θέση"),
    "messaging": ("messages from outside", "μηνύματα από έξω"),
    "background generation": ("work while you are away", "δουλειά όσο λείπεις"),
    "automatic promotion": ("into use without your yes", "αλλαγές χωρίς το ναι σου"),
    "uploads to a registry": ("list of plugins does not exist", "πρόσθετων δεν υπάρχει"),
    "remote control": ("the local door for other programs", "η πόρτα για άλλα προγράμματα"),
}


@pytest.mark.parametrize("thing", OFF)
def test_both_name_what_is_off_in_a_new_home(thing: str) -> None:
    english, greek = OFF[thing]
    assert english in words(ENGLISH)
    assert greek in words(GREEK)


def test_the_program_itself_shows_the_switches_of_these_things_as_off() -> None:
    guide = "docs/guides/CLI.md"
    shown = [
        block.shows
        for block in find_blocks(guide, text(guide))[0]
        if block.kind == "run" and block.body.strip() == f"{BRAND['command']} flags"
    ]

    assert len(shown) == 1
    for flag in ("evolve.propose", "evolve.radar", "gateway.api", "gateway.webhooks"):
        assert f"off  {flag} " in (shown[0] or ""), flag


@pytest.mark.parametrize("name", [ENGLISH, GREEK])
def test_no_text_promises_a_gain_or_compares_with_another_product(name: str) -> None:
    body = words(name)

    assert "%" not in body, "the percentages of the plan are wishes, and no result"
    better = r"\b(?:better|faster|cheaper|smarter) than\b|\bunlike\b|καλύτερο από|φτηνότερο από"
    assert re.findall(better, body) == []


def test_other_products_are_only_references_and_never_a_part_of_our_name() -> None:
    others = ("claude", "anthropic", "openai", "codex", "gemini", "ollama", "cursor")
    brand = tomllib.loads(text("brand.toml"))

    ours = " ".join(str(value) for value in brand.values()).lower() + text("docs/assets/banner.svg")
    assert [name for name in others if name in ours.lower()] == []


@pytest.mark.parametrize("name", [ENGLISH, GREEK])
def test_each_result_leads_to_the_file_that_holds_it(name: str) -> None:
    heading = SECTIONS[6][name == GREEK]
    table = text(name).split(f"\n## {heading}\n", 1)[1].strip().split("\n\n")[0]
    rows = table.splitlines()[2:]

    assert len(rows) == 5
    for row in rows:
        files = re.findall(r"\]\((docs/[\w./-]+\.md)\)", row)
        assert files and all((ROOT / file).is_file() for file in files), row
    status = text(name).split("\n> - **", 2)[1]
    assert "](docs/trace)" in status


@pytest.mark.parametrize("name", [ENGLISH, GREEK])
def test_the_licence_is_named_with_its_file(name: str) -> None:
    assert "[MIT license](LICENSE)" in text(name) or "[άδεια MIT](LICENSE)" in text(name)
    licence = text("LICENSE")
    assert "MIT License" in licence and "The project contributors" in licence


@pytest.mark.parametrize("name", [ENGLISH, GREEK])
def test_the_only_picture_is_our_banner_and_the_diagrams_are_text(name: str) -> None:
    pictures = re.findall(r'src="([^"]+)"|!\[[^\]]*\]\(([^)]+)\)', text(name))
    ours = [one or two for one, two in pictures if "img.shields.io" not in (one or two)]

    assert ours == ["docs/assets/banner.svg"]
    assert "```mermaid" in text(name)
