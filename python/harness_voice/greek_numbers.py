"""Numbers, dates, times, units and short forms of a Greek text as words. A voice reads "1.234,56 €"
or "21 μέρες" wrong or in another way each time: in Greek a point stands between thousands and a
comma before the rest, and one, three, four and the hundreds have the gender of what is counted."""

from __future__ import annotations

import calendar
import re
from typing import Final, Literal

from harness_voice.language import same_letters

type Gender = Literal["n", "f", "m"]

_SMALL: Final = (
    "μηδέν", "ένα", "δύο", "τρία", "τέσσερα", "πέντε", "έξι", "επτά", "οκτώ", "εννέα", "δέκα",
    "έντεκα", "δώδεκα", "δεκατρία", "δεκατέσσερα", "δεκαπέντε", "δεκαέξι", "δεκαεπτά", "δεκαοκτώ",
    "δεκαεννέα",
)  # fmt: skip
_FEMALE: Final = {1: "μία", 3: "τρεις", 4: "τέσσερις", 13: "δεκατρείς", 14: "δεκατέσσερις"}
_FORMS: Final[dict[Gender, dict[int, str]]] = {
    "n": {}, "f": _FEMALE, "m": {**_FEMALE, 1: "ένας"},
}  # fmt: skip
_TENS: Final = (
    "είκοσι", "τριάντα", "σαράντα", "πενήντα", "εξήντα", "εβδομήντα", "ογδόντα", "ενενήντα",
)  # fmt: skip
_HUNDREDS: Final = (
    "διακόσι", "τριακόσι", "τετρακόσι", "πεντακόσι", "εξακόσι", "επτακόσι", "οκτακόσι",
    "εννιακόσι",
)  # fmt: skip
_THOUSAND: Final[dict[Gender, str]] = {"n": "χίλια", "f": "χίλιες", "m": "χίλιοι"}
_HUNDRED_END: Final[dict[Gender, str]] = {"n": "α", "f": "ες", "m": "οι"}
_LARGE: Final = ((10**9, "δισεκατομμύρι"), (10**6, "εκατομμύρι"))
MOST: Final = 10**12


def cardinal(number: int, gender: Gender = "n") -> str:
    """0 to 999,999,999,999."""
    said: list[str] = []
    for size, name in _LARGE:
        count, number = divmod(number, size)
        if count:
            said += [_hundreds(count, "n"), f"{name}{'ο' if count == 1 else 'α'}"]
    count, number = divmod(number, 1000)
    if count == 1:
        said.append(_THOUSAND[gender])
    elif count:
        said += [_hundreds(count, "f"), "χιλιάδες"]
    if number or not said:
        said.append(_hundreds(number, gender))
    return " ".join(said)


