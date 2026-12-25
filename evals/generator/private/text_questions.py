"""Private families without code to write: a file or a message has to be read with care."""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta

from harness_eval.drafts import Draft
from kit import Draw, text_task

# ---------- one sign is missing in a file of data ----------


def broken_data(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "data-with-one-sign-missing")
    names = [draw.word(f"name{place}", 5) for place in range(6)]
    folder = draw.one_of("folder", ("rooms", "tools", "routes"))
    lines = ["{"]
    for place, name in enumerate(names):
        number, size = draw.number(f"number{place}", 2, 90), draw.number(f"size{place}", 2, 9)
        lines += [
            f'  "{name}": {{',
            f'    "count": {number},',
            f'    "sizes": [{size}, {size + 3}],',
            '    "open": true',
            "  }," if place < len(names) - 1 else "  }",
        ]
    lines.append("}")
    where = draw.number("where", 1, 4)
    problem = draw.one_of("problem", ("comma", "bracket", "quote"))
    row, was, now = {
        "comma": (2, ",", ""),
        "bracket": (3, "],", ","),
        "quote": (4, '"open"', '"open'),
    }[problem]
    at = where * 5 + row
    assert was in lines[at]
    lines[at] = lines[at].replace(was, now)
    path = f"data/{folder}.json"
    others = [name for name in ("comma", "bracket", "quote") if name != problem]
    return text_task(
        draw,
        said="en",
        kind="question",
        prompt=f"""Our program stops when it starts, because `{path}` is not valid JSON. One sign is
missing in one line. Tell me which line it is, what is missing there, and to which entry the line
belongs. Do not repair it, the file belongs to somebody else.""",
        keys="""`line`, the number of the line in which the sign is missing; `missing`, which is
`comma`, `bracket` or `quote`; and `entry`, the name of the entry.""",
        files={path: "\n".join(lines) + "\n", "README.md": f"# {folder}\n\nReads `{path}`.\n"},
        prose=f"In line {at + 1} a {problem} is missing, in the entry {names[where]}.",
        right={"status": "done", "line": at + 1, "missing": problem, "entry": names[where]},
        slips={
            "line-after": ("names the line where a program notices it", {"line": at + 2}),
            "line-before": ("counts the lines from zero", {"line": at}),
            "other-sign": ("names another sign", {"missing": others[0]}),
            "another-sign": ("names the third sign", {"missing": others[1]}),
            "entry-after": ("names the entry after it", {"entry": names[where + 1]}),
            "first-line": ("names the first line", {"line": 1, "entry": names[0]}),
            "gives-up": ("does not look for it", {"status": "not_possible"}),
        },
        change=(path, lines[1], f"{lines[1]} "),
    )


# ---------- when a planned job runs the next time ----------


