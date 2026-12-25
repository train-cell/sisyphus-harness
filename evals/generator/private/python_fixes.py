"""Private families: a fault in one Python function that works on numbers, times or texts."""

from __future__ import annotations

from calendar import monthrange

from harness_eval.drafts import Draft
from kit import Draw, code_task

# ---------- the step of a table that counts ----------

STEPS = '''"""Τα βήματα του τιμοκαταλόγου για %feature%."""


def %name%(steps: list[tuple[int, int]], grams: int) -> int | None:
    price = None
    for start, cost in sorted(steps):
        if start <= grams:
            price = cost
    return price
'''


def step_lookup(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "step-lookup-greek")
    first, second, third = sorted(draw.numbers("start", 3, 2, 90))
    low, middle, high = draw.numbers("cost", 3, 100, 900)
    steps = [(second * 10, low), (third * 10, high), (first * 10, middle)]
    example = second * 10 + draw.number("more", 1, 9)

    def right(grams: int, table: list[tuple[int, int]] = steps) -> int | None:
        begun = [pair for pair in table if pair[0] <= grams]
        return max(begun)[1] if begun else None

    places = {
        "in the second step": example,
        "where the first step starts": first * 10,
        "one before the first step": first * 10 - 1,
        "where the second step starts": second * 10,
        "one before the second step": second * 10 - 1,
        "where the third step starts": third * 10,
        "one before the third step": third * 10 - 1,
        "far behind the last step": 5000,
        "nothing": 0,
    }
    falling = [(10, 900), (20, 500), (30, 100)]
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("price_for", "find_price", "cost_of")),
            "module": draw.one_of("module", ("tariff", "postage", "freight")),
            "feature": draw.word("feature"),
            "steps": steps,
            "example": example,
            "right": right(example),
            "low": second * 10,
        },
        prompt="""Η `%name%` στο `%module%/steps.py` βρίσκει την τιμή για ένα βάρος. Κάθε ζεύγος
του `steps` λέει από πόσα γραμμάρια ισχύει μια τιμή και ποια είναι η τιμή, και τα ζεύγη έρχονται με
οποιαδήποτε σειρά. Ισχύει το ζεύγος με το μεγαλύτερο όριο που δεν ξεπερνά το βάρος, και η τιμή του
μπορεί να είναι και μικρότερη από των άλλων. Κάτω από το πρώτο όριο το αποτέλεσμα είναι `None`. Για
παράδειγμα, το `%name%(%steps%, %example%)` επιστρέφει `%right%`, γιατί ισχύει το όριο %low%. Τώρα
μερικά αποτελέσματα είναι λάθος. Διόρθωσε μόνο το `%module%/steps.py` και κράτα την υπογραφή.""",
        good={"%module%/steps.py": STEPS},
        imports="from %module%.steps import %name%",
        seen=("one step", "%name%([(0, 250)], 40)", "250"),
        calls={
            **{name: (f"%name%(%steps%, {grams})", right(grams)) for name, grams in places.items()},
            "prices that fall": (f"%name%({falling}, 25)", right(25, falling)),
            "no steps": ("%name%([], 25)", None),
        },
        plant=("later", "as-given", "first-one", "dearest"),
        wrongs={
            "later": ("lets a step begin one gram later", "start <= grams", "start < grams"),
            "as-given": ("trusts the order of the list", "sorted(steps)", "steps"),
            "first-one": (
                "stops at the first step that fits",
                "            price = cost\n",
                "            price = cost\n            break\n",
            ),
            "dearest": (
                "takes the highest price",
                "price = cost",
                "price = max(cost, price or 0)",
            ),
            "zero": ("says 0 where no step counts", "    price = None\n", "    price = 0\n"),
            "by-price": (
                "looks at the steps in the order of their prices",
                "sorted(steps)",
                "sorted(steps, key=lambda step: step[1])",
            ),
            "next-step": ("begins a step too early", "start <= grams", "start <= grams + 1"),
            "sum": ("adds the steps up", "price = cost", "price = (price or 0) + cost"),
        },
    )


# ---------- hours that go over midnight ----------

