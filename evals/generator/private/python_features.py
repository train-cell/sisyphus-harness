"""Private families: a Python function that learns something new."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Raised, code_task

# ---------- an amount is shared out and no cent is lost ----------

SHARE_BEFORE = '''"""Μοιράζει ένα ποσό για %feature%. Όλα τα ποσά είναι σε λεπτά."""


def %name%(cents: int, %weights%: list[int]) -> list[int]:
    return [cents // len(%weights%) for _ in %weights%]
'''
SHARE_AFTER = '''"""Μοιράζει ένα ποσό για %feature%. Όλα τα ποσά είναι σε λεπτά."""


def %name%(cents: int, %weights%: list[int]) -> list[int]:
    whole = sum(%weights%)
    parts = [cents * weight // whole for weight in %weights%]
    lost = [-(cents * weight % whole) for weight in %weights%]
    for place in sorted(range(len(parts)), key=lost.__getitem__)[: cents - sum(parts)]:
        parts[place] += 1
    return parts
'''


def no_cent_is_lost(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "no-cent-is-lost-greek")
    cents = draw.number("cents", 200, 9000)
    a, b, c, d = draw.numbers("weight", 4, 2, 30)

    def right(cents: int, weights: list[int]) -> list[int]:
        whole = sum(weights)
        parts = [cents * weight // whole for weight in weights]
        order = sorted(range(len(weights)), key=lambda at: (-(cents * weights[at] % whole), at))
        for place in order[: cents - sum(parts)]:
            parts[place] += 1
        return parts

    shares = {
        "three equal ones": (100, [1, 1, 1]),
        "three equal ones, two cents left": (101, [1, 1, 1]),
        "one gets much more": (100, [98, 1, 1]),
        "the last one lost most": (10, [3, 3, 5]),
        "the one in the middle lost most": (10, [30, 37, 33]),
        "four of any size": (cents, [a, b, c, d]),
        "four, the other way round": (cents, [d, c, b, a]),
        "one with nothing": (cents, [a, 0, b]),
        "only one": (cents, [a]),
        "it fits": (6 * a, [1, 2, 3]),
        "nothing to share": (0, [a, b]),
        "one cent for three": (1, [a, a, a]),
        "a very large amount": (10**18 + 1, [a, b, c]),
        "another very large amount": (10**17 + 3, [7, 11, 13]),
    }
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("share", "split_amount", "divide")),
            "module": draw.one_of("module", ("rent", "tips", "costs")),
            "weights": draw.one_of("weights", ("weights", "parts_of", "sizes")),
            "feature": draw.word("feature"),
        },
        prompt="""Η `%name%(cents, %weights%)` στο `%module%/share.py` μοιράζει τώρα ένα ποσό σε ίσα
