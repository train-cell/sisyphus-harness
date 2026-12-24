"""Private families: a fault in how Python objects, classes and functions work together."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, code_task

# ---------- two objects that mean the same ----------

PLACES = '''"""Τα σημεία στον χάρτη για %feature%."""


class Place:
    def __init__(self, %one%: int, %two%: int, title: str = "") -> None:
        self.%one%, self.%two%, self.title = %one%, %two%, title

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Place):
            return NotImplemented
        return (self.%one%, self.%two%) == (other.%one%, other.%two%)

    def __hash__(self) -> int:
        return hash((self.%one%, self.%two%))


def visited(places: list[Place]) -> int:
    return len(set(places))


def titles(places: list[Place]) -> dict[Place, str]:
    found: dict[Place, str] = {}
    for place in places:
        found.setdefault(place, place.title)
    return found
'''


AXES = (("x", "y"), ("row", "column"), ("left", "top"))


def same_place_twice(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "two-objects-one-meaning-greek")
    a, b, c = draw.numbers("number", 3, 2, 90)
    first, second = draw.word("first", 5), draw.word("second", 5)
    equal = (
        "    def __eq__(self, other: object) -> bool:\n"
        "        if not isinstance(other, Place):\n            return NotImplemented\n"
        "        return (self.%one%, self.%two%) == (other.%one%, other.%two%)\n\n"
    )
    hashed = "    def __hash__(self) -> int:\n        return hash((self.%one%, self.%two%))\n\n\n"
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="bug_fix",
        words={
            "module": draw.one_of("module", ("maps", "routes", "walks")),
            "feature": draw.word("feature"),
            **dict(zip(("one", "two"), draw.one_of("axes", AXES), strict=True)),
        },
        prompt="""Στο `%module%/places.py` δύο `Place` με το ίδιο `%one%` και το ίδιο `%two%` είναι
