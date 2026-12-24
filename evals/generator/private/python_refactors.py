"""Python code that gets another form and does the same as before."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Raised, code_task, must_call

# ---------- one rule in two files moves into a third one ----------

LOAD_BEFORE = '''"""Reads the list of %things% for %feature%."""


def load(lines: list[str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for line in lines:
        name, _, count = line.rpartition(";")
%rule_in_load%
        counts[key] = counts.get(key, 0) + int(count)
    return counts
'''
LOAD_AFTER = '''"""Reads the list of %things% for %feature%."""

from %package%.names import %helper%


def load(lines: list[str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for line in lines:
        name, _, count = line.rpartition(";")
        key = %helper%(name)
        counts[key] = counts.get(key, 0) + int(count)
    return counts
'''
FIND_BEFORE = '''"""Answers how many there are."""


def how_many(counts: dict[str, int], wanted: str) -> int:
%rule_in_find%
    return counts.get(key, 0)
'''
FIND_AFTER = '''"""Answers how many there are."""

from %package%.names import %helper%


def how_many(counts: dict[str, int], wanted: str) -> int:
    return counts.get(%helper%(wanted), 0)
'''
NAMES = '''"""How the names of %things% are written."""


def %helper%(name: str) -> str:
%rule%
'''
# The rule as an expression of `it`, and what it makes of a text.
RULES = (
    ('" ".join({it}.split()).lower()', lambda text: " ".join(text.split()).lower()),
    ('{it}.strip().lower().replace("_", "-")', lambda text: text.strip().lower().replace("_", "-")),
    ('{it}.strip().upper().removesuffix(".")', lambda text: text.strip().upper().removesuffix(".")),
)


def shared_rule(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-rule-for-two-files")
    things = draw.one_of("things", ("tools", "seeds", "cables", "paints"))
    package = draw.one_of("package", ("store", "depot", "shed"))
    helper = draw.one_of("helper", ("tidy", "plain_name", "same_name", "key_of"))
    rule, made = draw.one_of("rule", RULES)
    one, two = draw.word("one", 4), draw.word("two", 5)
    count, more = draw.number("count", 3, 40), draw.number("more", 41, 90)
    names = [f"  {one.capitalize()}_{two}. ", f"{one}_{two.upper()}.", f"{one}   {two}", f"{two}-"]
    lines = [f"{name};{count + place}" for place, name in enumerate(names)]
    counts: dict[str, int] = {}
    for place, name in enumerate(names):
        counts[made(name)] = counts.get(made(name), 0) + count + place
    asked = {name: counts.get(made(name), 0) for name in [*names, f"\t{two.upper()}- ", "nobody"]}
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="refactor",
        words={
            "rule_in_load": f"        key = {rule.format(it='name')}",
            "rule_in_find": f"    key = {rule.format(it='wanted')}",
            "rule": f"    return {rule.format(it='name')}",
            "feature": draw.word("feature"),
            "things": things,
            "package": package,
            "helper": helper,
        },
        prompt="""`load` in %package%/load.py and `how_many` in %package%/find.py both bring a name
