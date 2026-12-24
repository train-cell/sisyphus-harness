"""Private families: Python code that puts many records in order or brings them together."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Raised, code_task

# ---------- two keys, two directions and a gap ----------

ORDER = '''"""The list of %feature%."""


def %name%(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    def key(row: dict[str, object]) -> tuple[bool, object, object]:
        %score% = row.get("%score%")
        return %score% is None, -(%score% or 0), row["title"]

    return sorted(rows, key=key)
'''


def two_directions(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "two-keys-two-directions")
    score = draw.one_of("score", ("stars", "votes", "likes"))
    a, b, c, d = sorted(draw.word(f"title{place}", 4) for place in range(4))
    low, high = draw.number("low", 1, 4), draw.number("high", 5, 90)

    def row(title: str, count: int | None = None, **more: object) -> dict[str, object]:
        return {"title": title, score: count, **more}

    lists = {
        "three numbers": [row(a, low), row(b, high), row(c, low + high)],
        "the same number twice": [row(c, low), row(b, high), row(a, low), row(d, high)],
        "one without a number": [row(a), row(c, low), row(b, high)],
        "two without a number": [row(d), row(b, low), row(a), row(c, high)],
        "zero and no number": [row(a), row(d, 0), row(c), row(b, 0)],
        "zero and one": [row(a, 0), row(d, 1), row(b)],
        "below zero": [row(a, -high), row(b, 0), row(c, -low), row(d)],
        "the number is missing altogether": [{"title": a}, row(c, low), {"title": b}],
        "more in a row": [row(b, low, year=1), row(a, low, year=2)],
        "one row": [row(c, high)],
        "no rows": [],
    }

    def right(rows: list[dict[str, object]]) -> list[dict[str, object]]:
        known = [one for one in rows if one.get(score) is not None]
        rest = [one for one in rows if one.get(score) is None]
        known.sort(key=lambda one: str(one["title"]))
        known.sort(key=lambda one: one[score], reverse=True)  # type: ignore[arg-type,return-value]
        return known + sorted(rest, key=lambda one: str(one["title"]))

    given = lists["the same number twice"]
    line = 'return %score% is None, -(%score% or 0), row["title"]'
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("in_order", "best_first", "ordered")),
            "module": draw.one_of("module", ("films", "songs", "books")),
            "feature": draw.word("feature"),
            "score": score,
        },
        prompt="""`%name%(rows)` in %module%/order.py puts rows into the order in which a page shows