το ίδιο σημείο, ακόμη κι αν έχουν άλλο `title`. Η `visited` μετρά πόσα διαφορετικά σημεία υπάρχουν,
και η `titles` δίνει για κάθε σημείο τον πρώτο τίτλο που είχε στη λίστα. Τώρα το ίδιο σημείο μετράει
πολλές φορές ή σταματά το πρόγραμμα. Κάνε δύο ίδια σημεία να είναι ίσα και μέσα σε set και dict, και
κάθε σύγκριση με κάτι που δεν είναι `Place` να δίνει απλώς `False`. Διόρθωσε μόνο το
`%module%/places.py` και κράτα τα ονόματα και τις παραμέτρους.""",
        good={"%module%/places.py": PLACES},
        imports="from %module%.places import Place, titles, visited",
        seen=("two places", "visited([Place(1, 2), Place(2, 1)])", "2"),
        helpers="class Other:\n    def __init__(self, %one%, %two%):\n"
        "        self.%one%, self.%two% = %one%, %two%\n",
        calls={
            "the same place twice": (f"visited([Place({a}, {b}), Place({a}, {b})])", 1),
            "the same place with two titles": (
                f"visited([Place({a}, {b}, '{first}'), Place({a}, {b}, '{second}')])",
                1,
            ),
            "turned around": (f"visited([Place({a}, {b}), Place({b}, {a})])", 2),
            "one side is the same": (
                f"visited([Place({a}, {b}), Place({a}, {c}), Place({c}, {b})])",
                3,
            ),
            "nothing visited": ("visited([])", 0),
            "the first title": (
                f"list(titles([Place({a}, {b}, '{first}'), Place({a}, {c}, 'x'), "
                f"Place({a}, {b}, '{second}')]).values())",
                [first, "x"],
            ),
            "found in a dict": (f"{{Place({a}, {b}): 5}}[Place({a}, {b}, 'x')]", 5),
            "equal": (f"Place({a}, {b}) == Place({a}, {b}, 'x')", True),
            "not equal": (f"Place({a}, {b}) != Place({a}, {c})", True),
            "not equal, turned around": (f"Place({a}, {b}) != Place({b}, {a})", True),
            "without a title": (f"list(titles([Place({a}, {b})]).values())", [""]),
            "in a list": (f"Place({a}, {b}) in [Place({b}, {a}), Place({a}, {b})]", True),
            "beside a pair": (f"Place({a}, {b}) == ({a}, {b})", False),
            "beside another class": (f"Place({a}, {b}) == Other({a}, {b})", False),
            "beside nothing": (f"Place({a}, {b}) == None", False),
        },
        plant=("never-equal", "no-hash", "hash-of-the-object"),
        wrongs={
            "never-equal": (
                "compares the objects and not what they mean",
                equal + hashed,
                "\n",
            ),
            "no-hash": ("cannot be put into a set", hashed, "\n"),
            "hash-of-the-object": (
                "has another hash for an equal place",
                "hash((self.%one%, self.%two%))",
                "id(self)",
            ),
            "title-counts": (
                "takes the title for a part of the place",
                "(self.%one%, self.%two%) == (other.%one%, other.%two%)",
                "vars(self) == vars(other)",
            ),
            "one-side-only": (
                "compares only one of the two numbers",
                "(self.%one%, self.%two%) == (other.%one%, other.%two%)",
                "self.%one% == other.%one%",
            ),
            "equal-hash-is-equal": (
                "takes two places with the same sum for one",
                "(self.%one%, self.%two%) == (other.%one%, other.%two%)",
                "self.%one% + self.%two% == other.%one% + other.%two%",
            ),
            "anything-with-the-names": (
                "takes an object of another class for a place",
                "        if not isinstance(other, Place):\n            return NotImplemented\n",
                '        if not hasattr(other, "%one%"):\n            return NotImplemented\n',
            ),
            "last-title": (
                "keeps the last title of a place",
                "found.setdefault(place, place.title)",
                "found[place] = place.title",
            ),
        },
    )


# ---------- a class that does not finish what its parent began ----------

ACCOUNTS = '''"""Οι λογαριασμοί για %feature%."""


class Account:
    def __init__(self, owner: str) -> None:
        self.owner = owner
        self.%moves%: list[int] = []

    def add(self, amount: int) -> None:
        self.%moves%.append(amount)

    def balance(self) -> int:
        return sum(self.%moves%)

    def line(self) -> str:
        return f"{self.owner}: {self.balance()}"


class Limited(Account):
    """Δεν πέφτει ποτέ κάτω από το -limit."""

    def __init__(self, owner: str, limit: int) -> None:
        super().__init__(owner)
        self.limit = limit

    def add(self, amount: int) -> None:
        if self.balance() + amount < -self.limit:
            raise ValueError(f"limit {self.limit}")
        super().add(amount)

    def line(self) -> str:
        return f"{super().line()} (limit {self.limit})"
'''


def child_and_parent(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "child-forgets-its-parent-mixed")
    owner, other = draw.word("owner", 5), draw.word("other", 5)
    limit = draw.number("limit", 20, 90)
    more, less = draw.number("more", 100, 400), draw.number("less", 3, 19)
    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="bug_fix",
        words={
            "module": draw.one_of("module", ("bank", "club", "canteen")),
            "feature": draw.word("feature"),
            "moves": draw.one_of("moves", ("moves", "entries", "amounts")),
            "owner": owner,
            "limit": limit,
        },
        prompt="""Στο `%module%/accounts.py` η class `Limited` είναι ένας `Account` με όριο. Πρέπει
να κάνει ό,τι και ο `Account`, και επιπλέον: το `add` βγάζει `ValueError` όταν το balance θα έπεφτε
κάτω από `-limit`, και τότε δεν αλλάζει τίποτα (ακριβώς `-limit` επιτρέπεται), και το `line()` έχει
στο τέλος το όριο, π.χ. `%owner%: 0 (limit %limit%)`. Τώρα κάποιες methods της `Limited` σταματούν
με error ή ξεχνούν τι κάνει ο `Account`. Διόρθωσε μόνο το `%module%/accounts.py`. Ο απλός `Account`
δουλεύει σωστά και δεν αλλάζει.""",
        good={"%module%/accounts.py": ACCOUNTS},
        imports="from %module%.accounts import Account, Limited",
        seen=("a plain account", 'Account("a").line()', '"a: 0"'),
        helpers="""