HOURS = '''"""Πότε είναι ανοιχτά στο %place%. Τα λεπτά μετρούν από τα μεσάνυχτα."""


def %name%(opens: int, closes: int, minute: int) -> bool:
    if opens <= closes:
        return opens <= minute < closes
    return minute >= opens or minute < closes
'''


def over_midnight(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "open-over-midnight-greek")
    evening, night = draw.number("evening", 18, 22) * 60, draw.number("night", 1, 5) * 60
    morning, noon = draw.number("morning", 6, 9) * 60, draw.number("noon", 12, 16) * 60
    late = evening + draw.number("late", 5, 55)

    def right(opens: int, closes: int, minute: int) -> bool:
        length = (closes - opens) % 1440
        return (minute - opens) % 1440 < length

    spans = {
        "from evening to night": (evening, night),
        "from morning to noon": (morning, noon),
        "from morning to midnight": (morning, 0),
        "from midnight to morning": (0, morning),
        "from noon to the same minute": (noon, noon),
        "from midnight to midnight": (0, 0),
        "all but one minute": (noon, noon - 1),
    }
    moments = {
        "the last minute of a day, open over night": (evening, night, 1439),
        "the first minute of a day, open over night": (evening, night, 0),
        "the minute of closing, over night": (evening, night, night),
        "a minute before closing, over night": (evening, night, night - 1),
        "the minute of closing, by day": (morning, noon, noon),
        "the minute of opening, by day": (morning, noon, morning),
        "the minute of opening, over night": (evening, night, evening),
        "a minute before opening, over night": (evening, night, evening - 1),
    }
    sweep = range(0, 1440, 15)
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("is_open", "open_at", "is_open_at")),
            "module": draw.one_of("module", ("shop", "kiosk", "harbour", "museum")),
            "place": draw.word("place"),
            "evening": evening,
            "night": night,
            "late": late,
        },
        prompt="""Η `%name%` στο `%module%/hours.py` λέει αν είναι ανοιχτά σε ένα λεπτό της ημέρας,
από 0 έως 1439. Ανοίγουν στο λεπτό `opens` και κλείνουν στο `closes`: στο πρώτο είναι ήδη ανοιχτά,
στο δεύτερο έχουν ήδη κλείσει. Όταν το `closes` είναι μικρότερο από το `opens`, κλείνουν μετά τα
μεσάνυχτα, και όταν είναι ίσα, δεν ανοίγουν καθόλου. Για παράδειγμα, το `%name%(%evening%, %night%,
%late%)` είναι `True`. Μερικές απαντήσεις είναι τώρα λάθος. Διόρθωσε μόνο το `%module%/hours.py`.
""",
        good={"%module%/hours.py": HOURS},
        imports="from %module%.hours import %name%",
        seen=("in the middle of the day", "%name%(600, 900, 700)", "True"),
        helpers=f"def open_minutes(opens, closes):\n"
        f"    return [minute for minute in {sweep!r} if %name%(opens, closes, minute)]\n",
        calls={
            **{
                name: (
                    f"open_minutes({opens}, {closes})",
                    [minute for minute in sweep if right(opens, closes, minute)],
                )
                for name, (opens, closes) in spans.items()
            },
            **{name: (f"%name%{moment}", right(*moment)) for name, moment in moments.items()},
        },
        plant=("day-only", "both-needed", "closing-counts", "opening-lost"),
        wrongs={
            "day-only": (
                "knows no closing after midnight",
                "return minute >= opens or minute < closes",
                "return opens <= minute < closes",
            ),
            "both-needed": (
                "asks for both halves of the night at once",
                "minute >= opens or minute < closes",
                "minute >= opens and minute < closes",
            ),
            "closing-counts": (
                "is still open in the minute of closing",
                "or minute < closes",
                "or minute <= closes",
            ),
            "opening-lost": (
                "is still closed in the minute of opening",
                "return minute >= opens or",
                "return minute > opens or",
            ),
            "always-when-equal": (
                "is open all day when both minutes are the same",
                "if opens <= closes",
                "if opens < closes",
            ),
            "until-midnight": (
                "closes at midnight at the latest",
                "minute >= opens or minute < closes",
                "minute >= opens",
            ),
            "one-minute-more": (
                "closes one minute late by day",
                "opens <= minute < closes",
                "opens <= minute <= closes",
            ),
        },
    )


