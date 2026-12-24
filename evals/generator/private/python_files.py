"""Private families: Python work that goes through several files."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Raised, code_task

# ---------- two modules that import each other ----------

RATES = '''"""Numbers that several parts of %package% use."""

DAYS = 7
%constant% = %value%
'''
ORDERS = '''"""The orders of %package%."""

from %package%.prices import price_of
%import%

def total(items: dict[str, int]) -> int:
    return sum(price_of(name) * count for name, count in items.items())


def with_extra(items: dict[str, int]) -> int:
    return total(items) + %constant%
'''
PRICES = '''"""The prices of %package%."""

%import%
PRICES = {"%one%": %first%, "%two%": %second%}
LOWEST = min(PRICES.values()) + %constant%


def price_of(name: str) -> int:
    return PRICES.get(name, LOWEST)
'''
FRESH = """
import importlib
import sys


def begins_with(first, look):
    \"\"\"Imports the modules anew, this one first.\"\"\"
    for name in [name for name in sys.modules if name.split(".")[0] == "%package%"]:
        del sys.modules[name]
    importlib.import_module(f"%package%.{first}")
    return look(*(importlib.import_module(f"%package%.{name}") for name in ("orders", "prices")))
"""


def import_circle(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "modules-that-import-each-other")
    package = draw.one_of("package", ("bakery", "cinema", "library", "garage"))
    constant = draw.one_of("constant", ("DELIVERY", "SERVICE", "DEPOSIT", "PACKING"))
    one, two = draw.word("one", 5), draw.word("two", 5)
    value, first, second = draw.numbers("number", 3, 3, 90)
    away = f"from {package}.rates import {constant}\n"
    lowest = min(first, second) + value
    items = {one: 2, two: 3, "else": 1}
    whole = 2 * first + 3 * second + lowest

    def filled(line_in_orders: str, line_in_prices: str) -> dict[str, str]:
        return {
            "%package%/orders.py": ORDERS.replace("%import%", line_in_orders),
            "%package%/prices.py": PRICES.replace("%import%", line_in_prices),
        }

    start = filled(f"\n{constant} = {value}\n", f"from {package}.orders import {constant}\n")
    rates = RATES.replace("%constant% = %value%\n", "")
    looks = {
        "the sum": (f"orders.total({items})", whole),
        "the sum with the extra": (f"orders.with_extra({items})", whole + value),
        "nothing with the extra": ("orders.with_extra({})", value),
        "a price": (f"prices.price_of('{one}')", first),
        "another price": (f"prices.price_of('{two}')", second),
        "the price of something else": ("prices.price_of('else')", lowest),
        "the days": ("__import__(prices.__package__ + '.rates').rates.DAYS", 7),
        "the number in both": (f"[orders.{constant}, prices.{constant}]", [value, value]),
    }
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "package": package,
            "constant": constant,
            "value": value,
            "one": one,
            "two": two,
            "first": first,
            "second": second,
        },
        prompt="""Since `%constant%` moved into %package%/orders.py, neither