μέρη και χάνει ό,τι δεν μοιράζεται. Κάνε την να μοιράζει ανάλογα με τα βάρη, σε ακέραια λεπτά και με
άθροισμα ακριβώς `cents`. Κάθε μέρος στρογγυλεύεται πρώτα προς τα κάτω. Όσα λεπτά περισσεύουν
πηγαίνουν από ένα στα μέρη που έχασαν το περισσότερο στη στρογγύλευση, και αν δύο έχασαν το ίδιο,
πρώτα σε αυτό που είναι πιο μπροστά στη λίστα. Για παράδειγμα, 10 λεπτά με βάρη `[3, 3, 5]` δίνουν
`[3, 3, 4]`. Τα βάρη είναι ακέραιοι από 0 και πάνω, και ένα τουλάχιστον δεν είναι 0. Πρέπει να
βγαίνει σωστό και για πολύ μεγάλα ποσά. Άλλαξε μόνο το `%module%/share.py`.""",
        start={"%module%/share.py": SHARE_BEFORE},
        good={"%module%/share.py": SHARE_AFTER},
        imports="from %module%.share import %name%",
        seen=("two equal parts", "%name%(10, [1, 1])", "[5, 5]"),
        calls={
            name: (f"%name%({amount}, {weights})", right(amount, weights))
            for name, (amount, weights) in shares.items()
        },
        wrongs={
            "cents-are-lost": (
                "loses what is left after the rounding",
                "        parts[place] += 1\n",
                "        parts[place] += 0\n",
            ),
            "first-ones-get-it": (
                "gives the cents that are left to the first ones",
                "sorted(range(len(parts)), key=lost.__getitem__)",
                "sorted(range(len(parts)))",
            ),
            "all-to-one": (
                "gives everything that is left to one part",
                "    for place in sorted(range(len(parts)), key=lost.__getitem__)"
                "[: cents - sum(parts)]:\n        parts[place] += 1\n",
                "    parts[lost.index(min(lost))] += cents - sum(parts)\n",
            ),
            "last-of-two-alike": (
                "prefers the one further back when two lost the same",
                "sorted(range(len(parts)), key=",
                "sorted(reversed(range(len(parts))), key=",
            ),
            "with-fractions": (
                "calculates with fractions, which are not exact for large amounts",
                "cents * weight // whole for",
                "int(cents * (weight / whole)) for",
            ),
            "rounds-each": (
                "rounds each part to the nearest cent",
                "    for place in sorted(range(len(parts)), key=lost.__getitem__)"
                "[: cents - sum(parts)]:\n        parts[place] += 1\n",
                "    parts = [round(cents * weight / whole) for weight in %weights%]\n"
                "    parts[-1] += min(0, sum(lost))\n",
            ),
            "least-lost-first": (
                "gives the cents to those who lost least",
                "-(cents * weight % whole)",
                "(cents * weight % whole)",
            ),
        },
    )


# ---------- two winners, and then the third place ----------

RANK_BEFORE = '''"""The table of %feature%."""


def %name%(points: dict[str, int]) -> list[tuple[int, str]]:
    names = sorted(points, key=lambda name: -points[name])
    return list(enumerate(names, start=1))
'''
RANK_AFTER = '''"""The table of %feature%."""


def %name%(points: dict[str, int]) -> list[tuple[int, str]]:
    names = sorted(points, key=lambda name: (-points[name], name))
    return [(1 + sum(more > points[name] for more in points.values()), name) for name in names]
'''


def shared_places(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "two-on-the-first-place")
    a, b, c, d, e = sorted(draw.word(f"name{place}", 5) for place in range(5))
    low, middle, high = sorted(draw.numbers("points", 3, 2, 90))
    tables = {
        "two on the first place": {b: high, a: middle, c: high},
        "two on the second place": {d: middle, a: high, c: middle, b: low},
        "three on the first place": {c: high, b: high, a: high, d: low},
        "two pairs": {e: high, d: low, c: high, b: low, a: 1},
        "nobody shares": {a: low, b: high, c: middle},
        "all share": {c: low, a: low, b: low},
        "no points and less": {a: 0, b: -low, c: 0, d: -high},
        "one name": {c: middle},
        "nobody": {},
    }

    def right(points: dict[str, int]) -> list[tuple[int, str]]:
        return sorted(
            (1 + sum(other > own for other in points.values()), name)
            for name, own in points.items()
        )

    example = tables["two on the first place"]
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("ranking", "places", "standings")),
            "module": draw.one_of("module", ("league", "quiz", "regatta")),
            "feature": draw.word("feature"),
            "points": example,
            "right": right(example),
        },
        prompt="""`%name%(points)` in %module%/table.py returns the places and names of a contest,