of the %things% into the same form, each with a line of its own. Put this rule into one new function
`%helper%(name)` in a new file %package%/names.py, and let both of them call it. What `load` and
`how_many` return stays exactly as it is, for every name. Change only %package%/load.py and
%package%/find.py, and add only %package%/names.py.""",
        start={"%package%/load.py": LOAD_BEFORE, "%package%/find.py": FIND_BEFORE},
        good={
            "%package%/load.py": LOAD_AFTER,
            "%package%/find.py": FIND_AFTER,
            "%package%/names.py": NAMES,
        },
        structure=must_call(
            ("%package%/load.py", "load", "%helper%"),
            ("%package%/find.py", "how_many", "%helper%"),
        ),
        imports="from %package%.find import how_many\nfrom %package%.load import load",
        seen=("one name", 'how_many(load(["saw;4"]), "nothing")', "0"),
        helpers="def helper(name):\n    from %package%.names import %helper%\n\n"
        "    return %helper%(name)\n",
        calls={
            "four lines": (f"load({lines})", counts),
            **{
                f"how many of {name!r}": (f"how_many(load({lines}), {name!r})", count)
                for name, count in asked.items()
            },
            "the same name twice": (
                f"load({[f'{one};{more}', f'{one} ;{count}']})",
                {made(one): more + count},
            ),
            "a separator in the name": (f"load({[f'{one};b;2']})", {made(f"{one};b"): 2}),
            "no lines": ("load([])", {}),
            "a name in the new function": (f"helper({names[0]!r})", made(names[0])),
        },
        uncalled=("only-one-uses-it", "rule-stays"),
        wrongs={
            "only-one-uses-it": (
                "leaves the rule in the second file",
                "%package%/find.py",
                "    return counts.get(%helper%(wanted), 0)",
                "%rule_in_find%\n    return counts.get(key, 0)",
            ),
            "rule-stays": (
                "adds the new file and leaves the first one as it was",
                "        key = %helper%(name)",
                "%rule_in_load%",
            ),
            "rule-forgotten": (
                "loses the rule on the way",
                "%package%/names.py",
                "%rule%",
                "    return name.strip()",
            ),
            "as-typed": (
                "looks for the name as it was typed",
                "%package%/find.py",
                "counts.get(%helper%(wanted), 0)",
                "counts.get(wanted, 0)",
            ),
            "last-count": (
                "keeps only the last count of a name",
                "counts.get(key, 0) + int(count)",
                "int(count)",
            ),
            "first-separator": (
                "cuts the line at the first separator",
                "line.rpartition",
                "line.partition",
            ),
            "none-for-unknown": (
                "returns nothing for a name that is not there",
                "%package%/find.py",
                "%helper%(wanted), 0)",
                "%helper%(wanted))",
            ),
        },
    )


# ---------- three functions that differ in one step become one ----------

READERS_BEFORE = '''"""Διαβάζει τις γραμμές ενός αρχείου για %feature%."""


def read_numbers(text: str) -> list[int]:
    found = []
    for line in text.splitlines():
        line = line.split("%mark%")[0].strip()
        if line:
            found.append(int(line))
    return found


def read_names(text: str) -> list[str]:
    found = []
    for line in text.splitlines():
        line = line.split("%mark%")[0].strip()
        if line:
            found.append(line.title())
    return found


def read_pairs(text: str) -> list[list[str]]:
    found = []
    for line in text.splitlines():
        line = line.split("%mark%")[0].strip()
        if line:
            found.append(line.split("%sign%"))
    return found
'''
READERS_AFTER = '''"""Διαβάζει τις γραμμές ενός αρχείου για %feature%."""

from collections.abc import Callable


def %helper%[T](text: str, make: Callable[[str], T]) -> list[T]:
    found = []
    for line in text.splitlines():
        line = line.split("%mark%")[0].strip()
        if line:
            found.append(make(line))
    return found


def read_numbers(text: str) -> list[int]:
    return %helper%(text, int)


def read_names(text: str) -> list[str]:
    return %helper%(text, str.title)


def read_pairs(text: str) -> list[list[str]]:
    return %helper%(text, lambda line: line.split("%sign%"))
'''


def one_for_three(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-loop-for-three-greek")
    mark, sign = draw.one_of("mark", ("#", ";", "//")), draw.one_of("sign", (",", ":", "="))
    a, b = draw.word("a", 5), draw.word("b", 4)
    n, m = draw.number("n", 2, 80), draw.number("m", 100, 400)
    file = f"{draw.one_of('folder', ('intake', 'input', 'lists'))}/readers.py"
    texts: dict[str, tuple[str, str, object]] = {
        "numbers": ("read_numbers", f"{n}\n  {m} {mark} {a}\n\n-7", [n, m, -7]),
        "numbers, nothing but a remark": ("read_numbers", f"{mark} {n}\n   \n", []),
        "a word among numbers": ("read_numbers", f"{n}\n{a}", Raised("ValueError")),
        "names": (
            "read_names",
            f"{a} {b.upper()}\n {b}{mark}{a}\n",
            [f"{a} {b}".title(), b.title()],
        ),
        "names, two remarks": ("read_names", f"{a} {mark} x {mark} y", [a.title()]),
        "no names": ("read_names", "", []),
        "pairs": ("read_pairs", f"{a}{sign}{n}\n{b}{sign} {m}  ", [[a, str(n)], [b, f" {m}"]]),
        "pairs of one and of three": (
            "read_pairs",
            f"{a}\n{a}{sign}{b}{sign}{n}{mark}{sign}",
            [[a], [a, b, str(n)]],
        ),
    }
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="refactor",
        words={
            "file": file,
            "module": file.removesuffix(".py").replace("/", "."),
            "feature": draw.word("feature"),
            "helper": draw.one_of("helper", ("read_lines", "read_each", "lines_as")),
            "mark": mark,
            "sign": sign,
        },
        prompt="""Στο `%file%` οι `read_numbers`, `read_names` και `read_pairs` έχουν τον ίδιο βρόχο