def _hundreds(number: int, gender: Gender) -> str:
    count, rest = divmod(number, 100)
    said = []
    if count == 1:
        said.append("εκατόν" if rest else "εκατό")
    elif count:
        said.append(_HUNDREDS[count - 2] + _HUNDRED_END[gender])
    if rest >= 20:
        said.append(_TENS[rest // 10 - 2])
        rest %= 10
    if rest or not said:
        said.append(_FORMS[gender].get(rest, _SMALL[rest]))
    return " ".join(said)


# Which number a word is, and which gender

_STEMS: Final = (
    "πρώτ", "δεύτερ", "τρίτ", "τέταρτ", "πέμπτ", "έκτ", "έβδομ", "όγδο", "ένατ", "δέκατ",
    "ενδέκατ", "δωδέκατ",
)  # fmt: skip
_TENTHS: Final = (
    "εικοστ", "τριακοστ", "τεσσαρακοστ", "πεντηκοστ", "εξηκοστ", "εβδομηκοστ", "ογδοηκοστ",
    "ενενηκοστ",
)  # fmt: skip
_STRESSED: Final = {"ος": "ός", "ου": "ού", "ο": "ό", "η": "ή", "ης": "ής", "οι": "οί",
                    "ους": "ούς", "ες": "ές", "ων": "ών"}  # fmt: skip


def _ordinal(number: int, ending: str) -> str:
    said = []
    if number >= 100:
        said.append(f"εκατοστ{_STRESSED[ending]}")
        number -= 100
    if number >= 20:
        said.append(_TENTHS[number // 10 - 2] + _STRESSED[ending])
        number %= 10
    elif number > 12:
        said.append(f"δέκατ{ending}")
        number -= 10
    if number:
        said.append(_STEMS[number - 1] + ending)
    return " ".join(said)


# Words whose ending says something else. Three and four are the same for women and men.
_MEN: Final = frozenset(
    same_letters("μήνες κανόνες πίνακες πυρήνες αγώνες αιώνες άνδρες άντρες πατέρες").split()
)
_NEUTERS: Final = frozenset(
    same_letters("λάθος μέρος μέγεθος μέλος είδος έτος τέλος βάθος πλάτος ύψος κόστος").split()
)
_MAN_ENDS: Final = ("οι", "ουσ", "στεσ", "κτεσ", "πτεσ", "τορεσ", "οντεσ")
_WOMEN: Final = frozenset(same_letters("λίστες κάρτες πόρτες πίστες σωστές κλειστές").split())
_BEFORE: Final[dict[str, Gender]] = {
    "στισ": "f", "τισ": "f", "στουσ": "m", "τουσ": "m", "στα": "n", "τα": "n", "στο": "n",
    "το": "n",
}  # fmt: skip


def _gender(before: str, after: str, *, is_one: bool) -> Gender:
    """The gender of what is counted, from the ending of the word behind the number. A word that is
    not Greek counts as neuter, as people say it: "τρία tests"."""
    follows = re.match(r"\s+([^\W\d_]+)", after)
    word = same_letters(follows[1]) if follows else ""
    if not re.search("[α-ω]", word):
        article = re.search(r"([^\W\d_]+)\s+$", before)
        return _BEFORE.get(same_letters(article[1]), "n") if article and not word else "n"
    if is_one:
        if word in _NEUTERS or word.endswith("μα"):
            return "n"
        return "m" if word.endswith("σ") else "f" if word.endswith(("α", "η")) else "n"
    if word in _MEN or (word.endswith(_MAN_ENDS) and word not in _WOMEN):
        return "m"
    return "f" if word.endswith(("εσ", "εισ")) else "n"


# How a number is written

_WHOLE: Final = r"\d{1,3}(?:\.\d{3})+(?!\d)|\d+"
_NUMBER: Final = rf"(?:\d{{1,3}}(?:,\d{{3}})+\.\d+|(?:{_WHOLE})(?:,\d+)?|\d+\.\d{{1,2}})"
# Not in a name like M1.6 or 3b406ed, and not in the middle of a longer number.
_FROM: Final = r"(?<![\w.,/:])(?<![\w.]-)"
_TO: Final = r"(?![\w/:]|[.,]\d)"


def _digits(text: str) -> str:
    return " ".join(_SMALL[int(digit)] for digit in text)


def _apart(text: str) -> tuple[str, str]:
    """The digits before and behind the comma. "12.5" and "1,234.5" are the English way."""
    if re.fullmatch(r"\d+\.\d{1,2}|\d{1,3}(?:,\d{3})+\.\d+", text):
        whole, _, rest = text.replace(",", "").partition(".")
    else:
        whole, _, rest = text.replace(".", "").partition(",")
    return whole, rest


def _said(text: str, gender: Gender = "n") -> str:
    """A number as it is written. One that counts nothing, like a code or a phone, is said digit by
    digit."""
    whole, rest = _apart(text)
    is_code = (len(whole) > 1 and whole[0] == "0") or (len(whole) > 7 and "." not in text)
    if is_code or int(whole) >= MOST:
        return _digits(whole)
    said = cardinal(int(whole), gender)
    if not rest:
        return said
    figures = rest.lstrip("0")
    zeros = " μηδέν" * (len(rest) - len(figures))
    if not figures:
        return f"{said} κόμμα{zeros}"
    behind = cardinal(int(figures)) if len(figures) <= 3 else _digits(figures)
    return f"{said} κόμμα{zeros} {behind}"


def _is_one(text: str) -> bool:
    return _apart(text) == ("1", "")


# What stands beside a number

_UNITS: Final[dict[str, tuple[str, str, Gender]]] = {
    "km": ("χιλιόμετρο", "χιλιόμετρα", "n"), "χλμ.": ("χιλιόμετρο", "χιλιόμετρα", "n"),
    "m": ("μέτρο", "μέτρα", "n"), "cm": ("εκατοστό", "εκατοστά", "n"),
    "mm": ("χιλιοστό", "χιλιοστά", "n"), "kg": ("κιλό", "κιλά", "n"),
    "g": ("γραμμάριο", "γραμμάρια", "n"), "h": ("ώρα", "ώρες", "f"),
    "min": ("λεπτό", "λεπτά", "n"), "s": ("δευτερόλεπτο", "δευτερόλεπτα", "n"),
    "sec": ("δευτερόλεπτο", "δευτερόλεπτα", "n"),
    "δευτ.": ("δευτερόλεπτο", "δευτερόλεπτα", "n"),
    "ms": ("χιλιοστό του δευτερολέπτου", "χιλιοστά του δευτερολέπτου", "n"),
    "°C": ("βαθμός Κελσίου", "βαθμοί Κελσίου", "m"), "°": ("μοίρα", "μοίρες", "f"),
    "KB": ("κιλομπάιτ", "κιλομπάιτ", "n"), "MB": ("μεγαμπάιτ", "μεγαμπάιτ", "n"),
    "GB": ("γιγαμπάιτ", "γιγαμπάιτ", "n"), "TB": ("τεραμπάιτ", "τεραμπάιτ", "n"),
    "MHz": ("μεγαχέρτζ", "μεγαχέρτζ", "n"), "GHz": ("γιγαχέρτζ", "γιγαχέρτζ", "n"),
    "%": ("τοις εκατό", "τοις εκατό", "n"), "χιλ.": ("χιλιάδα", "χιλιάδες", "f"),
    "εκατ.": ("εκατομμύριο", "εκατομμύρια", "n"),
    "δισ.": ("δισεκατομμύριο", "δισεκατομμύρια", "n"),
}  # fmt: skip
_MONEY: Final[dict[str, tuple[str, str, str, str]]] = {
    "€": ("ευρώ", "ευρώ", "λεπτό", "λεπτά"), "ευρώ": ("ευρώ", "ευρώ", "λεπτό", "λεπτά"),
    "$": ("δολάριο", "δολάρια", "σεντ", "σεντ"),
}  # fmt: skip
_SHORT: Final = {
    "π.χ.": "παραδείγματος χάρη", "κ.λπ.": "και λοιπά", "κλπ.": "και λοιπά", "κ.ά.": "και άλλα",
    "δηλ.": "δηλαδή", "βλ.": "βλέπε", "σελ.": "σελίδα", "αρ.": "αριθμός", "τηλ.": "τηλέφωνο",
    "π.μ.": "προ μεσημβρίας", "μ.μ.": "μετά μεσημβρίαν",
}  # fmt: skip
_MONTHS: Final = (
    "Ιανουαρίου", "Φεβρουαρίου", "Μαρτίου", "Απριλίου", "Μαΐου", "Ιουνίου", "Ιουλίου",
    "Αυγούστου", "Σεπτεμβρίου", "Οκτωβρίου", "Νοεμβρίου", "Δεκεμβρίου",
)  # fmt: skip


def _any(names: dict[str, object] | list[str]) -> str:
    return "|".join(re.escape(name) for name in sorted(names, key=len, reverse=True))


def _stop(match: re.Match[str]) -> str:
    """The point of a short form also ends the sentence when nothing or a capital comes next."""
    is_end = re.match(r"\s*$|\s+[A-ZΑ-ΩΆΈΉΊΌΎΏ]", match.string[match.end() :])
    return "." if match[0].endswith(".") and is_end else ""


def _short(match: re.Match[str]) -> str:
    return _SHORT[match[0].lower()] + _stop(match)


def _day(match: re.Match[str], day: int, month: int, year: int) -> str:
    if not (1 <= month <= 12 and year and 1 <= day <= calendar.monthrange(year, month)[1]):
        return match[0]
    return f"{_day_word(day)} {_MONTHS[month - 1]} {cardinal(year)}"


def _day_word(day: int) -> str:
    return "πρώτη" if day == 1 else cardinal(day, "f")


def _time(match: re.Match[str]) -> str:
    said = cardinal(int(match[1]), "f")
    if int(match[2]) or match[3]:
        said += f" και {cardinal(int(match[2]))}"
    return f"{said} και {_counted(match[3].lstrip('0') or '0', 's')}" if match[3] else said


def _counted(number: str, unit: str) -> str:
    one, many, gender = _UNITS[unit]
    return f"{_said(number, gender)} {one if _is_one(number) else many}"


def _money(number: str, sign: str) -> str:
    one, many, cent, cents = _MONEY[sign]
    whole, rest = _apart(number)
    if len(rest) != 2 or not int(rest):
        return f"{_said(number)} {one if _is_one(number) else many}"
    small = f"{cardinal(int(rest))} {cent if int(rest) == 1 else cents}"
    if not int(whole):
        return small
    return f"{cardinal(int(whole))} {one if int(whole) == 1 else many} και {small}"


def _pair(match: re.Match[str]) -> str:
    first, sign, second = match.groups()
    low, high = (float(".".join(_apart(number)) or 0) for number in (first, second))
    if sign == "/":
        return f"{first} {'από' if low <= high else 'διά'} {second}"
    return f"{first} έως {second}" if low < high else match[0]


def _plain(match: re.Match[str]) -> str:
    before, after = match.string[: match.start()], match.string[match.end() :]
    return _said(match[0], _gender(before, after, is_one=_is_one(match[0])))


def in_words(text: str) -> str:
    """The text with words in place of its numbers and short forms. What is no number, for example
    the name of a version or of a commit, stays."""
    number, begin, end = _NUMBER, _FROM, _TO
    text = re.sub(rf"(?<!\w)(?:{_any(list(_SHORT))})", _short, text, flags=re.IGNORECASE)
    text = re.sub(
        rf"{begin}(\d{{1,2}})([/.-])(\d{{1,2}})\2(\d{{4}}){end}",
        lambda it: _day(it, int(it[1]), int(it[3]), int(it[4])), text,
    )  # fmt: skip
    text = re.sub(
        rf"{begin}(\d{{4}})-(\d\d)-(\d\d){end}",
        lambda it: _day(it, int(it[3]), int(it[2]), int(it[1])), text,
    )  # fmt: skip
    text = re.sub(
        rf"{begin}(\d{{1,2}})(?=\s+(?:{'|'.join(_MONTHS)}))",
        lambda it: _day_word(int(it[1])) if 1 <= int(it[1]) <= 31 else it[0], text,
    )  # fmt: skip
    text = re.sub(rf"{begin}([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?{end}", _time, text)
    text = re.sub(
        rf"{begin}(1?\d?\d)(ός|ού|ό|ή|ής|{'|'.join(_STRESSED)})(?!\w)",
        lambda it: _ordinal(int(it[1]), _bare(it[2])) if int(it[1]) else it[0], text,
    )  # fmt: skip
    text = re.sub(rf"(?<!\w)#(?=\d+{end})", "νούμερο ", text)
    text = re.sub(rf"(?<![\w)])[-−](?={number}(?![\w/:-]|[.,]\d))", "μείον ", text)
    text = re.sub(rf"(?<![\w)])\+(?={number}(?![\w/:]|[.,]\d))", "συν ", text)
    text = re.sub(rf"(?<=\d)\s?[×x*]\s?(?={number}{end})", " επί ", text)
    text = re.sub(
        rf"(?<![\w.,/:-])({number})\s?([-–/])\s?({number})(?![\w/:-]|[.,]\d)", _pair, text
    )  # fmt: skip
    money = _any(list(_MONEY))
    text = re.sub(rf"([€$])\s?({number}){end}", lambda it: _money(it[2], it[1]), text)
    text = re.sub(
        rf"{begin}({number})\s?({money})(?!\w)", lambda it: _money(it[1], it[2]), text
    )  # fmt: skip
    text = re.sub(
        rf"{begin}({number})\s?({_any(list(_UNITS))})(?![\w/])",
        lambda it: _counted(it[1], it[2]) + _stop(it), text,
    )  # fmt: skip
    text = re.sub(rf"{begin}(?:{_WHOLE})(?:,\d+)?{end}", _plain, text)
    return re.sub(
        rf"{begin}\d+(?:\.\d+)+{end}",
        lambda it: " τελεία ".join(_said(part) for part in it[0].split(".")), text,
    )  # fmt: skip


def _bare(ending: str) -> str:
    return next((plain for plain, stressed in _STRESSED.items() if ending == stressed), ending)