`import %package%.orders` nor `import %package%.prices` works any more. Make both of them work
again, whichever of the two comes first in a program. The value of `%constant%` stays %value%, both
modules still have the name `%constant%`, and every function returns what it should according to its
code. You may change the files orders.py, prices.py and rates.py in %package%, and nothing else.""",
        start={**start, "%package%/rates.py": rates},
        good={**filled(away, away), "%package%/rates.py": RATES},
        imports="",
        seen=("the days", "DAYS", "7"),
        seen_before="from %package%.rates import DAYS\n\n",
        helpers=FRESH,
        calls={
            f"{name}, {begin} first": (
                f'begins_with("{begin}", lambda orders, prices: {call})',
                result,
            )
            for name, (call, result) in looks.items()
            for begin in ("orders", "prices")
        },
        wrongs={
            "other-value": (
                "moves the number and changes it",
                "%package%/rates.py",
                "%constant% = %value%",
                "%constant% = %value% + 1",
            ),
            "name-lost-in-orders": (
                "takes the name away from one of the modules",
                "from %package%.rates import %constant%\n",
                "import %package%.rates as rates\n\n%constant%_NOW = rates.%constant%\n",
            ),
            "one-order-only": (
                "works only when one of the two is imported first",
                "%package%/prices.py",
                "from %package%.rates import %constant%\n",
                "from %package%.orders import %constant%\n",
            ),
            "lowest-without-it": (
                "leaves the number out of the lowest price",
                "%package%/prices.py",
                " + %constant%",
                "",
            ),
            "extra-lost": (
                "leaves the number out of the sum",
                " + %constant%",
                "",
            ),
            "prices-copied": (
                "breaks the circle with a sum that knows no prices",
                "from %package%.prices import price_of\n",
                "\n\ndef price_of(name: str) -> int:\n    return %first%\n\n\n",
            ),
        },
    )


# ---------- a function returns something new, and those who call it do not know yet ----------

STOCK = '''"""Διαβάζει την αποθήκη για %feature%."""


def load(lines: list[str]) -> list[tuple[str, int]]:
    """Ένα ζεύγος για κάθε γραμμή `όνομα;πλήθος`. Ένα όνομα μπορεί να υπάρχει πολλές φορές."""
    pairs = []
    for line in lines:
        name, _, count = line.partition(";")
        pairs.append((name, int(count)))
    return pairs
'''
REPORT_BEFORE = '''"""Η αναφορά της αποθήκης."""

from %package%.stock import load


def total(lines: list[str]) -> int:
    return sum(load(lines).values())


def most(lines: list[str]) -> str:
    stock = load(lines)
    return max(sorted(stock), key=lambda name: stock[name])
'''
REPORT_AFTER = '''"""Η αναφορά της αποθήκης."""

from collections import Counter

from %package%.stock import load


def total(lines: list[str]) -> int:
    return sum(count for _, count in load(lines))


def most(lines: list[str]) -> str:
    stock = Counter()
    for name, count in load(lines):
        stock[name] += count
    return max(sorted(stock), key=lambda name: stock[name])
'''
LABELS_BEFORE = '''"""Οι ετικέτες για τα ράφια."""

from %package%.stock import load


def shelf_labels(lines: list[str]) -> list[str]:
    stock = load(lines)
    return [f"{name}: {stock[name]}" for name in stock]
'''
LABELS_AFTER = '''"""Οι ετικέτες για τα ράφια."""

from collections import Counter

from %package%.stock import load


def shelf_labels(lines: list[str]) -> list[str]:
    stock = Counter()
    for name, count in load(lines):
        stock[name] += count
    return [f"{name}: {count}" for name, count in stock.items()]
'''


def callers_follow(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "callers-of-a-new-result-greek")
    a, b, c = draw.some_of("name", 3, ("βίδες", "καλώδια", "λάμπες", "κόλλες", "σχοινιά", "πινέλα"))
    low, middle, high = sorted(draw.numbers("count", 3, 5, 60))
    lines = [f"{a};{high}", f"{b};{middle}", f"{c};{low}", f"{b};{high - middle + 1}"]
    tie = [f"{max(a, b)};{low}", f"{min(a, b)};{low}", f"{max(a, b)};0"]
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="bug_fix",
        words={
            "package": draw.one_of("package", ("store", "workshop", "boatyard")),
            "feature": draw.word("feature"),
            "lines": [f"{a};2", f"{b};4", f"{a};3"],
            "labels": [f"{a}: 5", f"{b}: 4"],
        },
        prompt="""Η `load` στο `%package%/stock.py` επέστρεφε παλιά ένα dict. Τώρα επιστρέφει μια