with the most points first. Names with the same points get different places so far. Let them share a
place, and let the next one get the place that it would have without sharing: after two on place 1
comes place 3. Names on the same place stand in the order of the alphabet. So `%points%` gives
`%right%`. Points can also be zero or below. Change %module%/table.py only.""",
        start={"%module%/table.py": RANK_BEFORE},
        good={"%module%/table.py": RANK_AFTER},
        imports="from %module%.table import %name%",
        seen=("two names", '%name%({"a": 1, "b": 2})', '[(1, "b"), (2, "a")]'),
        calls={name: (f"%name%({points})", right(points)) for name, points in tables.items()},
        wrongs={
            "no-place-is-left-out": (
                "gives place 2 after two on place 1",
                "for more in points.values())",
                "for more in set(points.values()))",
            ),
            "last-place-of-them": (
                "gives those who share a place the last one of it",
                "1 + sum(more > points[name]",
                "sum(more >= points[name]",
            ),
            "order-of-the-dict": (
                "leaves names on one place in the order in which they came",
                "(-points[name], name)",
                "-points[name]",
            ),
            "end-of-the-alphabet": (
                "turns the alphabet around on one place",
                "names = sorted(points, key=lambda name: (-points[name], name))",
                "names = sorted(points, key=lambda name: (points[name], name), reverse=True)",
            ),
            "fewest-first": (
                "puts the one with the fewest points first",
                "sum(more > points[name] for",
                "sum(more < points[name] for",
            ),
            "from-zero": ("counts the places from zero", "(1 + sum(", "(0 + sum("),
            "zero-has-no-place": (
                "leaves out who has no points",
                "for name in names]",
                "for name in names if points[name] > 0]",
            ),
        },
    )


# ---------- a table with sums on two sides ----------

PIVOT_BEFORE = '''"""What %feature% has sold, as rows of (%row%, %column%, amount)."""


def %name%(sales: list[tuple[str, str, int]]) -> list[list[object]]:
    return [["%row%", "%column%", "amount"], *map(list, sales)]
'''
PIVOT_AFTER = '''"""What %feature% has sold, as rows of (%row%, %column%, amount)."""


def %name%(sales: list[tuple[str, str, int]]) -> list[list[object]]:
    columns = sorted({column for _, column, _ in sales})
    rows = list(dict.fromkeys(row for row, _, _ in sales))
    cells = dict.fromkeys(((row, column) for row in rows for column in columns), 0)
    for row, column, amount in sales:
        cells[row, column] += amount
    table: list[list[object]] = [["%row%", *columns, "all"]]
    for row in rows:
        amounts = [cells[row, column] for column in columns]
        table.append([row, *amounts, sum(amounts)])
    sums = [sum(cells[row, column] for row in rows) for column in columns]
    return [*table, ["all", *sums, sum(sums)]]
'''


def sums_on_two_sides(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "sums-on-two-sides")
    row, column = draw.one_of("names", (("shop", "month"), ("driver", "day"), ("team", "week")))
    a, b, c = sorted((draw.word(f"row{place}", 4) for place in range(3)), reverse=True)
    x, y, z = sorted(draw.word(f"column{place}", 3) for place in range(3))
    n = draw.numbers("amount", 6, 2, 80)
    lists = {
        "every cell once": [(a, x, n[0]), (a, y, n[1]), (b, x, n[2]), (b, y, n[3])],
        "a cell twice": [(a, x, n[0]), (b, x, n[1]), (a, x, n[2])],
        "empty cells": [(a, z, n[0]), (b, x, n[1]), (c, y, n[2])],
        "columns in another order": [(a, z, n[3]), (a, x, n[4]), (a, y, n[5])],
        "rows in another order": [(b, x, n[1]), (c, x, n[2]), (a, x, n[3]), (c, y, n[4])],
        "something given back": [(a, x, n[0]), (a, x, -n[0]), (b, y, -n[1])],
        "one sale": [(c, z, n[5])],
        "no sales": [],
    }

    def right(sales: list[tuple[str, str, int]]) -> list[list[object]]:
        columns, rows = sorted({sale[1] for sale in sales}), [*dict.fromkeys(s[0] for s in sales)]

        def cell(names: list[str], under: list[str]) -> int:
            return sum(sale[2] for sale in sales if sale[0] in names and sale[1] in under)

        lines = [
            [title, *(cell(names, [one]) for one in columns), cell(names, columns)]
            for title, names in [*((one, [one]) for one in rows), ("all", rows)]
        ]
        return [[row, *columns, "all"], *lines]

    example = lists["a cell twice"]
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("table_of", "summary", "crosstab")),
            "module": draw.one_of("module", ("sales", "tours", "shifts")),
            "feature": draw.word("feature"),
            "row": row,
            "column": column,
            "sales": example,
            "right": right(example),
        },
        prompt="""`%name%(sales)` in %module%/table.py only lists its rows so far. Let it return a