def after(account, *amounts):
    refused = []
    for amount in amounts:
        try:
            account.add(amount)
        except ValueError:
            refused.append(amount)
    return [account.balance(), refused, account.line()]


def two_of_them():
    one, other = Limited("a", 5), Limited("b", 5)
    one.add(3)
    return [one.balance(), other.balance()]
""",
        calls={
            "nothing happened yet": (
                f"after(Limited('{owner}', {limit}))",
                [0, [], f"{owner}: 0 (limit {limit})"],
            ),
            "more and less": (
                f"after(Limited('{owner}', {limit}), {more}, -{less})",
                [more - less, [], f"{owner}: {more - less} (limit {limit})"],
            ),
            "exactly the limit": (
                f"after(Limited('{other}', {limit}), -{limit})",
                [-limit, [], f"{other}: {-limit} (limit {limit})"],
            ),
            "one below the limit": (
                f"after(Limited('{other}', {limit}), -{limit + 1})",
                [0, [-limit - 1], f"{other}: 0 (limit {limit})"],
            ),
            "refused, and then something smaller": (
                f"after(Limited('{owner}', {limit}), {less}, -{more}, -{less})",
                [0, [-more], f"{owner}: 0 (limit {limit})"],
            ),
            "two that come close": (
                f"after(Limited('{owner}', {limit}), -{limit - 1}, -2, -1)",
                [-limit, [-2], f"{owner}: {-limit} (limit {limit})"],
            ),
            "a limit of zero": (
                f"after(Limited('{owner}', 0), {less}, -{less}, -1)",
                [0, [-1], f"{owner}: 0 (limit 0)"],
            ),
            "two accounts": ("two_of_them()", [3, 0]),
            "its owner": (f"Limited('{other}', 1).owner", other),
            "a plain account": (
                f"after(Account('{owner}'), -{more}, {less})",
                [less - more, [], f"{owner}: {less - more}"],
            ),
        },
        plant=("no-start", "never-written", "own-line"),
        wrongs={
            "no-start": (
                "does not let the parent begin",
                "        super().__init__(owner)\n",
                "        self.owner = owner\n",
            ),
            "never-written": (
                "checks the amount and does not write it down",
                "        super().add(amount)\n",
                "",
            ),
            "own-line": (
                "writes a line without what the parent writes",
                "{super().line()} (limit",
                "{self.owner} (limit",
            ),
            "limit-is-refused": (
                "refuses exactly the limit",
                "amount < -self.limit",
                "amount <= -self.limit",
            ),
            "amount-only": (
                "looks at the amount and not at the balance",
                "self.balance() + amount < -self.limit",
                "amount < -self.limit",
            ),
            "written-anyway": (
                "writes the amount down before it refuses it",
                "        if self.balance() + amount < -self.limit:\n"
                '            raise ValueError(f"limit {self.limit}")\n'
                "        super().add(amount)\n",
                "        super().add(amount)\n        if self.balance() < -self.limit:\n"
                '            raise ValueError(f"limit {self.limit}")\n',
            ),
            "stops-at-the-limit": (
                "writes a smaller amount and refuses nothing",
                '            raise ValueError(f"limit {self.limit}")\n',
                "            amount = -self.limit - self.balance()\n",
            ),
        },
    )


# ---------- functions that are made in a loop ----------

BUTTONS = '''"""The buttons of %feature%, each with a function that tells the new value."""

from collections.abc import Callable


def %name%(steps: dict[str, int]) -> dict[str, Callable[[int], int]]:
    buttons = {}
    for title, step in steps.items():
        buttons[title] = lambda value, step=step: value + step
    return buttons
'''


def made_in_a_loop(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "functions-made-in-a-loop")
    a, b, c = draw.some_of("title", 3, ("more", "less", "double", "much more", "back", "up"))
    first, second, third = draw.numbers("step", 3, 2, 60)
    steps = {a: first, b: -second, c: third}
    line = "buttons[title] = lambda value, step=step: value + step"
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("make_buttons", "buttons_for", "actions")),
            "module": draw.one_of("module", ("panel", "remote", "mixer")),
            "feature": draw.word("feature"),
            "steps": {a: first, b: -second},
            "a": a,
            "right": 10 + first,
        },
        prompt="""`%name%` in %module%/buttons.py makes one function for each title, and each of