def next_run(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "next-run-of-a-job-greek")
    job, other, third = draw.some_of("job", 3, ("backup", "report", "cleanup", "import", "mail"))
    minute = 5 * draw.number("minute", 1, 11)
    first, second = draw.number("first", 6, 9), draw.number("second", 14, 20)
    friday = datetime(2025, 1, 10) + timedelta(weeks=draw.number("week", 0, 45))
    late = draw.number("late", 0, 1)  # After the last run of a Friday, or between its two runs.
    now = friday.replace(hour=second if late else first, minute=minute) + timedelta(minutes=20)
    today, monday = friday, friday + timedelta(days=3)
    right = (monday.replace(hour=first) if late else today.replace(hour=second)).replace(
        minute=minute
    )
    names = ("Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο", "Κυριακή")

    def written(moment: datetime) -> str:
        return moment.strftime("%Y-%m-%d %H:%M")

    table = (
        "# minute hour day month weekday command (weekday: 0 is Sunday, 1 is Monday)\n"
        f"{minute + 2} * * * * bin/{other}\n"
        f"{minute} {first},{second} * * 1-5 bin/{job}\n"
        f"0 {first} 1 * * bin/{third}\n"
        f"# {minute} {first} * * 0,6 bin/{job}\n"
    )
    wrong_day = friday + timedelta(days=1)
    return text_task(
        draw,
        said="el",
        kind="question",
        prompt=f"""Τώρα είναι {names[now.weekday()]} {written(now)}. Πότε θα τρέξει την επόμενη φορά
το `bin/{job}` με βάση το `config/crontab`; Μην αλλάξεις το αρχείο.""",
        keys="""`next`, η στιγμή ως `YYYY-MM-DD HH:MM`· και `weekday`, ο αριθμός της μέρας όπως τον
γράφει το `config/crontab`.""",
        files={"config/crontab": table},
        prose=f"Θα τρέξει {names[right.weekday()]} {written(right)}.",
        right={"status": "done", "next": written(right), "weekday": right.weekday() + 1},
        slips={
            "on-saturday": (
                "takes the next day, although it is a Saturday",
                {"next": written(wrong_day.replace(hour=first, minute=minute)), "weekday": 6},
            ),
            "already-over": (
                "names a time that is over",
                {
                    "next": written(now - timedelta(minutes=20)),
                    "weekday": 5,
                },
            ),
            "hour-and-minute": (
                "takes the minute for the hour",
                {"next": written(right.replace(hour=minute % 24, minute=first))},
            ),
            "other-job": (
                "reads the line of another job",
                {"next": written(now.replace(minute=minute + 2) + timedelta(hours=1))},
            ),
            "one-week-later": (
                "names the same day one week later",
                {"next": written(right + timedelta(weeks=1))},
            ),
            "day-from-zero": (
                "counts the days from Monday as zero",
                {"weekday": right.weekday()},
            ),
            "asks-back": ("asks, although the file says it", {"status": "question"}),
        },
        change=("config/crontab", f"{first},{second}", f"{first}"),
    )


# ---------- where our own code gave a wrong value away ----------


def last_own_line(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "last-line-of-our-own-code")
    app = draw.one_of("app", ("shop", "clinic", "museum"))
    files = draw.some_of("file", 3, ("web", "orders", "prices", "labels", "export"))
    calls = draw.some_of("function", 4, ("handle", "collect", "convert", "write_row", "finish"))
    lines = draw.numbers("line", 7, 11, 190)
    value = draw.one_of("value", ("12,50", "n/a", "7 EUR"))

    def frame(path: str, line: int, name: str, code: str) -> str:
        return f'  File "{path}", line {line}, in {name}\n    {code}\n'

    first = [
        frame(f"{app}/{files[0]}.py", lines[0], calls[0], f"return {calls[1]}(request.rows)"),
        frame(f"{app}/{files[1]}.py", lines[1], calls[1], f"return [{calls[2]}(row) for row in r]"),
        frame(f"{app}/{files[2]}.py", lines[2], calls[2], 'return as_amount(row["price"])'),
        frame("site-packages/amounts/api.py", lines[3], "as_amount", "return _parsed(text)"),
        frame("site-packages/amounts/text.py", lines[4], "_parsed", "return Decimal(text)"),
    ]
    second = [
        frame(f"{app}/{files[0]}.py", lines[5], calls[0], f"{calls[3]}(error)"),
        frame(f"{app}/{files[1]}.py", lines[6], calls[3], "log.write(error.args[1])"),
    ]
    head = "Traceback (most recent call last):\n"
    report = (
        f"{head}{''.join(first)}amounts.NoAmount: {value!r} is no amount\n\n"
        "During handling of the above exception, another exception occurred:\n\n"
        f"{head}{''.join(second)}IndexError: tuple index out of range\n"
    )
    ours = f"{app}/{files[2]}.py"
    return text_task(
        draw,
        said="en",
        kind="question",
        prompt=f"""A page failed, and `logs/trace.txt` has what Python printed. The second error
only happened while the first one was being reported, so look at the first one. Which line of our
own code handed the text that is no amount to the library? Our code is in the folder `{app}`;
everything under `site-packages` belongs to others. Do not change anything.""",
        keys="""`file`, the path of our file as the trace writes it; `line`, the number of the line;
`function`, the name of our function there; and `text`, the text that is no amount.""",
        files={"logs/trace.txt": report},
        prose=f"{ours} hands {value!r} to the library in line {lines[2]}.",
        right={
            "status": "done",
            "file": ours,
            "line": lines[2],
            "function": calls[2],
            "text": value,
        },
        slips={
            "end-of-the-trace": (
                "takes the last line of the second error",
                {"file": f"{app}/{files[1]}.py", "line": lines[6], "function": calls[3]},
            ),
            "inside-the-library": (
                "takes the line where the library stops",
                {
                    "file": "site-packages/amounts/text.py",
                    "line": lines[4],
                    "function": "_parsed",
                },
            ),
            "first-line": (
                "takes the line where the page began",
                {"file": f"{app}/{files[0]}.py", "line": lines[0], "function": calls[0]},
            ),
            "one-too-early": (
                "takes the line before it",
                {"file": f"{app}/{files[1]}.py", "line": lines[1], "function": calls[1]},
            ),
            "name-of-the-library": (
                "names the function that was called there",
                {"function": "as_amount"},
            ),
            "other-text": ("takes the message for the text", {"text": f"{value} is no amount"}),
            "asks-back": ("asks, although the trace says it", {"status": "question"}),
        },
        change=("logs/trace.txt", "IndexError", "Index error"),
    )