και διαφέρουν μόνο σε αυτό που κάνουν με κάθε γραμμή. Γράψε τον βρόχο μία φορά, στη νέα συνάρτηση
`%helper%(text, make)`, όπου `make` είναι η συνάρτηση που παίρνει μια καθαρή γραμμή και επιστρέφει
αυτό που μπαίνει στη λίστα. Οι τρεις συναρτήσεις να την καλούν. Ό,τι επιστρέφουν και τα σφάλματά
τους μένουν ακριβώς όπως τώρα. Άλλαξε μόνο το `%file%`.""",
        start={"%file%": READERS_BEFORE},
        good={"%file%": READERS_AFTER},
        structure=must_call(
            ("%file%", "read_numbers", "%helper%"),
            ("%file%", "read_names", "%helper%"),
            ("%file%", "read_pairs", "%helper%"),
        ),
        imports="from %module% import read_names, read_numbers, read_pairs",
        seen=("two numbers", 'read_numbers("1\\n2")', "[1, 2]"),
        helpers="def longer(text):\n    from %module% import %helper%\n\n"
        "    return %helper%(text, lambda line: line + line)\n",
        calls={
            **{name: (f"{call}({text!r})", result) for name, (call, text, result) in texts.items()},
            "another way to make something": (
                f"longer({f'{a} {mark} {b}{chr(10)}{b}'!r})",
                [a + a, b + b],
            ),
        },
        uncalled=("one-stays-behind",),
        wrongs={
            "one-stays-behind": (
                "leaves the loop in one of the three",
                "    return %helper%(text, int)\n",
                '    lines = [line.split("%mark%")[0].strip() for line in text.splitlines()]\n'
                "    return [int(line) for line in lines if line]\n",
            ),
            "remarks-stay": (
                "takes the remarks for a part of the line",
                'line.split("%mark%")[0].strip()',
                "line.strip()",
            ),
            "spaces-stay": ("leaves the spaces around a line", "[0].strip()", "[0]"),
            "empty-lines-count": (
                "gives an empty line to the function too",
                "        if line:\n",
                "        if line is not None:\n",
            ),
            "first-letter-only": (
                "writes only the first letter of a name large",
                "str.title",
                "str.capitalize",
            ),
            "two-parts-only": (
                "cuts a line into two parts at the most",
                'line.split("%sign%"))',
                'line.split("%sign%", 1))',
            ),
            "last-remark": (
                "cuts at the last sign of a remark",
                'line.split("%mark%")[0]',
                'line.rsplit("%mark%", 1)[0]',
            ),
        },
    )