them adds its own step to a value: with `%steps%`, the function under `"%a%"` turns 10 into %right%.
Something is wrong when there are several titles. Fix %module%/buttons.py only. Each function goes
on taking one value, and it keeps the step that it was made with, also when the dict that was given
changes afterwards.""",
        good={"%module%/buttons.py": BUTTONS},
        imports="from %module%.buttons import %name%",
        seen=("one button", '%name%({"on": 1})["on"](0)', "1"),
        helpers="""
def pressed(steps, *presses):
    buttons = %name%(steps)
    value = 10
    seen = []
    for title in presses:
        value = buttons[title](value)
        seen.append(value)
    return seen


def changed_afterwards(steps, title):
    buttons = %name%(steps)
    steps[title] = 1000
    steps["new"] = 5
    return [buttons[title](0), sorted(buttons)]
""",
        calls={
            "each of three once": (
                f"pressed({steps}, '{a}', '{b}', '{c}')",
                [10 + first, 10 + first - second, 10 + first - second + third],
            ),
            "the last one first": (
                f"pressed({steps}, '{c}', '{a}')",
                [10 + third, 10 + third + first],
            ),
            "the first one twice": (
                f"pressed({steps}, '{a}', '{a}')",
                [10 + first, 10 + 2 * first],
            ),
            "one title": (f"pressed({ {b: -second} }, '{b}')", [10 - second]),
            "a step of zero": (f"pressed({ {a: 0, b: 7} }, '{a}', '{b}')", [10, 17]),
            "the titles": (f"sorted(%name%({steps}))", sorted(steps)),
            "no titles": ("%name%({})", {}),
            "the dict changes afterwards": (
                f"changed_afterwards({steps}, '{a}')",
                [first, sorted(steps)],
            ),
            "one value only": (f"%name%({steps})['{a}'](value=1)", 1 + first),
        },
        plant=("last-step-for-all", "reads-the-dict", "last-title"),
        wrongs={
            "last-step-for-all": (
                "gives every function the last step",
                line,
                "buttons[title] = lambda value: value + step",
            ),
            "reads-the-dict": (
                "reads the step from the dict when it is called",
                line,
                "buttons[title] = lambda value, title=title: value + steps[title]",
            ),
            "last-title": (
                "looks the step up under the last title",
                line,
                "buttons[title] = lambda value: value + steps[title]",
            ),
            "first-step-for-all": (
                "gives every function the first step",
                line,
                "buttons[title] = lambda value, step=[*steps.values()][0]: value + step",
            ),
            "works-once": (
                "works out the value when the function is made",
                line,
                "buttons[title] = lambda value, result=10 + step: result",
            ),
            "steps-add-up": (
                "adds the steps before it too",
                "        buttons[title] = lambda value, step=step: value + step\n",
                "        step += sum(button(0) for button in buttons.values())\n"
                "        buttons[title] = lambda value, step=step: value + step\n",
            ),
            "zero-is-left-out": (
                "makes no function for a step of zero",
                "        buttons[title] = lambda",
                "        if step:\n            buttons[title] = lambda",
            ),
        },
    )


# ---------- a word that is searched for is no pattern ----------

MARKED = '''"""Marks the words that somebody looked for in %feature%."""

import re


def %name%(text: str, wanted: str) -> str:
    if not wanted:
        return text
    return re.sub(re.escape(wanted), lambda found: f"%open%{found[0]}%close%", text, flags=re.I)
'''


def word_is_no_pattern(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "word-that-is-no-pattern")
    open_, close = draw.one_of("marks", (("[", "]"), ("<", ">"), ("{", "}")))
    a, b = draw.word("a", 4), draw.word("b", 5)
    n = draw.number("n", 2, 9)
    texts = {
        "a word": (f"{a} {b} {a}", a),
        "large and small letters": (f"{a.upper()} {b} {a.title()}", a),
        "inside a word": (f"x{a}y {a}{a}", a),
        "a point": (f"{n}.5 or {n}15", f"{n}.5"),
        "a star": (f"{a}* and {a}{a}", f"{a}*"),
        "an open bracket": (f"({a}) and ({b})", f"({b}"),
        "a plus": (f"{n}+{n} = {n}{n}", f"{n}+{n}"),
        "a question mark": (f"{b}? {b}", f"{b}?"),
        "a backslash": (f"c:\\{a} {a}", f"\\{a}"),
        "a backslash and a number": (f"\\1 {a} \\1", "\\1"),
        "a dollar": (f"{n}$ {a}$", "$"),
        "a square bracket": (f"[{a}] {a}", f"[{a}]"),
        "not there": (f"{a} {b}", "zzz"),
        "Greek": ("Καλά, καλά!", "καλά"),
        "nothing wanted": (f"{a} {b}", ""),
        "no text": ("", a),
    }

    def right(text: str, wanted: str) -> str:
        found, at = "", 0
        while wanted and at < len(text):
            part = text[at : at + len(wanted)]
            hit = part.lower() == wanted.lower()
            found += f"{open_}{part}{close}" if hit else text[at]
            at += len(wanted) if hit else 1
        return found if wanted else text

    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("mark", "highlight", "marked")),
            "module": draw.one_of("module", ("finder", "reader", "notes")),
            "feature": draw.word("feature"),
            "open": open_ if open_ != "{" else "{{",
            "close": close if close != "}" else "}}",
            "text": texts["a point"][0],
            "wanted": texts["a point"][1],
            "right": right(*texts["a point"]),
        },
        prompt="""`%name%(text, wanted)` in %module%/marks.py puts marks around every place in a