λίστα από ζεύγη (όνομα, πλήθος), και το ίδιο όνομα μπορεί να υπάρχει σε πολλές γραμμές. Το
`%package%/report.py` και το `%package%/labels.py` δεν το ξέρουν ακόμη και σταματούν με σφάλμα. Κάνε
τα να δουλεύουν ξανά: η `total` δίνει το άθροισμα όλων, η `most` το όνομα με το μεγαλύτερο πλήθος
συνολικά και, αν είναι ίσα, το πρώτο αλφαβητικά, και η `shelf_labels` μία ετικέτα για κάθε όνομα με
το συνολικό του πλήθος, με τη σειρά που εμφανίζονται τα ονόματα πρώτη φορά. Για παράδειγμα, το
`shelf_labels(%lines%)` δίνει `%labels%`. Άλλαξε μόνο αυτά τα δύο αρχεία. Η `load` μένει ως έχει.
""",
        start={"%package%/report.py": REPORT_BEFORE, "%package%/labels.py": LABELS_BEFORE},
        good={"%package%/report.py": REPORT_AFTER, "%package%/labels.py": LABELS_AFTER},
        others={"%package%/stock.py": STOCK},
        imports="from %package%.labels import shelf_labels\n"
        "from %package%.report import most, total\nfrom %package%.stock import load",
        seen=("two lines", 'load(["a;1", "b;2"])', '[("a", 1), ("b", 2)]'),
        calls={
            "sum of four lines": (f"total({lines})", 2 * high + low + 1),
            "sum of nothing": ("total([])", 0),
            "most of four lines": (f"most({lines})", b),
            "most of two alike": (f"most({tie})", min(a, b)),
            "most of one line": (f"most({lines[:1]})", a),
            "labels of four lines": (
                f"shelf_labels({lines})",
                [f"{a}: {high}", f"{b}: {high + 1}", f"{c}: {low}"],
            ),
            "labels in the order of the lines": (
                f"shelf_labels({tie})",
                [f"{max(a, b)}: {low}", f"{min(a, b)}: {low}"],
            ),
            "labels of nothing": ("shelf_labels([])", []),
        },
        wrongs={
            "dict-of-the-pairs": (
                "keeps only the last count of a name in the report",
                "stock[name] += count",
                "stock[name] = count",
            ),
            "one-label-a-line": (
                "writes a label for each line",
                "%package%/labels.py",
                '[f"{name}: {count}" for name, count in stock.items()]',
                '[f"{name}: {count}" for name, count in load(lines)]',
            ),
            "last-count-on-the-label": (
                "puts only the last count of a name on the label",
                "%package%/labels.py",
                "stock[name] += count",
                "stock[name] = count",
            ),
            "labels-in-the-alphabet": (
                "sorts the labels",
                "%package%/labels.py",
                "in stock.items()",
                "in sorted(stock.items())",
            ),
            "largest-line": (
                "looks for the largest line and not for the largest sum",
                "    return max(sorted(stock), key=lambda name: stock[name])",
                "    return max(load(lines), key=lambda pair: pair[1])[0]",
            ),
            "first-of-two-alike": (
                "takes the name that came first when two are alike",
                "max(sorted(stock)",
                "max(list(stock)",
            ),
            "each-name-once": (
                "adds up only the last count of each name",
                "sum(count for _, count in load(lines))",
                "sum(dict(load(lines)).values())",
            ),
            "last-of-the-alphabet": (
                "takes the last name of the alphabet when two are alike",
                "sorted(stock)",
                "sorted(stock, reverse=True)",
            ),
        },
    )


# ---------- a command gets one more option ----------

COMMAND_BEFORE = '''"""The command that lists the %things% of %feature%."""

import argparse

from %package%.lines import lines_of


def run(words: list[str], stock: dict[str, int]) -> str:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reverse", action="store_true")
    asked = parser.parse_args(words)
    return "\\n".join(lines_of(stock, asked.reverse))
'''
COMMAND_AFTER = '''"""The command that lists the %things% of %feature%."""

import argparse

from %package%.lines import lines_of


def amount(text: str) -> int:
    number = int(text)
    if number < 1:
        raise ValueError(text)
    return number


def run(words: list[str], stock: dict[str, int]) -> str:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reverse", action="store_true")
    parser.add_argument("--%option%", type=amount)
    asked = parser.parse_args(words)
    return "\\n".join(lines_of(stock, asked.reverse, asked.%option%))
'''
LINES_BEFORE = '''"""The lines of the list."""


def lines_of(stock: dict[str, int], reverse: bool) -> list[str]:
    names = sorted(stock, reverse=reverse)
    return [f"{name} {stock[name]}" for name in names]
'''
LINES_AFTER = '''"""The lines of the list."""


def lines_of(stock: dict[str, int], reverse: bool, least: int | None = None) -> list[str]:
    names = [name for name in sorted(stock, reverse=reverse) if stock[name] >= (least or 0)]
    return [f"{name} {stock[name]}" for name in names]
'''


def new_option(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-more-option")
    names = sorted(draw.word(f"name{n}", 5) for n in range(5))
    counts = draw.numbers("count", 4, 2, 60)
    stock = dict(zip([names[place] for place in (3, 0, 4, 1)], counts, strict=True)) | {names[2]: 0}
    middle = sorted(counts)[2]
    option = draw.one_of("option", ("least", "minimum", "stocked"))

    def right(least: int = 0, reverse: bool = False) -> str:
        kept = [name for name in sorted(stock, reverse=reverse) if stock[name] >= least]
        return "\n".join(f"{name} {stock[name]}" for name in kept)

    asked = {
        "no option": ([], right()),
        "the other option": (["--reverse"], right(reverse=True)),
        "a number": ([f"--{option}", str(middle)], right(middle)),
        "a number more": ([f"--{option}", str(middle + 1)], right(middle + 1)),
        "both options": (["--reverse", f"--{option}", str(middle)], right(middle, True)),
        "one": ([f"--{option}=1"], right(1)),
        "more than there is": ([f"--{option}", "900"], ""),
        "zero": ([f"--{option}", "0"], Raised("SystemExit")),
        "below zero": ([f"--{option}=-3"], Raised("SystemExit")),
        "a word": ([f"--{option}", "many"], Raised("SystemExit")),
        "nothing after it": ([f"--{option}"], Raised("SystemExit")),
    }
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="small_feature",
        words={
            "package": draw.one_of("package", ("pantry", "cellar", "attic")),
            "feature": draw.word("feature"),
            "things": draw.one_of("things", ("jars", "bottles", "boxes")),
            "option": option,
        },
        prompt="""The command in %package%/command.py lists all %things%. Give it the option
