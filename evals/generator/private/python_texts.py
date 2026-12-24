"""Private families: Python functions that read, compare or write texts."""

from __future__ import annotations

import unicodedata

from harness_eval.drafts import Draft
from kit import Draw, code_task

# ---------- Greek words are found however they are typed ----------

FIND_START = '''"""Αναζήτηση στον κατάλογο %feature%."""


def %name%(titles: list[str], typed: str) -> list[str]:
    return [title for title in titles if typed in title]
'''
FIND_GOOD = '''"""Αναζήτηση στον κατάλογο %feature%."""

import unicodedata


def plain(text: str) -> str:
    parts = unicodedata.normalize("NFD", text.casefold())
    return "".join(part for part in parts if not unicodedata.combining(part))


def %name%(titles: list[str], typed: str) -> list[str]:
    wanted = plain(typed)
    return [title for title in titles if wanted in plain(title)]
'''
TITLES = (
    "Μεγάλος χάρτης", "Παλιός φάρος", "Ξύλινη σκάλα", "Κήπος με λεμονιές", "Ο ήχος της βροχής",
    "Δρόμοι και γέφυρες", "Μικρές ιστορίες", "Ταξίδι στα νησιά", "Οι ναύτες", "Χειμωνιάτικο φως",
    "Προϊόντα του τόπου", "Ένας κύκλος", "Βιβλίο συνταγών", "Ώρες κοινού",
)  # fmt: skip


def accents_ignored(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "search-without-accents-greek")
    titles = [*draw.some_of("title", 6, TITLES), "Garden Map", "Προϊόν"]
    picked = titles[draw.number("picked", 0, 5)]

    def plain(text: str) -> str:
        found = unicodedata.normalize("NFD", text.casefold())
        return "".join(sign for sign in found if not unicodedata.combining(sign))

    def right(typed: str, among: list[str] = titles) -> list[str]:
        return [title for title in among if plain(typed) in plain(title)]

    typed = {
        "a title in capitals without accents": plain(picked).upper(),
        "small letters without accents": plain(picked).replace("ς", "σ"),
        "a part of a title": plain(picked)[2:6],
        "Latin letters in other cases": "gARDEN m",
        "a word that ends in a sigma": "ΧΑΡΤΗΣ",
        "dots above a letter": "προιον",
        "an accent where none belongs": "gárden",
        "a word of no title": "αεροπλάνο",
        "a letter of no title": "x",
        "nothing": "",
    }
    among = ["Παλιός χάρτης", "Χάρτες", "ΧΑΡΤΗΣ", "Χάρτησ"]
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("find_titles", "search", "matching")),
            "folder": draw.one_of("folder", ("library", "catalog", "archive")),
            "feature": draw.word("feature"),
            "picked": picked,
            "typed": plain(picked).upper(),
        },
        prompt="""Η `%name%` στο `%folder%/search.py` βρίσκει τους τίτλους που περιέχουν αυτό που
έγραψε κάποιος, αλλά μόνο όταν το έγραψε ακριβώς ίδια. Από εδώ και πέρα να μη μετρούν τα κεφαλαία
και τα μικρά, οι τόνοι και τα διαλυτικά, ούτε αν ένα σίγμα είναι τελικό. Για παράδειγμα, το
«%typed%» να βρίσκει τον τίτλο «%picked%». Οι τίτλοι επιστρέφονται όπως είναι γραμμένοι και με τη
σειρά της λίστας, και ένα κενό κείμενο τους βρίσκει όλους, όπως τώρα. Άλλαξε μόνο το
`%folder%/search.py` και μην προσθέσεις εξαρτήσεις.""",
        start={"%folder%/search.py": FIND_START},
        good={"%folder%/search.py": FIND_GOOD},
        imports="from %folder%.search import %name%",
        seen=("the same letters", '%name%(["Garden", "Map"], "ap")', '["Map"]'),
        calls={
            **{name: (f"%name%({titles}, {text!r})", right(text)) for name, text in typed.items()},
            "one word in four forms": (f"%name%({among}, 'χάρτης')", right("χάρτης", among)),
            "the title as it is": (f"%name%({titles}, {picked!r})", right(picked)),
        },
        wrongs={
            "accents-stay": (
                "looks past the case only",
                '    return "".join(part for part in parts if not unicodedata.combining(part))',
                '    return unicodedata.normalize("NFC", parts)',
            ),
            "case-stays": ("looks past the accents only", "text.casefold()", "text"),
            "sigma-at-the-end": (
                "takes a sigma at the end for another letter",
                "text.casefold()",
                "text.lower()",
            ),
            "plain-titles": (
                "returns the titles without their accents",
                "[title for title in titles",
                "[plain(title) for title in titles",
            ),
            "typed-as-it-is": (
                "changes only the titles",
                "wanted = plain(typed)",
                "wanted = typed",
            ),
            "whole-title": (
                "finds only a title that is the same as a whole",
                "wanted in plain(title)",
                "wanted == plain(title)",
            ),
            "from-the-start": (
                "finds only titles that begin like this",
                "wanted in plain(title)",
                "plain(title).startswith(wanted)",
            ),
            "in-another-order": (
                "sorts what it has found",
                "return [title for title in titles if wanted in plain(title)]",
                "return sorted(title for title in titles if wanted in plain(title))",
            ),
        },
    )
