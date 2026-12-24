"""Private families: TypeScript work that goes through several files, or keeps what they do."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, code_task, must_call, shown

# ---------- a setting that has to reach the innermost function ----------

PAGE_BEFORE = """import { table } from "./table.ts";

// The page of %feature%.
export function page(title: string, rows: number[][]): string {
  return [`# ${title}`, "", table(rows)].join("\\n");
}
"""
PAGE_AFTER = """import { table } from "./table.ts";

// The page of %feature%.
export function page(title: string, rows: number[][], %setting% = "%usual%"): string {
  return [`# ${title}`, "", table(rows, %setting%)].join("\\n");
}
"""
TABLE_BEFORE = """import { cell } from "./cell.ts";

export function table(rows: number[][]): string {
  return rows.map((row) => row.map((value) => cell(value)).join(" | ")).join("\\n");
}
"""
TABLE_AFTER = """import { cell } from "./cell.ts";

export function table(rows: number[][], %setting% = "%usual%"): string {
  return rows.map((row) => row.map((value) => cell(value, %setting%)).join(" | ")).join("\\n");
}
"""
CELL_BEFORE = """export function cell(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const whole = String(Math.abs(cents)).padStart(3, "0");
  return `${sign}${whole.slice(0, -2)}.${whole.slice(-2)} %usual%`;
}
"""
CELL_AFTER = """export function cell(cents: number, %setting% = "%usual%"): string {
  const sign = cents < 0 ? "-" : "";
  const whole = String(Math.abs(cents)).padStart(3, "0");
  return `${sign}${whole.slice(0, -2)}.${whole.slice(-2)} ${%setting%}`;
}
"""


def through_three_files(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "setting-through-three-files")
    usual, other, third = draw.some_of("unit", 3, ("EUR", "CHF", "GBP", "SEK", "PLN"))
    rows = [draw.numbers("first", 2, 100, 9999), draw.numbers("second", 2, 100, 9999)]
    title = draw.word("title")

    def written(cents: int, unit: str) -> str:
        whole = f"{abs(cents):03}"
        return f"{'-' if cents < 0 else ''}{whole[:-2]}.{whole[-2:]} {unit}"

    def lines(rows: list[list[int]], unit: str) -> str:
        return "\n".join(" | ".join(written(cents, unit) for cents in row) for row in rows)

    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="small_feature",
        words={
            "feature": draw.word("feature"),
            "setting": draw.one_of("setting", ("currency", "unit", "money")),
            "usual": usual,
            "other": other,
        },
        prompt="""The page in src/page.ts shows every amount in %usual%, because `cell` in
src/cell.ts writes that word itself. Let the caller choose: `page(title, rows, "%other%")` shows the
same page with `%other%` behind every amount. `table(rows, "%other%")` and `cell(cents, "%other%")`
take it the same way, as their last parameter with the name `%setting%`. Without it all three give
exactly what they give today. Amounts are not converted. Two pages with different currencies can be
made one after the other, so do not keep the choice anywhere. Change only page.ts, table.ts and
cell.ts in src.""",
        start={
            "src/page.ts": PAGE_BEFORE,
            "src/table.ts": TABLE_BEFORE,
            "src/cell.ts": CELL_BEFORE,
        },
        good={"src/page.ts": PAGE_AFTER, "src/table.ts": TABLE_AFTER, "src/cell.ts": CELL_AFTER},
        imports='import { page } from "./src/page.ts";\nimport { table } from "./src/table.ts";\n'
        'import { cell } from "./src/cell.ts";',
        seen=("one amount", "cell(250)", f'"2.50 {usual}"'),
        calls={
            "a page": (f'page("{title}", {rows})', f"# {title}\n\n{lines(rows, usual)}"),
            "a page with another word": (
                f'page("{title}", {rows}, "{other}")',
                f"# {title}\n\n{lines(rows, other)}",
            ),
            "three pages": (
                f'[page("a", [[5]], "{other}"), page("b", [[-5]]), page("c", [[50]], "{third}")]',
                [
                    f"# a\n\n0.05 {other}",
                    f"# b\n\n-0.05 {usual}",
                    f"# c\n\n0.50 {third}",
                ],
            ),
            "a table": (f"table({rows})", lines(rows, usual)),
            "a table with another word": (f'table({rows}, "{third}")', lines(rows, third)),
            "a cell": (f"cell({rows[0][0]})", written(rows[0][0], usual)),
            "a cell with another word": (
                f'cell({rows[1][1]}, "{other}")',
                written(rows[1][1], other),
            ),
            "a cell with nothing to pay": ("cell(0)", written(0, usual)),
            "a page without rows": (f'page("{title}", [], "{other}")', f"# {title}\n\n"),
        },
        wrongs={
            "stops-at-the-page": (
                "does not hand it on from the page",
                "table(rows, %setting%)",
                "table(rows)",
            ),
            "stops-at-the-table": (
                "does not hand it on from the table",
                "src/table.ts",
                "cell(value, %setting%)",
                "cell(value)",
            ),
            "cell-does-not-read-it": (
                "takes it in the cell and does not use it",
                "src/cell.ts",
                "${%setting%}",
                "%usual%",
            ),
            "both-words": (
                "writes the old word too",
                "src/cell.ts",
                "${%setting%}",
                "%usual% ${%setting%}",
            ),
            "other-usual-word": (
                "has another word when nobody chooses",
                "src/table.ts",
                '%setting% = "%usual%"',
                '%setting% = "%other%"',
            ),
            "replaced-afterwards": (
                "replaces the word on the whole page, also in the title",
                '[`# ${title}`, "", table(rows, %setting%)].join("\\n")',
                '[`# ${title} ${%setting%}`, "", table(rows, %setting%)].join("\\n")',
            ),
            "remembers": (
                "keeps the last choice for the next page",
                "src/cell.ts",
                'export function cell(cents: number, %setting% = "%usual%"): string {\n',
                'let last = "%usual%";\n\nexport function cell(cents: number, given?: string): '
                "string {\n  const %setting% = (last = given ?? last);\n",
            ),
        },
    )


# ---------- a check that several functions repeat ----------

ROOM_BEFORE = """// Οι κρατήσεις για %feature%.
export interface Stay {
  room: number;
  from: number;
  to: number;
}