table, as a list of rows, with one row for each %row% and one column for each %column%:
- The first row holds "%row%", then every %column% in the order of the alphabet, then "all".
- Then comes one row for each %row%, in the order in which they first occur in `sales`: its name,
the sum of its amounts under each %column%, and the sum of the whole row. Where there is no sale
stands 0.
- The last row holds "all", the sum of each column and the sum of everything.

So `%sales%` gives `%right%`. Without sales only the first and the last row are left. Change
%module%/table.py only, and add no packages.""",
        start={"%module%/table.py": PIVOT_BEFORE},
        good={"%module%/table.py": PIVOT_AFTER},
        imports="from %module%.table import %name%",
        seen=("the name of the first column", '%name%([("a", "b", 1)])[0][0]', '"%row%"'),
        calls={name: (f"%name%({sales})", right(sales)) for name, sales in lists.items()},
        wrongs={
            "last-sale-only": (
                "keeps only the last amount of a cell",
                "cells[row, column] += amount",
                "cells[row, column] = amount",
            ),
            "columns-as-they-come": (
                "leaves the columns in the order in which they occur",
                "sorted({column for _, column, _ in sales})",
                "list(dict.fromkeys(column for _, column, _ in sales))",
            ),
            "rows-in-the-alphabet": (
                "sorts the rows",
                "list(dict.fromkeys(row for row, _, _ in sales))",
                "sorted({row for row, _, _ in sales})",
            ),
            "nothing-in-empty-cells": (
                "leaves an empty cell without a zero",
                "amounts = [cells[row, column] for column in columns]\n"
                "        table.append([row, *amounts, sum(amounts)])",
                "amounts = [cells[row, column] for column in columns]\n"
                "        table.append([row, *(n or None for n in amounts), sum(amounts)])",
            ),
            "no-sum-of-a-row": (
                "leaves out the sum of a row",
                "[row, *amounts, sum(amounts)]",
                "[row, *amounts]",
            ),
            "everything-twice": (
                "adds the sums of the rows to the sum of everything",
                "sum(sums)]]",
                "sum(sums) * 2]]",
            ),
            "zero-rows-go": (
                "leaves out a row whose sum is zero",
                "        table.append([row, *amounts, sum(amounts)])",
                "        if sum(amounts):\n            table.append([row, *amounts, sum(amounts)])",
            ),
        },
    )


# ---------- names in a text are filled in ----------

LETTER_BEFORE = '''"""The letters of %feature%."""


def %name%(text: str, values: dict[str, object]) -> str:
    for name, value in values.items():
        text = text.replace("{" + name + "}", str(value))
    return text
'''
LETTER_AFTER = '''"""The letters of %feature%."""

import re

PART = re.compile(r"{{|}}|{(\\w+)}")


def %name%(text: str, values: dict[str, object]) -> str:
    def filled(found: re.Match[str]) -> str:
        return found[0][:1] if found[1] is None else str(values[found[1]])

    return PART.sub(filled, text)
'''


def names_filled_in(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "names-filled-into-a-letter")
    a, b = draw.some_of("name", 2, ("guest", "town", "room", "day", "price"))
    word, other, number = draw.word("word", 4), draw.word("other", 5), draw.number("n", 2, 90)
    values = {a: word, b: number}
    texts: dict[str, tuple[str, dict[str, object], object]] = {
        "two names": (f"Dear {{{a}}}, {{{b}}}!", values, f"Dear {word}, {number}!"),
        "a name twice": (f"{{{a}}}{{{a}}}", values, word * 2),
        "a value that looks like a name": (
            f"{{{a}}} {{{b}}}",
            {a: f"{{{b}}}", b: other},
            f"{{{b}}} {other}",
        ),
        "the other way round": (
            f"{{{a}}} {{{b}}}",
            {b: f"{{{a}}}", a: other},
            f"{other} {{{a}}}",
        ),
        "two brackets on each side": (f"{{{{{a}}}}}", values, f"{{{a}}}"),
        "brackets around a name": (f"{{{{{{{a}}}}}}}", values, f"{{{word}}}"),
        "a value with two brackets": (f"{{{a}}}", {a: "{{x}}"}, "{{x}}"),
        "an unknown name": (f"{{{a}}} {{nobody}}", values, Raised("KeyError")),
        "an unknown name in two brackets": ("{{nobody}}", values, "{nobody}"),
        "an empty value and a zero": (f"[{{{a}}}{{{b}}}]", {a: "", b: 0}, "[0]"),
        "a value that is not needed": (f"{{{b}}}", values, f"{number}"),
        "no names": (f"{word} {other}", {}, f"{word} {other}"),
        "a backslash in a value": (f"{{{a}}}", {a: "\\1"}, "\\1"),
        "nothing": ("", values, ""),
    }
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="small_feature",
        words={
            "module": draw.one_of("module", ("letters", "cards", "invites")),
            "feature": draw.word("feature"),
            "a": a,
            "name": draw.one_of("fill", ("write_letter", "fill_in", "render")),
        },
        prompt="""`%name%(text, values)` in %module%/letter.py puts a value in the place of each
