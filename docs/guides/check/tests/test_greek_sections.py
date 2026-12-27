"""The Greek guide has the sections of USE.md in their order, and those it must add (R47, R52, R53).

The table below is the section list: the English heading of USE.md on the left, its Greek heading on
the right. A Greek text for people names no chunk of the plan, and has no word that people do not
understand.
"""

from __future__ import annotations

import re
from pathlib import Path

from doc_check.brand import BRAND

GUIDES = Path(__file__).resolve().parents[2].parent / "guides"
ENGLISH = GUIDES / "USE.md"
GREEK = GUIDES / "GREEK.md"

SECTIONS = [
    ("1. Install the base", "1. Εγκατάσταση της βάσης"),
    ("2. Extras", "2. Πρόσθετα"),
    ("3. Check the computer", "3. Έλεγξε τον υπολογιστή σου"),
    ("4. A first task without risk", "4. Δοκιμαστικό: ένα πλήρες παράδειγμα χωρίς κίνδυνο"),
    ("5. Your first task", "5. Η πρώτη σου εργασία"),
    ("6. Read the first screen", "6. Τι βλέπεις στην οθόνη"),
    ("7. Undo", "7. Αναίρεση"),
    ("8. Where things are", "8. Πού μένουν τα δεδομένα σου"),
    ("What does not exist yet", "Τι δεν υπάρχει ακόμα"),
]
ADDED = [
    "Τι χρειάζεσαι",
    f"Τι ζητά το {BRAND['name']}, και γιατί",
    "Πώς βελτιώνει τον εαυτό του",
    "Σημειώσεις",
    "Μάθηση",
    "Η σελίδα",
    "Φωνή",
    "Όσο λείπεις",
    "WhatsApp",
    "Αντίγραφα",
    "Συχνά προβλήματα",
    "Πώς σβήνεις τα πάντα",
]
FORBIDDEN = ["Τα εγκαταστάτες", "περιηγητής και ο επεξεργαστής", "M8.", "M7.", "M9."]
HEADING = re.compile(r"^## (.+)$", re.MULTILINE)


def headings(path: Path) -> list[str]:
    return [h.strip() for h in HEADING.findall(path.read_text(encoding="utf-8"))]


def test_the_greek_guide_has_the_sections_of_use_in_the_same_order() -> None:
    english = [h for h in headings(ENGLISH)]
    assert [h for h, _ in SECTIONS] == [h for h in english if h in dict(SECTIONS)]
    greek = headings(GREEK)
    positions = [greek.index(g) for _, g in SECTIONS]
    assert positions == sorted(positions), "the Greek sections are not in the order of USE.md"


def test_each_english_section_of_use_has_its_greek_section() -> None:
    greek = headings(GREEK)
    missing = [g for _, g in SECTIONS if g not in greek]
    assert missing == []


def test_the_added_sections_are_in_the_greek_guide() -> None:
    greek = headings(GREEK)
    missing = [h for h in ADDED if h not in greek]
    assert missing == []


def test_the_greek_guide_has_no_word_people_do_not_understand() -> None:
    text = GREEK.read_text(encoding="utf-8")
    found = [word for word in FORBIDDEN if word in text]
    assert found == [], f"the Greek guide still has: {found}"