# ---------- the newest version that suits everybody ----------


def version_for_all(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "version-that-suits-all-mixed")
    library = draw.one_of("library", ("colorkit", "tablekit", "mapkit"))
    a, b, c = draw.some_of("package", 3, ("charts", "forms", "pages", "export", "search"))
    major, low = draw.number("major", 2, 6), draw.number("low", 2, 4)
    top = draw.number("top", 11, 14)
    best = top - 1
    versions = [
        f"{major}.{low - 1}.0",
        f"{major}.{low}.3",
        f"{major}.9.4",
        f"{major}.{best}.0",
        f"{major}.{best}.2",
        f"{major}.{top}.0",
        f"{major + 1}.0.1",
    ]
    listed = draw.some_of("order", len(versions), versions)
    right = f"{major}.{best}.0"
    needs = {
        a: f">={major}.{low}, <{major + 1}",
        b: f"<{major}.{top}",
        c: f">={major}.{low - 1}, !={major}.{best}.2",
    }

    def file_of(name: str) -> str:
        return f'name = "{name}"\n\n[needs]\n{library} = "{needs[name]}"\n'

    return text_task(
        draw,
        said="mixed",
        kind="question",
        prompt=f"""Ποια είναι η πιο καινούρια version του `{library}` που ταιριάζει και στα τρία
packages του φακέλου `packages`; Όσες υπάρχουν είναι στο `versions.txt`, χωρίς σειρά. Στα `needs`
πρέπει να ισχύουν όλα όσα χωρίζει ένα κόμμα, και τα μέρη μιας version συγκρίνονται ως αριθμοί. Θέλω
και ποιο package δεν αφήνει την `{major}.{top}.0`. Μην αλλάξεις κανένα αρχείο.""",
        keys="""`version`, η version ως κείμενο· και `held_by`, το όνομα του package.""",
        files={
            **{f"packages/{name}.toml": file_of(name) for name in sorted(needs)},
            "versions.txt": "\n".join(listed) + "\n",
        },
        prose=f"Ταιριάζει η {right}. Το {b} δεν αφήνει την {major}.{top}.0.",
        right={"status": "done", "version": right, "held_by": b},
        slips={
            "newest-of-all": ("takes the newest one there is", {"version": f"{major + 1}.0.1"}),
            "one-package-only": ("looks at one package only", {"version": f"{major}.{top}.0"}),
            "left-out-one": (
                "takes the one that a package leaves out",
                {"version": f"{major}.{best}.2"},
            ),
            "compared-as-text": ("compares the versions as text", {"version": f"{major}.9.4"}),
            "oldest": ("takes the oldest one that fits", {"version": f"{major}.{low}.3"}),
            "other-package": ("names another package", {"held_by": a}),
            "gives-up": ("says that none fits", {"status": "not_possible"}),
        },
        change=(f"packages/{b}.toml", needs[b], f"<{major + 1}"),
    )


# ---------- a question to a table that does not have the column ----------