them. The highest `%score%` comes first. Rows with the same `%score%` stand in the order of the
alphabet, by `title`. Rows without `%score%`, where it is `None` or missing, come after all others,
also after 0 and after numbers below zero, and among themselves by `title` too. The list that is
given stays as it is. Not all rows are in the right place yet. Fix %module%/order.py only.""",
        good={"%module%/order.py": ORDER},
        imports="from %module%.order import %name%",
        seen=("one row", '%name%([{"title": "a", "%score%": 1}])[0]["title"]', '"a"'),
        helpers="def given_list(rows):\n    %name%(rows)\n    return rows\n",
        calls={
            **{name: (f"%name%({rows})", right(rows)) for name, rows in lists.items()},
            "the list after the call": (f"given_list({given})", given),
        },
        plant=("all-backwards", "gap-is-zero", "gap-comes-first", "title-forgotten"),
        wrongs={
            "all-backwards": (
                "turns the titles around together with the numbers",
                "    return sorted(rows, key=key)\n",
                "    def backwards(row: dict[str, object]) -> tuple[bool, object, object]:\n"
                "        is_gap, number, title = key(row)\n"
                "        return not is_gap, -number, title\n\n"
                "    return sorted(rows, key=backwards, reverse=True)\n",
            ),
            "gap-is-zero": (
                "takes a missing number for zero",
                line,
                'return False, -(%score% or 0), row["title"]',
            ),
            "gap-comes-first": (
                "puts the rows without a number first",
                "%score% is None, -",
                "%score% is not None, -",
            ),
            "title-forgotten": (
                "leaves equal rows in the order in which they came",
                line,
                "return %score% is None, -(%score% or 0), 0",
            ),
            "lowest-first": ("begins with the lowest number", "-(%score% or 0)", "(%score% or 0)"),
            "zero-is-a-gap": (
                "puts a zero to the rows without a number",
                "%score% is None, -",
                "not %score%, -",
            ),
            "changes-the-list": (
                "sorts the list that was given",
                "    return sorted(rows, key=key)\n",
                "    rows.sort(key=key)\n    return rows\n",
            ),
        },
    )


# ---------- what is different between two states ----------

CHANGES_BEFORE = '''"""Τι άλλαξε στον κατάλογο για %feature%."""


def %name%(before: dict[str, object], after: dict[str, object]) -> list[str]:
    return [f"+ {name}" for name in after if name not in before]
'''
CHANGES_AFTER = '''"""Τι άλλαξε στον κατάλογο για %feature%."""


def %name%(before: dict[str, object], after: dict[str, object]) -> list[str]:
    lines = []
    for name in sorted(before.keys() | after.keys()):
        if name not in after:
            lines.append(f"- {name}")
        elif name not in before:
            lines.append(f"+ {name}")
        elif before[name] != after[name]:
            lines.append(f"~ {name}: {before[name]} -> {after[name]}")
    return lines
'''


def what_changed(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "what-changed-between-two-greek")
    a, b, c, d = sorted(draw.word(f"name{place}", 4) for place in range(4))
    old, new, same = draw.numbers("value", 3, 2, 90)
    pairs: dict[str, tuple[dict[str, object], dict[str, object]]] = {
        "one of each kind": ({a: old, b: same, d: 1}, {a: new, b: same, c: 2}),
        "one more": ({b: 1}, {b: 1, a: 2}),
        "one less": ({b: 1, a: 2}, {b: 1}),
        "another order only": ({a: 1, b: 2}, {b: 2, a: 1}),
        "from nothing to zero": ({a: None}, {a: 0}),
        "from zero to an empty text": ({a: 0, b: ""}, {a: "", b: ""}),
        "gone, and it was nothing": ({c: None}, {}),
        "new, and it is nothing": ({}, {c: None}),
        "all in the order of the alphabet": ({d: 1, b: 1}, {c: 1, a: 1, b: 2}),
        "nothing before": ({}, {b: 1, a: 1}),
        "nothing after": ({b: 1, a: 1}, {}),
        "the same": ({a: old, b: new}, {a: old, b: new}),
        "nothing at all": ({}, {}),
    }

    def right(before: dict[str, object], after: dict[str, object]) -> list[str]:
        lines = [(name, f"- {name}") for name in before if name not in after]
        lines += [(name, f"+ {name}") for name in after if name not in before]
        lines += [
            (name, f"~ {name}: {value} -> {after[name]}")
            for name, value in before.items()
            if name in after and after[name] != value
        ]
        return [line for _, line in sorted(lines)]

    return code_task(
        draw,
        lang="python",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("changes", "differences", "what_changed")),
            "module": draw.one_of("module", ("catalog", "prices", "inventory")),
            "feature": draw.word("feature"),
            "a": a,
            "old": old,
            "new": new,
        },
        prompt="""Η `%name%(before, after)` στο `%module%/changes.py` λέει τώρα μόνο ποια ονόματα