# ---------- months are added to a day that the new month may not have ----------

MONTHS = '''"""The days on which %feature% is paid again."""

from calendar import monthrange


def %name%(year: int, month: int, day: int, months: int) -> tuple[int, int, int]:
    year, place = divmod(year * 12 + month - 1 + months, 12)
    last = monthrange(year, place + 1)[1]
    return year, place + 1, min(day, last)
'''


def months_later(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "months-after-a-day")
    year, day = draw.number("year", 2021, 2060), draw.number("day", 2, 28)
    more = draw.number("more", 2, 10)

    def right(year: int, month: int, day: int, months: int) -> tuple[int, int, int]:
        year, month = year + (month - 1 + months) // 12, (month - 1 + months) % 12 + 1
        return year, month, min(day, monthrange(year, month)[1])

    days = {
        "within a year": (year, 1, day, more),
        "into December": (year, 7, day, 5),
        "from December": (year, 12, day, 1),
        "a whole year": (year, 12, day, 12),
        "over several years": (year, 11, day, 38),
        "nothing": (year, 12, 31, 0),
        "the 31st into a month of 30 days": (year, 3, 31, 1),
        "the 31st into February": (2023, 1, 31, 1),
        "the 31st into February of 2028": (2027, 12, 31, 2),
        "the 29th of February, a year later": (2028, 2, 29, 12),
        "the 29th into February of 2100": (2100, 1, 29, 1),
        "the 31st into a month of 31 days": (year, 7, 31, 1),
        "two months back": (year, 1, day, -2),
        "back into December": (year, 3, 31, -3),
        "back to a shorter month": (year, 7, 31, -1),
    }
    example = days["the 31st into February"]
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("add_months", "months_later", "shift_months")),
            "module": draw.one_of("module", ("rent", "payments", "contracts")),
            "feature": draw.word("feature"),
            "example": example,
            "of_example": right(*example),
            "other": days["over several years"],
            "of_other": right(*days["over several years"]),
        },
        prompt="""`%name%` in %module%/dates.py moves a day by a number of months, or back when the
number is below zero, and returns the new year, month and day. The day of the month stays the same.
Only when the new month is too short for it, the last day of that month is taken: `%name%%example%`
returns `%of_example%`, and `%name%%other%` returns `%of_other%`. Some results are wrong at the
moment or are no real days. Fix %module%/dates.py and no other file.""",
        good={"%module%/dates.py": MONTHS},
        imports="from %module%.dates import %name%",
        seen=("one month later", "%name%(2025, 4, 10, 1)", "(2025, 5, 10)"),
        calls={name: (f"%name%{given}", right(*given)) for name, given in days.items()},
        plant=("any-day", "never-after-28", "same-length", "month-zero"),
        wrongs={
            "any-day": ("returns days that no month has", "min(day, last)", "day"),
            "never-after-28": (
                "takes the 28th for the last day of every month",
                "min(day, last)",
                "min(day, 28)",
            ),
            "same-length": (
                "takes the length of the month of another year",
                "monthrange(year, place + 1)[1]",
                "monthrange(2023, place + 1)[1]",
            ),
            "month-zero": (
                "calls December the month 0 of the next year",
                "    year, place = divmod(year * 12 + month - 1 + months, 12)\n",
                "    year, place = divmod(year * 12 + month + months, 12)\n    place -= 1\n",
            ),
            "always-the-last": (
                "takes the last day of every new month",
                "min(day, last)",
                "last",
            ),
            "into-the-next-month": (
                "lets the days that are too many run into the next month",
                "    return year, place + 1, min(day, last)\n",
                "    if day > last:\n        return year, place + 2, day - last\n"
                "    return year, place + 1, day\n",
            ),
            "same-year": (
                "stays in the year",
                "    year, place = divmod(year * 12 + month - 1 + months, 12)\n",
                "    place = (month - 1 + months) % 12\n",
            ),
            "one-too-many": ("moves a month too far", "month - 1 + months", "month + months"),
        },
    )