`--%option% N`, which lists only the %things% of which there are N or more. It works together with
`--reverse`. Without the option the output stays as it is, with the ones of which 0 are left. N is a
whole number from 1; for anything else the command ends with the usual message of argparse about a
wrong option. Change only command.py and lines.py in %package%.""",
        start={"%package%/command.py": COMMAND_BEFORE, "%package%/lines.py": LINES_BEFORE},
        good={"%package%/command.py": COMMAND_AFTER, "%package%/lines.py": LINES_AFTER},
        imports="from %package%.command import run",
        seen=("two names", 'run([], {"b": 1, "a": 2})', '"a 2\\nb 1"'),
        calls={name: (f"run({words}, {stock})", said) for name, (words, said) in asked.items()},
        wrongs={
            "one-more": (
                "leaves out those of which exactly N are there",
                "%package%/lines.py",
                "stock[name] >= (least or 0)",
                "stock[name] > (least or -1)",
            ),
            "takes-zero": (
                "takes 0 for a good number",
                "number < 1",
                "number < 0",
            ),
            "takes-the-smallest": (
                "takes 1 for a number that is too small",
                "        raise ValueError(text)\n",
                "        return 1\n",
            ),
            "first-lines": (
                "shows the first N lines",
                "%package%/lines.py",
                "    names = [name for name in sorted(stock, reverse=reverse)"
                " if stock[name] >= (least or 0)]\n",
                "    names = sorted(stock, reverse=reverse)[:least]\n",
            ),
            "order-lost": (
                "forgets the other option when a number is given",
                "asked.reverse, asked.%option%",
                "asked.reverse and asked.%option% is None, asked.%option%",
            ),
            "empty-ones-lost": (
                "leaves out what is used up, also without the option",
                "%package%/lines.py",
                "(least or 0)",
                "(least or 1)",
            ),
            "words-too": (
                "takes a word for the number 1",
                "parser.parse_args(words)",
                'parser.parse_args([word.replace("many", "1") for word in words])',
            ),
        },
    )


# ---------- a new state goes into three files ----------

MOVES_BEFORE = '''"""Από ποια κατάσταση σε ποια πάει μια παραγγελία."""

MOVES = {
    "new": ("paid", "cancelled"),
    "paid": ("sent", "cancelled"),
    "sent": ("done",),
    "done": (),
    "cancelled": (),
}


def move(state: str, wanted: str) -> str:
    if wanted not in MOVES[state]:
        raise ValueError(f"{state} -> {wanted}")
    return wanted
'''
WORDS_BEFORE = '''"""Τι διαβάζει ο πελάτης για %feature%."""

WORDS = {
    "new": "νέα",
    "paid": "πληρωμένη",
    "sent": "στον δρόμο",
    "done": "παραδόθηκε",
    "cancelled": "ακυρώθηκε",
}


def line(number: int, state: str) -> str:
    return f"Παραγγελία {number}: {WORDS[state]}"
'''
OPEN_BEFORE = '''"""Ποιες παραγγελίες θέλουν ακόμη δουλειά."""

CLOSED = ("done", "cancelled")


def still_open(orders: dict[int, str]) -> list[int]:
    return sorted(number for number, state in orders.items() if state not in CLOSED)
'''


STATES = ("new", "paid", "sent", "done", "cancelled")


def new_state(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-more-state-greek")
    state, said = draw.one_of(
        "state",
        (("lost", "χάθηκε"), ("returned", "επιστράφηκε"), ("refused", "δεν παραλήφθηκε")),
    )
    after, back = draw.one_of("after", (("sent", "paid"), ("sent", "new"), ("paid", "new")))
    is_closed = draw.number("closed", 0, 1) == 1
    ways = {"sent": '("done",)', "paid": '("sent", "cancelled")'}
    more = {"sent": f'("done", "{state}")', "paid": f'("sent", "cancelled", "{state}")'}
    number = draw.number("number", 100, 900)
    orders = {number: "done", number - 1: state, number + 5: "new", number - 7: "cancelled"}
    orders |= {number + 1: "sent", number + 9: "paid"}
    still = sorted(n for n, now in orders.items() if now not in ("done", "cancelled"))
    good = {
        "%package%/moves.py": MOVES_BEFORE.replace(
            f'    "{after}": {ways[after]},\n', f'    "{after}": {more[after]},\n'
        ).replace("}\n\n\ndef", f'    "{state}": ("{back}",),\n}}\n\n\ndef'),
        "%package%/words.py": WORDS_BEFORE.replace(
            "}\n\n\ndef", f'    "{state}": "{said}",\n}}\n\n\ndef'
        ),
        "%package%/work.py": OPEN_BEFORE.replace(
            '"cancelled")', f'"cancelled", "{state}")' if is_closed else '"cancelled")'
        ),
    }
    if not is_closed:
        del good["%package%/work.py"]
    pairs = [(a, b) for a in STATES for b in (state, "paid")]
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="small_feature",
        words={
            "package": draw.one_of("package", ("orders", "bookshop", "florist")),
            "feature": draw.word("feature"),
            "state": state,
            "said": said,
            "after": after,
            "back": back,
            "work": "δεν θέλει άλλη δουλειά, άρα δεν είναι στη λίστα της `still_open`"
            if is_closed
            else "θέλει ακόμη δουλειά, άρα είναι στη λίστα της `still_open`",
            "files": "τα `moves.py`, `words.py` και `work.py`"
            if is_closed
            else "τα `moves.py` και `words.py`",
        },
        prompt="""Οι παραγγελίες στο `%package%` χρειάζονται μία κατάσταση ακόμη, την `%state%`. Μια