είναι καινούρια. Να λέει όλες τις αλλαγές ανάμεσα στα δύο dict, με μία γραμμή για κάθε όνομα:
`- όνομα` αν δεν υπάρχει πια, `+ όνομα` αν είναι καινούριο, και `~ όνομα: παλιά -> νέα` αν άλλαξε η
τιμή του, για παράδειγμα `~ %a%: %old% -> %new%`. Οι γραμμές είναι στη σειρά των ονομάτων, από το
πρώτο έως το τελευταίο αλφαβητικά, όποιο σημάδι κι αν έχουν. Για ό,τι έμεινε ίδιο δεν υπάρχει
γραμμή, και η σειρά μέσα στα dict δεν παίζει ρόλο. Το `None`, το 0 και το κενό κείμενο είναι τιμές
σαν τις άλλες. Άλλαξε μόνο το `%module%/changes.py`.""",
        start={"%module%/changes.py": CHANGES_BEFORE},
        good={"%module%/changes.py": CHANGES_AFTER},
        imports="from %module%.changes import %name%",
        seen=("one more", '%name%({}, {"a": 1})', '["+ a"]'),
        calls={
            name: (f"%name%({before}, {after})", right(before, after))
            for name, (before, after) in pairs.items()
        },
        wrongs={
            "nothing-is-missing": (
                "takes a name whose value is nothing for a missing one",
                "        if name not in after:\n",
                "        if after.get(name) is None:\n",
            ),
            "signs-in-groups": (
                "puts the lines in groups by their sign",
                "    return lines\n",
                "    return sorted(lines)\n",
            ),
            "order-of-the-dicts": (
                "keeps the order of the two dicts",
                "sorted(before.keys() | after.keys())",
                "dict.fromkeys([*before, *after])",
            ),
            "empty-values-are-alike": (
                "sees no difference between zero, nothing and an empty text",
                "before[name] != after[name]",
                "(before[name] or 0) != (after[name] or 0)",
            ),
            "the-other-way-round": (
                "writes the new value before the old one",
                "{before[name]} -> {after[name]}",
                "{after[name]} -> {before[name]}",
            ),
            "same-ones-too": (
                "writes a line for what is the same",
                "        elif before[name] != after[name]:\n",
                "        else:\n",
            ),
            "gone-and-new": (
                "writes a change as two lines",
                '            lines.append(f"~ {name}: {before[name]} -> {after[name]}")\n',
                '            lines += [f"- {name}", f"+ {name}"]\n',
            ),
        },
    )


# ---------- one question for all, and not one for each ----------

NAMES_BEFORE = '''"""Οι γραμμές για %feature%."""

from collections.abc import Callable

Fetch = Callable[[list[int]], dict[int, str]]


def %name%(orders: list[tuple[int, int]], fetch: Fetch) -> list[str]:
    lines = []
    for number, customer in orders:
        names = fetch([customer])
        lines.append(f"{number}: {names.get(customer, '%unknown%')}")
    return lines
'''
NAMES_AFTER = '''"""Οι γραμμές για %feature%."""

from collections.abc import Callable

Fetch = Callable[[list[int]], dict[int, str]]


def %name%(orders: list[tuple[int, int]], fetch: Fetch) -> list[str]:
    customers = sorted({customer for _, customer in orders})
    names = fetch(customers) if customers else {}
    return [f"{number}: {names.get(customer, '%unknown%')}" for number, customer in orders]
'''


def one_question(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-question-for-all-mixed")
    a, b, c = sorted(draw.numbers("customer", 3, 10, 90))
    names = {number: draw.word(f"name{number}", 5) for number in (a, b)}
    unknown = draw.one_of("unknown", ("unknown", "nobody", "no name"))
    first = draw.number("first", 100, 900)
    lists = {
        "three orders of two customers": [b, a, b],
        "one customer many times": [a] * 5,
        "a customer that nobody knows": [a, c, b],
        "only one that nobody knows": [c],
        "one order": [b],
        "no orders": [],
    }

    def right(customers: list[int]) -> list[object]:
        lines = [
            f"{first + place}: {names.get(customer, unknown)}"
            for place, customer in enumerate(customers)
        ]
        return [lines, [sorted(set(customers))] if customers else []]

    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("order_lines", "with_names", "listing")),
            "module": draw.one_of("module", ("orders", "bookings", "repairs")),
            "feature": draw.word("feature"),
            "unknown": unknown,
        },
        prompt="""Η `%name%(orders, fetch)` στο `%module%/lines.py` κάνει ένα `fetch` για κάθε
order, και κάθε `fetch` είναι ένα αργό request. Το `fetch` παίρνει μια λίστα από ids και επιστρέφει
ένα dict με τα ονόματα που βρήκε, άρα μία κλήση φτάνει για όλα. Κάνε το έτσι: το πολύ μία κλήση, με
κάθε id μία φορά και από το μικρότερο στο μεγαλύτερο, και καμία κλήση όταν δεν υπάρχουν orders. Οι
γραμμές που επιστρέφει η function μένουν ακριβώς ίδιες, στη σειρά των orders και με `%unknown%` για
ένα id που δεν βρέθηκε. Άλλαξε μόνο το `%module%/lines.py`.""",
        start={"%module%/lines.py": NAMES_BEFORE},
        good={"%module%/lines.py": NAMES_AFTER},
        imports="from %module%.lines import %name%",
        seen=("one order", '%name%([(1, 2)], lambda ids: {2: "a"})', '["1: a"]'),
        helpers=f"""