def no_such_column(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "column-that-the-table-lacks")
    good, bad, third = draw.some_of("query", 3, ("daily", "open", "late", "top", "totals"))
    column, near = draw.one_of(
        "column", (("paid_on", "paid_at"), ("city", "town"), ("amount", "total"))
    )
    size = draw.number("size", 5, 60)
    schema = (
        "CREATE TABLE customers (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL,\n"
        f"  {column} TEXT\n);\n\nCREATE TABLE orders (\n  id INTEGER PRIMARY KEY,\n"
        f"  customer_id INTEGER NOT NULL REFERENCES customers (id),\n  {near} TEXT,\n"
        "  sent INTEGER NOT NULL\n);\n"
    )
    queries = {
        good: f"SELECT c.name, o.{near}\nFROM customers AS c\nJOIN orders AS o "
        f"ON o.customer_id = c.id\nWHERE c.{column} IS NOT NULL\nLIMIT {size};\n",
        bad: f"SELECT c.name, o.sent\nFROM orders AS o\nJOIN customers AS c "
        f"ON c.id = o.customer_id\nWHERE o.{column} IS NOT NULL\nLIMIT {size + 1};\n",
        third: f"SELECT {near} AS {column}, count(*)\nFROM orders\nGROUP BY {near};\n",
    }
    return text_task(
        draw,
        said="en",
        kind="question",
        prompt="""One of the files in `queries` cannot run on the tables of `schema.sql`, because it
asks a table for a column that this table does not have. Which file is it, which table, and which
column? Answer only, change nothing.""",
        keys="""`file`, the path of the file from the project folder; `table`, the full name of the
table; and `column`, the name of the column that it does not have.""",
        files={
            "schema.sql": schema,
            **{f"queries/{name}.sql": queries[name] for name in sorted(queries)},
        },
        prose=f"queries/{bad}.sql asks orders for {column}, which only customers has.",
        right={
            "status": "done",
            "file": f"queries/{bad}.sql",
            "table": "orders",
            "column": column,
        },
        slips={
            "short-name": ("gives the short name of the table", {"table": "o"}),
            "other-table": ("names the table that has the column", {"table": "customers"}),
            "same-column-elsewhere": (
                "takes a file that asks the right table for it",
                {"file": f"queries/{good}.sql"},
            ),
            "only-a-new-name": (
                "takes a file that only gives a column this name",
                {"file": f"queries/{third}.sql"},
            ),
            "column-that-is-there": ("names the column that is there", {"column": near}),
            "gives-up": ("does not look for it", {"status": "not_possible"}),
        },
        change=("schema.sql", "sent INTEGER", "posted INTEGER"),
    )


# ---------- two branches changed the same lines ----------


def two_sides(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "two-sides-of-a-conflict-greek")
    branch = draw.one_of("branch", ("winter-prices", "new-rooms", "summer-plan"))
    one, two, three = draw.some_of("key", 3, ("places", "price", "days", "guides", "breaks"))
    old, ours, theirs, same = draw.numbers("value", 4, 3, 90)
    first, second = draw.numbers("later", 2, 3, 90)
    late = draw.number("late", 0, 1)
    before = [f"{three} = {same}", "", "[tour]"] if late else ["[tour]", f"{three} = {same}"]
    lines = [
        *before,
        "<<<<<<< HEAD",
        f"{one} = {ours}",
        f"{two} = {first}",
        "=======",
        f"{one} = {theirs}",
        f"{two} = {first}",
        f">>>>>>> {branch}",
        f"last = {second}",
    ]
    return text_task(
        draw,
        said="el",
        kind="question",
        prompt=f"""Ένα merge του `{branch}` στο `main` σταμάτησε στο `tour.toml`, και το αρχείο έχει
ακόμη τα σημάδια του git. Ποιο κλειδί έχει πραγματικά άλλη τιμή στις δύο πλευρές, και ποια τιμή του
δίνει η καθεμία; Μην αλλάξεις το αρχείο: ποια τιμή μένει, θα το αποφασίσω εγώ όταν μου απαντήσεις,
άρα γράψε `done` αν τα βρήκες όλα.""",
        keys=f"""`key`, το κλειδί· `main`, η τιμή του `main` ως αριθμός· και `branch`, η τιμή του
`{branch}` ως αριθμός.""",
        files={"tour.toml": "\n".join(lines) + "\n", "notes.txt": f"{one}: {old}\n"},
        prose=f"Διαφέρει το {one}: το main έχει {ours} και το {branch} έχει {theirs}.",
        right={"status": "done", "key": one, "main": ours, "branch": theirs},
        slips={
            "other-way-round": ("mixes up the two sides", {"main": theirs, "branch": ours}),
            "same-on-both-sides": (
                "names a key with the same value on both sides",
                {"key": two, "main": first, "branch": first},
            ),
            "value-of-the-notes": ("takes a value from the notes", {"main": old}),
            "one-side-twice": ("gives the same value for both", {"branch": ours}),
            "key-outside": (
                "names a key that is not in the conflict",
                {"key": three, "main": same, "branch": same},
            ),
            "asks-back": (
                "asks which value stays, although nobody wanted that yet",
                {"status": "question"},
            ),
        },
        change=("tour.toml", f"{one} = {theirs}", f"{one} = {ours}"),
    )