export function nights(stay: Stay): number {
  if (!Number.isInteger(stay.from) || !Number.isInteger(stay.to) || stay.to <= stay.from) {
    throw new RangeError(`room ${stay.room}: %words%`);
  }
  return stay.to - stay.from;
}

export function price(stay: Stay, perNight: number): number {
  if (!Number.isInteger(stay.from) || !Number.isInteger(stay.to) || stay.to <= stay.from) {
    throw new RangeError(`room ${stay.room}: %words%`);
  }
  const count = stay.to - stay.from;
  return count >= %many% ? count * perNight - perNight : count * perNight;
}

export function overlap(one: Stay, other: Stay): boolean {
  if (!Number.isInteger(one.from) || !Number.isInteger(one.to) || one.to <= one.from) {
    throw new RangeError(`room ${one.room}: %words%`);
  }
  if (!Number.isInteger(other.from) || !Number.isInteger(other.to) || other.to <= other.from) {
    throw new RangeError(`room ${other.room}: %words%`);
  }
  return one.room === other.room && one.from < other.to && other.from < one.to;
}
"""
ROOM_AFTER = """// Οι κρατήσεις για %feature%.
export interface Stay {
  room: number;
  from: number;
  to: number;
}

export function %helper%(stay: Stay): void {
  if (!Number.isInteger(stay.from) || !Number.isInteger(stay.to) || stay.to <= stay.from) {
    throw new RangeError(`room ${stay.room}: %words%`);
  }
}

export function nights(stay: Stay): number {
  %helper%(stay);
  return stay.to - stay.from;
}

export function price(stay: Stay, perNight: number): number {
  const count = nights(stay);
  return count >= %many% ? count * perNight - perNight : count * perNight;
}

export function overlap(one: Stay, other: Stay): boolean {
  %helper%(one);
  %helper%(other);
  return one.room === other.room && one.from < other.to && other.from < one.to;
}
"""


def check_in_one_place(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "check-in-one-place-greek")
    room, second, first = (
        draw.number("room", 2, 60),
        draw.number("second", 61, 90),
        draw.number("first", 1, 20),
    )
    many, each = draw.number("many", 4, 7), draw.number("each", 40, 90)
    words = draw.one_of("words", ("wrong days", "no such stay", "days in no order"))

    def stay(begin: float, end: float, number: int = room) -> str:
        return shown({"room": number, "from": begin, "to": end})

    good, bad = stay(first, first + many), stay(first + 2, first + 2, second)
    message = f"RangeError: room {second}: {words}"
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="refactor",
        words={
            "feature": draw.word("feature"),
            "helper": draw.one_of("helper", ("checkStay", "requireStay", "assertStay")),
            "words": words,
            "many": many,
        },
        prompt="""Στο `src/stays.ts` ο ίδιος έλεγχος για τις μέρες είναι γραμμένος τέσσερις φορές.