def lines_and_requests(customers):
    asked = []

    def fetch(ids):
        asked.append(ids)
        return {{number: name for number, name in {names}.items() if number in ids}}

    orders = [({first} + place, customer) for place, customer in enumerate(customers)]
    return [%name%(orders, fetch), asked]
""",
        calls={
            name: (f"lines_and_requests({customers})", right(customers))
            for name, customers in lists.items()
        },
        wrongs={
            "remembers-only": (
                "asks once for each customer and not once for all",
                "    names = fetch(customers) if customers else {}\n",
                "    names = {}\n    for customer in customers:\n"
                "        names |= fetch([customer])\n",
            ),
            "asks-for-nothing": (
                "asks also when there are no orders",
                "fetch(customers) if customers else {}",
                "fetch(customers)",
            ),
            "asks-twice-for-one": (
                "puts a customer into the question as often as it occurs",
                "sorted({customer for _, customer in orders})",
                "sorted([customer for _, customer in orders])",
            ),
            "as-they-come": (
                "asks in the order of the orders",
                "sorted({customer for _, customer in orders})",
                "list(dict.fromkeys(customer for _, customer in orders))",
            ),
            "unknown-ones-go": (
                "leaves out an order whose customer nobody knows",
                "for number, customer in orders]",
                "for number, customer in orders if customer in names]",
            ),
            "stops-at-unknown": (
                "stops at a customer that nobody knows",
                "names.get(customer, '%unknown%')",
                "names[customer]",
            ),
            "sorted-lines": (
                "puts the lines in the order of the customers",
                "for number, customer in orders]",
                "for number, customer in sorted(orders, key=lambda order: order[1])]",
            ),
        },
    )


# ---------- the time comes from outside ----------

CLOCK_BEFORE = '''"""Πότε λήγει κάτι στο %feature%."""

from datetime import datetime, timedelta

LASTS = timedelta(hours=%hours%)


def %name%(begun: datetime) -> str:
    left = begun + LASTS - datetime.now()
    if left <= timedelta(0):
        return "%over%"
    return f"{left // timedelta(minutes=1)} min"
'''
CLOCK_AFTER = '''"""Πότε λήγει κάτι στο %feature%."""

from datetime import datetime, timedelta

LASTS = timedelta(hours=%hours%)


def %name%(begun: datetime, now: datetime | None = None) -> str:
    left = begun + LASTS - (now or datetime.now())
    if left <= timedelta(0):
        return "%over%"
    return f"{left // timedelta(minutes=1)} min"
'''


def time_from_outside(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "time-from-outside-mixed")
    hours, over = draw.number("hours", 2, 9), draw.one_of("over", ("over", "ended", "too late"))
    day, minute = draw.number("day", 10, 27), draw.number("minute", 1, 59)
    begun = f"datetime(2025, 3, {day}, 23, 0)"

    def at(minutes: int, seconds: int = 0) -> str:
        """The answer so many minutes and seconds after the beginning."""
        return f"%name%({begun}, {begun} + timedelta(minutes={minutes}, seconds={seconds}))"

    whole = hours * 60
    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("time_left", "remaining", "countdown")),
            "module": draw.one_of("module", ("offers", "auctions", "parking")),
            "feature": draw.word("feature"),
            "hours": hours,
            "over": over,
        },
        prompt="""Η `%name%(begun)` στο `%module%/left.py` ρωτά μόνη της τι ώρα είναι, και έτσι δεν