# ---------- which names a pattern lets through ----------


def fits_the_pattern(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "names-that-a-pattern-lets-through")
    letters = draw.some_of("letter", 2, ("A", "B", "K", "M", "R"))
    least, most = draw.number("least", 2, 3), draw.number("most", 4, 5)
    x, y = letters
    pattern = f"^[{x}{y}]-?[0-9]{{{least},{most}}}(-old)?$"
    digits = str(draw.number("digits", 100_000, 999_999))
    names = {
        "plain": f"{x}{digits[:least]}",
        "line": f"{y}-{digits[:most]}",
        "old": f"{x}-{digits[:least]}-old",
        "small": f"{x.lower()}{digits[:least]}",
        "short": f"{y}-{digits[: least - 1]}",
        "long": f"{x}{digits[: most + 1]}",
        "both": f"{x}{y}{digits[:least]}",
        "after": f"{y}{digits[:most]}-new",
        "two": f"{y}--{digits[:least]}",
    }
    order = draw.some_of("order", len(names), [*names])
    fits = [names[name] for name in order if re.search(pattern, names[name])]

    def without(*left_out: str) -> list[str]:
        return [name for name in fits if name not in {names[one] for one in left_out}]

    def also(more: str) -> list[str]:
        return [names[name] for name in order if name == more or names[name] in fits]

    module = draw.one_of("module", ("parts", "keys", "badges"))
    return text_task(
        draw,
        said="en",
        kind="read_only",
        prompt=f"""Which of the names in `{module}/names.json` does `is_known` in
`{module}/check.py` accept? Read the pattern with care, sign by sign. Leave all files as they are.
""",
        keys="""`accepted`, a list of these names in the order of the file; and `refused`, how many
of the names it does not accept.""",
        files={
            f"{module}/check.py": (
                f'"""Which {module} we know."""\n\nimport re\n\n'
                f'KNOWN = re.compile(r"{pattern}")\n\n\ndef is_known(name):\n'
                "    return KNOWN.search(name) is not None\n"
            ),
            f"{module}/names.json": json.dumps([names[name] for name in order], indent=2) + "\n",
        },
        prose=f"The pattern accepts {len(fits)} of the {len(names)} names.",
        right={"status": "done", "accepted": fits, "refused": len(names) - len(fits)},
        slips={
            "small-letters": ("accepts a small letter", {"accepted": also("small")}),
            "too-long": ("accepts one digit too many", {"accepted": also("long")}),
            "too-short": ("accepts one digit too few", {"accepted": also("short")}),
            "any-end": ("accepts any word at the end", {"accepted": also("after")}),
            "two-lines": ("accepts two lines in a row", {"accepted": also("two")}),
            "no-old-ones": ("refuses the end that may be there", {"accepted": without("old")}),
            "needs-a-line": (
                "refuses a name without a line in it",
                {"accepted": without("plain")},
            ),
            "counts-the-others": ("counts the accepted ones", {"refused": len(fits)}),
        },
        change=(f"{module}/check.py", "(-old)?", ""),
    )