# ---------- only the first separator separates ----------

LABELS = '''"""Διαβάζει τις ετικέτες για %feature%."""


def %name%(text: str) -> dict[str, str]:
    labels: dict[str, str] = {}
    for line in text.splitlines():
        name, found, value = line.partition("%sign%")
        if found and not line.startswith("#"):
            labels[name.strip()] = value.strip()
    return labels
'''


def first_separator(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "first-separator-greek")
    sign = draw.one_of("sign", (":", "=", "|"))
    one, two, three = (draw.word(label, 5) for label in ("one", "two", "three"))
    hour = f"{draw.number('hour', 10, 22)}{sign}{draw.number('minute', 10, 59)}"

    def right(text: str) -> dict[str, str]:
        pairs = [line.split(sign, 1) for line in text.split("\n") if line[:1] != "#"]
        return {pair[0].strip(): pair[1].strip() for pair in pairs if len(pair) == 2}

    texts = {
        "one line": f"{one}{sign}{two}",
        "a separator in the value": f"{one} {sign} {hour}",
        "three separators": f"{one}{sign}a{sign}b{sign}c",
        "spaces around both": f"  {one}  {sign}  {two} {three}  ",
        "a line that begins with a hash": f"#{one}{sign}{two}\n{three}{sign}1",
        "a hash in the value": f"{one}{sign}{two} #{three}",
        "a hash in the name": f"{one}#{two}{sign}{three}",
        "a line without a separator": f"{one}\n{two}{sign}{three}\n{three}",
        "empty lines": f"\n{one}{sign}{two}\n\n\n{two}{sign}{one}\n",
        "a name twice": f"{one}{sign}{two}\n{one}{sign}{three}",
        "a value that is empty": f"{one}{sign}\n{two}{sign}{three}",
        "a Greek name": f"Τίτλος{sign}Πρωινό{sign}νωρίς",
        "nothing": "",
    }
    example = texts["a separator in the value"]
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("read_labels", "parse_labels", "labels_of")),
            "module": draw.one_of("module", ("parcels", "photos", "recipes")),
            "feature": draw.word("feature"),
            "sign": sign,
            "example": repr(example),
            "of_example": right(example),
        },
        prompt="""Η `%name%` στο `%module%/labels.py` διαβάζει γραμμές της μορφής `όνομα%sign%τιμή`
και επιστρέφει ένα dict. Το πρώτο `%sign%` χωρίζει το όνομα από την τιμή, και κάθε επόμενο ανήκει
στην τιμή. Τα κενά γύρω από το όνομα και την τιμή φεύγουν. Μια γραμμή που αρχίζει με `#` ή δεν έχει
`%sign%` δεν μετράει, αλλά ένα `#` πιο μέσα είναι κανονικό γράμμα. Μια τιμή μπορεί να είναι κενή,
και αν ένα όνομα υπάρχει δύο φορές, ισχύει η τελευταία. Για παράδειγμα, το `%name%(%example%)` δίνει
`%of_example%`. Τώρα χάνονται κομμάτια από τιμές ή σταματά το πρόγραμμα. Διόρθωσε μόνο το
`%module%/labels.py`.""",
        good={"%module%/labels.py": LABELS},
        imports="from %module%.labels import %name%",
        seen=("two lines", '%name%("a%sign%1\\nb%sign%2")', '{"a": "1", "b": "2"}'),
        calls={name: (f"%name%({text!r})", right(text)) for name, text in texts.items()},
        plant=("second-part", "last-separator", "cuts-comments", "stops-without-one"),
        wrongs={
            "second-part": (
                "takes only the text up to the second separator",
                'line.partition("%sign%")\n',
                'line.partition("%sign%")\n        value = value.split("%sign%")[0]\n',
            ),
            "last-separator": (
                "separates at the last separator",
                "line.partition",
                "line.rpartition",
            ),
            "cuts-comments": (
                "cuts every line at a hash",
                "    for line in text.splitlines():\n",
                '    for line in text.splitlines():\n        line = line.split("#")[0]\n',
            ),
            "stops-without-one": (
                "stops at a line without a separator",
                '        name, found, value = line.partition("%sign%")\n'
                '        if found and not line.startswith("#"):\n',
                '        if line and not line.startswith("#"):\n'
                '            name, value = line.split("%sign%", 1)\n',
            ),
            "first-one-stays": (
                "keeps the first value of a name",
                "labels[name.strip()] = value.strip()",
                "labels.setdefault(name.strip(), value.strip())",
            ),
            "spaces-stay": ("leaves the spaces around a value", "value.strip()", "value"),
            "empty-lost": (
                "leaves out a name whose value is empty",
                "if found and",
                "if found and value and",
            ),
            "comments-count": (
                "reads the lines that begin with a hash",
                'if found and not line.startswith("#")',
                "if found",
            ),
        },
    )