name in brackets, such as `{%a%}`. Improve it in three points:
- A value goes into the text exactly as it is. When it holds something like `{%a%}` itself, that is
not filled in once more, whatever the order of the values is.
- `{{` stands for one `{` and `}}` for one `}`, so `{{%a%}}` becomes `{%a%}` and is no name.
- A name that has no value raises a `KeyError`. Values that the text does not need do no harm.

A name is made of letters, digits and `_`. Every value is written with `str`, also 0 and an empty
text. The texts have no single brackets that belong to nothing. Change %module%/letter.py only.""",
        start={"%module%/letter.py": LETTER_BEFORE},
        good={"%module%/letter.py": LETTER_AFTER},
        imports="from %module%.letter import %name%",
        seen=("one name", '%name%("Hi {a}", {"a": "b"})', '"Hi b"'),
        calls={
            name: (f"%name%({text!r}, {given})", right)
            for name, (text, given, right) in texts.items()
        },
        wrongs={
            "filled-again": (
                "fills the values in once more",
                "    return PART.sub(filled, text)\n",
                "    return PART.sub(filled, PART.sub(filled, text))\n",
            ),
            "unknown-stays": (
                "leaves an unknown name in the text",
                "str(values[found[1]])",
                "str(values.get(found[1], found[0]))",
            ),
            "brackets-stay": (
                "leaves the two brackets in the text",
                "found[0][:1] if found[1] is None",
                "found[0] if found[1] is None",
            ),
            "brackets-go": (
                "loses the two brackets",
                "found[0][:1] if found[1] is None",
                '"" if found[1] is None',
            ),
            "one-kind-of-brackets": (
                "leaves two closing brackets in the text",
                'r"{{|}}|{(\\w+)}"',
                'r"{{|{(\\w+)}"',
            ),
            "zero-is-nothing": (
                "writes nothing for a zero",
                "str(values[found[1]])",
                'str(values[found[1]] or "")',
            ),
            "one-letter-names": (
                "knows only names in small letters of one kind",
                "(\\w+)",
                f"({a})",
            ),
        },
    )


# ---------- the last rule that fits decides ----------

RULES_BEFORE = '''"""Which files %feature% leaves out."""

from fnmatch import fnmatchcase


def %name%(path: str, rules: list[str]) -> bool:
    return any(fnmatchcase(path, rule) for rule in rules)
'''
RULES_AFTER = '''"""Which files %feature% leaves out."""

from fnmatch import fnmatchcase


def %name%(path: str, rules: list[str]) -> bool:
    is_out = False
    for rule in rules:
        if not rule.startswith("#"):
            pattern = rule.removeprefix("!")
            subject = path if "/" in pattern else path.split("/")[-1]
            if fnmatchcase(subject, pattern):
                is_out = pattern == rule
    return is_out
'''


def last_rule_decides(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "last-rule-that-fits")
    a, b, folder = draw.word("a", 4), draw.word("b", 5), draw.word("folder", 5)
    end = draw.one_of("end", ("log", "tmp", "bak"))
    calls = {
        "a file of this kind": (f"{a}.{end}", [f"*.{end}"], True),
        "another kind": (f"{a}.txt", [f"*.{end}"], False),
        "an exception after it": (f"{a}.{end}", [f"*.{end}", f"!{a}.{end}"], False),
        "an exception before it": (f"{a}.{end}", [f"!{a}.{end}", f"*.{end}"], True),
        "an exception of another file": (f"{b}.{end}", [f"*.{end}", f"!{a}.{end}"], True),
        "out, in and out again": (
            f"{a}.{end}",
            [f"*.{end}", f"!{a}.*", f"{a[:2]}*.{end}"],
            True,
        ),
        "a name in a folder": (f"{folder}/{b}/{a}.{end}", [f"{a}.*"], True),
        "a folder is no name": (f"{folder}/{a}.txt", [folder], False),
        "a rule with a folder": (f"{folder}/{a}.{end}", [f"{folder}/*.{end}"], True),
        "a rule with another folder": (f"{b}/{a}.{end}", [f"{folder}/*.{end}"], False),
        "a rule with a folder, deeper": (f"{b}/{folder}/{a}", [f"{folder}/{a}"], False),
        "an exception with a folder": (
            f"{folder}/{a}.{end}",
            [f"*.{end}", f"!{folder}/*"],
            False,
        ),
        "a remark": (f"#{a}", [f"#{a}"], False),
        "an empty rule": (a, [f"{a}*", ""], True),
        "large letters": (f"{a}.{end.upper()}", [f"*.{end}"], False),
        "no rules": (a, [], False),
    }
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("is_ignored", "is_left_out", "skips")),
            "module": draw.one_of("module", ("backup", "upload", "mirror")),
            "feature": draw.word("feature"),
            "end": end,
            "folder": folder,
        },
        prompt="""`%name%(path, rules)` in %module%/rules.py tells whether a file is left out,