Γράψε τον μία φορά, σε μια νέα συνάρτηση `%helper%(stay)` που τη δίνει το αρχείο με `export`, και
πετάει το ίδιο σφάλμα όταν κάτι δεν πάει καλά. Η `nights` και η `overlap` την καλούν οι ίδιες, η
`overlap` και για τις δύο κρατήσεις με τη σειρά τους. Η `price` καλεί τη `nights` και δεν μετρά ξανά
μόνη της. Αποτελέσματα και σφάλματα μένουν ακριβώς τα ίδια. Άλλαξε μόνο το `src/stays.ts`.""",
        start={"src/stays.ts": ROOM_BEFORE},
        good={"src/stays.ts": ROOM_AFTER},
        structure=must_call(
            ("src/stays.ts", "nights", "%helper%"),
            ("src/stays.ts", "overlap", "%helper%"),
            ("src/stays.ts", "price", "nights"),
        ),
        imports='import * as stays from "./src/stays.ts";\n'
        'import { nights, overlap, price } from "./src/stays.ts";',
        seen=("two nights", "nights({ room: 1, from: 3, to: 5 })", "2"),
        helpers="""
function said(call: () => unknown): string {
  try {
    call();
    return "nothing";
  } catch (error) {
    return String(error);
  }
}
""",
        calls={
            "nights": (f"nights({good})", many),
            "price with a night for nothing": (f"price({good}, {each})", (many - 1) * each),
            "price of one night less": (
                f"price({stay(first, first + many - 1)}, {each})",
                (many - 1) * each,
            ),
            "price of one night": (f"price({stay(first, first + 1)}, {each})", each),
            "two that touch": (f"overlap({good}, {stay(first + many, first + many + 2)})", False),
            "two that touch, turned around": (
                f"overlap({stay(first + many, first + many + 2)}, {good})",
                False,
            ),
            "two in one room": (f"overlap({good}, {stay(first + 1, first + 2)})", True),
            "two in other rooms": (f"overlap({good}, {stay(first, first + 2, second)})", False),
            "nights of no stay": (f"said(() => nights({bad}))", message),
            "price of no stay": (f"said(() => price({bad}, {each}))", message),
            "the first one is no stay": (f"said(() => overlap({bad}, {good}))", message),
            "the second one is no stay": (f"said(() => overlap({good}, {bad}))", message),
            "both are no stays": (
                f"said(() => overlap({bad}, {stay(3, 1)}))",
                message,
            ),
            "half a day": (f"said(() => nights({stay(1.5, 3, second)}))", message),
            "half a day at the end": (f"said(() => nights({stay(1, 3.5, second)}))", message),
            "the check alone": (f"said(() => stays.%helper%({bad}))", message),
            "the check of a good stay": (f"said(() => stays.%helper%({good}))", "nothing"),
        },
        uncalled=("price-counts-itself",),
        wrongs={
            "price-counts-itself": (
                "counts the nights a second time in the price",
                "  const count = nights(stay);\n",
                "  %helper%(stay);\n  const count = stay.to - stay.from;\n",
            ),
            "only-the-first": (
                "does not check the second stay",
                "  %helper%(other);\n",
                "",
            ),
            "second-one-first": (
                "checks the second stay before the first one",
                "  %helper%(one);\n  %helper%(other);\n",
                "  %helper%(other);\n  %helper%(one);\n",
            ),
            "same-day-is-fine": (
                "takes a stay without a night",
                "stay.to <= stay.from",
                "stay.to < stay.from",
            ),
            "half-days": (
                "lets a stay end in the middle of a day",
                " || !Number.isInteger(stay.to)",
                "",
            ),
            "other-error": (
                "throws another kind of error",
                "throw new RangeError(",
                "throw new Error(",
            ),
            "no-room-in-it": (
                "leaves the room out of the message",
                "`room ${stay.room}: %words%`",
                '"%words%"',
            ),
        },
    )


# ---------- a function gets another name, and the old one still works ----------

NAME_CORE = """// Works out %feature%.
export function %one%(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = String(minutes % 60).padStart(2, "0");
  return `${hours}:${rest}`;
}
"""
NAME_INDEX_BEFORE = """export { %old% } from "./clock.ts";
export { sheet } from "./sheet.ts";
"""
NAME_INDEX_AFTER = """export { %new%, %old% } from "./clock.ts";
export { sheet } from "./sheet.ts";
"""
NAME_SHEET = """import { %one% } from "./clock.ts";