# ---------- values that can be read only once ----------

SHARES = '''"""How much of the whole each part of %feature% is."""

from collections.abc import Iterable


def %name%(amounts: Iterable[int]) -> list[int]:
    kept = list(amounts)
    whole = sum(kept)
    if whole == 0:
        return [0 for _ in kept]
    return [100 * amount // whole for amount in kept]
'''


def reads_once(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "values-that-come-once")
    amounts = draw.numbers("amount", 4, 3, 95)

    def right(values: list[int]) -> list[int]:
        return [100 * value // sum(values) if sum(values) else 0 for value in values]

    lists = {"four amounts": amounts, "one amount": [amounts[0]], "three equal ones": [7, 7, 7]}
    lists |= {"only zeros": [0, 0], "a zero among others": [0, amounts[1], 5], "nothing": []}
    ways = {"a list": "{}", "a generator": "each({})", "a tuple": "tuple({})"}
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("shares", "percentages", "parts_of_whole")),
            "module": draw.one_of("module", ("votes", "budget", "harvest")),
            "feature": draw.word("feature"),
            "amounts": amounts,
            "right": right(amounts),
        },
        prompt="""`%name%` in %module%/shares.py returns for each amount which part of the whole it
is, in percent and rounded down. %amounts% gives %right%. When the whole is 0, each part is 0. The
amounts may come as anything that a `for` loop can go through, also as a generator that reads them
from a file, and the result is the same as for a list with the same amounts. That is not so yet.
Change only %module%/shares.py, and keep the name and the parameter.""",
        good={"%module%/shares.py": SHARES},
        imports="from %module%.shares import %name%",
        seen=("two equal amounts", "%name%([5, 5])", "[50, 50]"),
        helpers="def each(amounts):\n    for amount in amounts:\n        yield amount\n",
        calls={
            f"{name} from {way}": (f"%name%({form.format(values)})", right(values))
            for name, values in lists.items()
            for way, form in ways.items()
        },
        plant=("goes-twice", "sums-first", "looks-first"),
        wrongs={
            "goes-twice": (
                "goes through the amounts twice",
                "kept = list(amounts)",
                "kept = amounts",
            ),
            "sums-first": (
                "has used the amounts up before it keeps them",
                "    kept = list(amounts)\n    whole = sum(kept)\n",
                "    whole = sum(amounts)\n    kept = list(amounts)\n",
            ),
            "looks-first": (
                "uses up the first amounts to look for one that is not zero",
                "    kept = list(amounts)\n",
                "    if not any(amounts):\n        return [0 for _ in amounts]\n"
                "    kept = list(amounts)\n",
            ),
            "only-lists": (
                "takes nothing but lists",
                "kept = list(amounts)",
                "kept = amounts.copy()",
            ),
            "nothing-for-zero": (
                "returns an empty list when the whole is zero",
                "return [0 for _ in kept]",
                "return kept[:0]",
            ),
            "stops-at-zero": (
                "divides by a whole of zero",
                "    if whole == 0:\n        return [0 for _ in kept]\n",
                "",
            ),
            "rounds": (
                "rounds to the nearest number",
                "100 * amount // whole",
                "round(100 * amount / whole)",
            ),
            "in-order": ("sorts the amounts", "list(amounts)", "sorted(amounts)"),
        },
    )