παραγγελία πηγαίνει σε αυτήν μόνο από την `%after%`, και από αυτήν μόνο πίσω στην `%back%`. Ο
πελάτης διαβάζει γι' αυτήν «%said%», στην ίδια μορφή με τις άλλες. Μια τέτοια παραγγελία %work%.
Όλες οι άλλες κινήσεις και τα άλλα κείμενα μένουν όπως είναι. Άλλαξε στο `%package%` μόνο
%files%.""",
        start={
            "%package%/moves.py": MOVES_BEFORE,
            "%package%/words.py": WORDS_BEFORE,
            "%package%/work.py": OPEN_BEFORE,
        },
        good=good,
        imports="from %package%.moves import move\nfrom %package%.words import line\n"
        "from %package%.work import still_open",
        seen=("a new order is paid", 'move("new", "paid")', '"paid"'),
        calls={
            **{
                f"from {a} to {b}": (
                    f'move("{a}", "{b}")',
                    b if (a, b) in ((after, state), ("new", "paid")) else Raised("ValueError"),
                )
                for a, b in pairs
            },
            f"from {state} back": (f'move("{state}", "{back}")', back),
            f"from {state} to done": (f'move("{state}", "done")', Raised("ValueError")),
            f"from {state} to itself": (f'move("{state}", "{state}")', Raised("ValueError")),
            "from paid to sent": ('move("paid", "sent")', "sent"),
            "from sent to done": ('move("sent", "done")', "done"),
            "from new to cancelled": ('move("new", "cancelled")', "cancelled"),
            "from paid to cancelled": ('move("paid", "cancelled")', "cancelled"),
            "a line about the new state": (
                f'line({number}, "{state}")',
                f"Παραγγελία {number}: {said}",
            ),
            "lines about the others": (
                f"[line({number}, state) for state in {STATES}]",
                [
                    f"Παραγγελία {number}: {word}"
                    for word in ("νέα", "πληρωμένη", "στον δρόμο", "παραδόθηκε", "ακυρώθηκε")
                ],
            ),
            "who needs work": (
                f"still_open({orders})",
                [n for n in still if not (is_closed and orders[n] == state)],
            ),
        },
        wrongs={
            "no-way-back": (
                "lets nothing out of the new state",
                '"%state%": ("%back%",)',
                '"%state%": ()',
            ),
            "no-way-in": (
                "lets nothing into the new state",
                f'"{after}": {more[after]}',
                f'"{after}": {ways[after]}',
            ),
            "from-everywhere": (
                "lets a new order into the new state too",
                '"new": ("paid", "cancelled")',
                '"new": ("paid", "cancelled", "%state%")',
            ),
            "way-to-the-end": (
                "lets the new state go on to the end",
                '"%state%": ("%back%",)',
                '"%state%": ("%back%", "done")',
            ),
            "no-word-for-it": (
                "forgets what the customer reads",
                "%package%/words.py",
                '    "%state%": "%said%",\n',
                "",
            ),
            "english-word": (
                "shows the customer the name of the state",
                "%package%/words.py",
                '"%state%": "%said%"',
                '"%state%": "%state%"',
            ),
            "old-word-changed": (
                "changes the text of another state",
                "%package%/words.py",
                '"done": "παραδόθηκε"',
                '"done": "%said%"',
            ),
        },
    )