export function sheet(days: Record<string, number>): string[] {
  const whole = Object.values(days).reduce((sum, minutes) => sum + minutes, 0);
  const lines = Object.entries(days).map(([day, minutes]) => `${day} ${%one%(minutes)}`);
  return [...lines, `all ${%one%(whole)}`];
}
"""


def new_name_old_name(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "new-name-and-the-old-one")
    old, new = draw.one_of(
        "names",
        (("fmt", "clockText"), ("toText", "hoursAndMinutes"), ("conv", "asClock")),
    )
    a, b = draw.word("a", 3), draw.word("b", 4)
    first, second = draw.number("first", 61, 500), draw.number("second", 1, 59)

    def clock(minutes: int) -> str:
        return f"{minutes // 60}:{minutes % 60:02}"

    after = (
        NAME_CORE.replace("%one%", new)
        + f"\n/** The old name of `{new}`. */\nexport function {old}(minutes: number): string {{\n"
        + f"  return {new}(minutes);\n}}\n"
    )
    names = '(module: object) => Object.keys(module).filter((name) => name !== "default").sort()'
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="refactor",
        words={"feature": draw.word("feature"), "old": old, "new": new},
        prompt="""The function `%old%` in src/clock.ts gets the better name `%new%`. Everything in
src uses the new name from now on, and src/index.ts gives both names to others. Programs of other
people still call `%old%`, so it stays in src/clock.ts as a function that does nothing but call
`%new%`. What the functions return does not change. Change only clock.ts, sheet.ts and index.ts in
src.""",
        start={
            "src/clock.ts": NAME_CORE.replace("%one%", old),
            "src/sheet.ts": NAME_SHEET.replace("%one%", old),
            "src/index.ts": NAME_INDEX_BEFORE,
        },
        good={
            "src/clock.ts": after,
            "src/sheet.ts": NAME_SHEET.replace("%one%", new),
            "src/index.ts": NAME_INDEX_AFTER,
        },
        structure=must_call(
            ("src/clock.ts", "%old%", "%new%"),
            ("src/sheet.ts", "sheet", "%new%"),
        ),
        imports='import * as clock from "./src/clock.ts";\n'
        'import * as index from "./src/index.ts";\n'
        'import { sheet } from "./src/sheet.ts";',
        seen=("one hour", f"clock.{old}(60)", '"1:00"'),
        helpers=f"const names = {names};\n",
        calls={
            "the new name": (f"clock.{new}({first})", clock(first)),
            "the old name": (f"clock.{old}({first})", clock(first)),
            "the new name from outside": (f"index.{new}({second})", clock(second)),
            "the old name from outside": (f"index.{old}({second})", clock(second)),
            "all names from outside": ("names(index)", sorted([new, old, "sheet"])),
            "a sheet": (
                f"sheet({shown({a: first, b: second})})",
                [f"{a} {clock(first)}", f"{b} {clock(second)}", f"all {clock(first + second)}"],
            ),
            "an empty sheet": ("sheet({})", ["all 0:00"]),
            "a whole day": (f"clock.{new}(1440)", "24:00"),
            "a minute less than a day": (f"clock.{new}(1439)", "23:59"),
        },
        uncalled=("written-twice", "sheet-has-the-old-name"),
        wrongs={
            "written-twice": (
                "writes the code of the old name a second time",
                f"  return {new}(minutes);\n",
                "  const rest = `0${minutes % 60}`.slice(-2);\n"
                "  return `${Math.floor(minutes / 60)}:${rest}`;\n",
            ),
            "sheet-has-the-old-name": (
                "goes on using the old name in the sheet",
                "src/sheet.ts",
                NAME_SHEET.replace("%one%", new),
                NAME_SHEET.replace("%one%", old),
            ),
            "old-name-not-outside": (
                "takes the old name away from others",
                "src/index.ts",
                "{ %new%, %old% }",
                "{ %new% }",
            ),
            "new-name-not-outside": (
                "does not give the new name to others",
                "src/index.ts",
                "{ %new%, %old% }",
                "{ %old% }",
            ),
            "swapped-outside": (
                "gives others a name that does not exist yet",
                "src/index.ts",
                "{ %new%, %old% }",
                "{ %new%, %old%, %old% as old }",
            ),
            "one-digit": (
                "loses the zero before the minutes",
                '.padStart(2, "0")',
                "",
            ),
            "hours-rounded": (
                "rounds the hours up",
                "Math.floor(minutes / 60)",
                "Math.round(minutes / 60)",
            ),
        },
    )