because one of the rules fits it. Each rule is a pattern for `fnmatchcase`. Add this:
- A rule that begins with `!` brings a file back that an earlier rule has left out. The last rule
that fits decides, so a later rule can leave it out again.
- A rule with a `/` in it is compared with the whole path, as today. A rule without one is compared
only with the name of the file, whatever folder it is in: `*.%end%` leaves out `%folder%/a.%end%`,
and `%folder%` alone fits only a file with that name.
- An empty rule and a rule that begins with `#` mean nothing.

A file that no rule fits is not left out. Change %module%/rules.py only.""",
        start={"%module%/rules.py": RULES_BEFORE},
        good={"%module%/rules.py": RULES_AFTER},
        imports="from %module%.rules import %name%",
        seen=("one rule", '%name%("a.txt", ["*.txt"])', "True"),
        calls={
            name: (f"%name%({path!r}, {rules})", right)
            for name, (path, rules, right) in calls.items()
        },
        wrongs={
            "exception-always-wins": (
                "brings a file back even when a later rule leaves it out",
                "                is_out = pattern == rule\n",
                "                is_out = pattern == rule\n"
                "                if not is_out:\n                    return False\n",
            ),
            "first-rule-decides": (
                "lets the first rule that fits decide",
                "                is_out = pattern == rule\n",
                "                return pattern == rule\n",
            ),
            "whole-path-always": (
                "compares every rule with the whole path",
                'path if "/" in pattern else path.split("/")[-1]',
                "path",
            ),
            "name-always": (
                "compares every rule with the name only",
                'path if "/" in pattern else path.split("/")[-1]',
                'path.split("/")[-1]',
            ),
            "remarks-count": (
                "takes a remark for a rule",
                'not rule.startswith("#")',
                'rule != "#"',
            ),
            "folders-count": (
                "leaves out what is in a folder with that name",
                "if fnmatchcase(subject, pattern):",
                'if fnmatchcase(subject, pattern) or pattern in path.split("/"):',
            ),
            "any-letters": (
                "takes large and small letters for the same",
                "fnmatchcase(subject, pattern)",
                "fnmatchcase(subject.lower(), pattern.lower())",
            ),
        },
    )