γίνεται να τη δοκιμάσουμε με άλλη ώρα. Δώσε της μια δεύτερη παράμετρο `now`, που είναι προαιρετική:
όταν τη δίνει κάποιος, μετράει αυτή η ώρα και όχι του υπολογιστή, και όταν λείπει ή είναι `None`,
κάθε κλήση παίρνει την ώρα εκείνης της στιγμής, όπως σήμερα. Τα αποτελέσματα δεν αλλάζουν: τα λεπτά
που μένουν, προς τα κάτω, ή `%over%` από τη στιγμή που πέρασαν οι %hours% ώρες. Άλλαξε μόνο το
`%module%/left.py`.""",
        start={"%module%/left.py": CLOCK_BEFORE},
        good={"%module%/left.py": CLOCK_AFTER},
        imports="from datetime import datetime, timedelta\n\nfrom %module%.left import %name%",
        seen=("long over", "%name%(datetime(2020, 1, 1))", '"%over%"'),
        helpers="""
def without_a_time(minutes, **more):
    begun = datetime.now() - timedelta(minutes=minutes, seconds=30)
    return %name%(begun, **more)


def begins_after_the_import(**more):
    return %name%(datetime.now() + timedelta(seconds=30), **more)
""",
        calls={
            "at the beginning": (at(0), f"{whole} min"),
            "some minutes later": (at(minute), f"{whole - minute} min"),
            "some seconds later": (at(minute, 20), f"{whole - minute - 1} min"),
            "a minute before the end": (at(whole - 1), "1 min"),
            "a second before the end": (at(whole - 1, 59), "0 min"),
            "at the end": (at(whole), over),
            "a day after the end": (at(whole + 1440), over),
            "before the beginning": (at(-5), f"{whole + 5} min"),
            "with a name": (f"%name%(begun={begun}, now={begun})", f"{whole} min"),
            "without a time": (f"without_a_time({minute})", f"{whole - minute - 1} min"),
            "None for the time": (
                f"without_a_time({minute}, now=None)",
                f"{whole - minute - 1} min",
            ),
            "without a time, long over": (f"without_a_time({whole + 5})", over),
            "without a time, in a moment": ("begins_after_the_import()", f"{whole} min"),
        },
        wrongs={
            "clock-always": (
                "takes the parameter and does not use it",
                "(now or datetime.now())",
                "datetime.now()",
            ),
            "needed": (
                "wants the time from everybody",
                "now: datetime | None = None",
                "now: datetime",
            ),
            "none-is-no-time": (
                "takes the time of the beginning when none is given",
                "(now or datetime.now())",
                "(now or begun)",
            ),
            "one-minute-more": (
                "rounds the minutes up",
                "{left // timedelta(minutes=1)} min",
                "{-(-left // timedelta(minutes=1))} min",
            ),
            "end-is-not-over": (
                "is not over in the last moment",
                "left <= timedelta(0)",
                "left < timedelta(0)",
            ),
            "other-name": (
                "gives the parameter another name",
                "now: datetime | None = None) -> str:\n    left = begun + LASTS - (now or",
                "moment: datetime | None = None) -> str:\n    left = begun + LASTS - (moment or",
            ),
            "day-is-lost": (
                "compares only the time of the day",
                "    left = begun + LASTS - (now or datetime.now())\n",
                "    now = now or datetime.now()\n"
                "    left = begun + LASTS - datetime.combine(begun, now.time())\n",
            ),
        },
    )


# ---------- what has to be done before something else ----------

STEPS_BEFORE = '''"""Με ποια σειρά γίνονται οι δουλειές για %feature%."""


def %name%(needs: dict[str, list[str]]) -> list[str]:
    return sorted(needs)
'''
STEPS_AFTER = '''"""Με ποια σειρά γίνονται οι δουλειές για %feature%."""


def %name%(needs: dict[str, list[str]]) -> list[str]:
    done: list[str] = []
    left = sorted(needs)
    for _ in needs:
        ready = [step for step in left if set(needs[step]) <= set(done)]
        if not ready:
            raise ValueError(left)
        done.append(ready[0])
        left.remove(ready[0])
    return done
'''


def needed_first(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "needed-before-others-greek")
    a, b, c, d, e = sorted(draw.word(f"step{place}", 4) for place in range(5))
    plans: dict[str, tuple[dict[str, list[str]], object]] = {
        "a chain, the last one first": ({a: [b], b: [c], c: []}, [c, b, a]),
        "nothing needs anything": ({c: [], a: [], b: []}, [a, b, c]),
        "one for two others": ({a: [d], b: [], c: [d], d: []}, [b, d, a, c]),
        "one that needs two": ({a: [c, b], b: [], c: [], d: [a]}, [b, c, a, d]),
        "ready again as soon as possible": (
            {a: [e], b: [], c: [a], d: [], e: [b]},
            [b, d, e, a, c],
        ),
        "ready before the others": ({a: [b], b: [], c: [], d: []}, [b, a, c, d]),
        "the same need twice": ({a: [b, b], b: []}, [b, a]),
        "two in a circle": ({a: [b], b: [a], c: []}, Raised("ValueError")),
        "three in a circle": ({a: [b], b: [c], c: [a]}, Raised("ValueError")),
        "one that needs itself": ({a: [], b: [b]}, Raised("ValueError")),
        "one that is nowhere": ({a: ["nowhere"], b: []}, Raised("ValueError")),
        "one job": ({c: []}, [c]),
        "no jobs": ({}, []),
    }
    first = plans["one for two others"]
    return code_task(
        draw,
        lang="python",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("in_order", "work_plan", "sequence")),
            "module": draw.one_of("module", ("kitchen", "stage", "printing")),
            "feature": draw.word("feature"),
            "needs": first[0],
            "plan": first[1],
        },
        prompt="""Η `%name%(needs)` στο `%module%/plan.py` δίνει τις δουλειές απλώς αλφαβητικά. Το