text where the wanted words stand, and leaves everything else as it is. It works for plain words.
With signs in what somebody looks for, it marks something else or stops with an error. Every sign
has to stand for itself: in the text "%text%" the search for "%wanted%" gives "%right%". Large and
small letters stay the same for the search, and the text keeps the ones it has. Without wanted
words the text comes back unchanged. Fix %module%/marks.py only.""",
        good={"%module%/marks.py": MARKED},
        imports="from %module%.marks import %name%",
        seen=("not there", '%name%("a", "b")', '"a"'),
        calls={
            name: (f"%name%({text!r}, {wanted!r})", right(text, wanted))
            for name, (text, wanted) in texts.items()
        },
        plant=("is-a-pattern", "some-signs-only", "wanted-letters"),
        wrongs={
            "is-a-pattern": ("takes the words for a pattern", "re.escape(wanted)", "wanted"),
            "some-signs-only": (
                "knows only a few of the signs that mean something",
                "re.escape(wanted)",
                'wanted.replace(".", "[.]").replace("*", "[*]")',
            ),
            "wanted-letters": (
                "writes the letters of the search into the text",
                "%open%{found[0]}%close%",
                "%open%{wanted}%close%",
            ),
            "same-letters-only": (
                "finds only the same large and small letters",
                ", flags=re.I)",
                ")",
            ),
            "first-place-only": (
                "marks only the first place",
                "text, flags=re.I)",
                "text, count=1, flags=re.I)",
            ),
            "whole-words-only": (
                "does not find the words inside of others",
                "re.escape(wanted)",
                'rf"(?<!\\w){re.escape(wanted)}(?!\\w)"',
            ),
            "nothing-is-everywhere": (
                "marks the nothing between all letters",
                "    if not wanted:\n        return text\n",
                "",
            ),
        },
    )