`needs` λέει για κάθε δουλειά ποιες πρέπει να έχουν τελειώσει πριν από αυτήν. Κάνε την να δίνει μια
σειρά όπου καμία δουλειά δεν μπαίνει πριν από κάποια που χρειάζεται. Όταν μπορούν να γίνουν πολλές,
παίρνει σειρά κάθε φορά η πρώτη αλφαβητικά από όσες είναι έτοιμες εκείνη τη στιγμή. Για παράδειγμα,
το `%needs%` δίνει `%plan%`. Αν κάποιες περιμένουν η μία την άλλη ή κάτι που δεν υπάρχει στο
`needs`, άρα δεν γίνονται ποτέ, βγαίνει `ValueError`. Το `needs` δεν αλλάζει. Άλλαξε μόνο το
`%module%/plan.py`.""",
        start={"%module%/plan.py": STEPS_BEFORE},
        good={"%module%/plan.py": STEPS_AFTER},
        imports="from %module%.plan import %name%",
        seen=("one after the other", '%name%({"a": [], "b": ["a"]})', '["a", "b"]'),
        helpers="def needs_afterwards(needs):\n    %name%(needs)\n    return needs\n",
        calls={
            **{name: (f"%name%({needs})", plan) for name, (needs, plan) in plans.items()},
            "the jobs after the call": (f"needs_afterwards({first[0]})", first[0]),
        },
        wrongs={
            "in-rounds": (
                "takes all that are ready before it looks again",
                "        done.append(ready[0])\n        left.remove(ready[0])\n",
                "        done += ready\n"
                "        left = [step for step in left if step not in done]\n",
            ),
            "circle-is-dropped": (
                "leaves out what can never be done",
                "            raise ValueError(left)\n",
                "            return done\n",
            ),
            "circle-anyway": (
                "puts a circle at the end",
                "            raise ValueError(left)\n",
                "            ready = left[:1]\n",
            ),
            "last-of-the-ready": (
                "takes the last one of the alphabet",
                "        done.append(ready[0])\n        left.remove(ready[0])\n",
                "        done.append(ready[-1])\n        left.remove(ready[-1])\n",
            ),
            "one-need-is-enough": (
                "begins a job when one of its needs is done",
                "set(needs[step]) <= set(done)",
                "not needs[step] or set(needs[step]) & set(done)",
            ),
            "unknown-is-done": (
                "takes a need that is nowhere for done",
                "set(needs[step]) <= set(done)",
                "set(needs[step]) & set(needs) <= set(done)",
            ),
            "backwards": (
                "puts a job before what it needs",
                "    return done\n",
                "    return done[::-1]\n",
            ),
        },
    )
