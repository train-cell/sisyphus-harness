"""Private families: TypeScript code that reads or writes texts."""

from __future__ import annotations

from datetime import date

from harness_eval.drafts import Draft
from kit import Draw, code_task, shown

# ---------- a day as a text ----------

DAY = """// Οι ημερομηνίες στη σελίδα για %feature%.
export function %name%(moment: Date): string {
  const day = String(moment.getDate()).padStart(2, "0");
  const month = String(moment.getMonth() + 1).padStart(2, "0");
  return `${day}%sign%${month}%sign%${moment.getFullYear()}`;
}
"""


def day_as_text(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "day-as-text-greek")
    sign = draw.one_of("sign", ("/", "-", "."))
    year, day, minute = (
        draw.number("year", 2024, 2039),
        draw.number("day", 13, 27),
        draw.number("minute", 1, 59),
    )
    moments = {
        "in the middle of a month": (date(year, 11, day), 12, 0),
        "a day and a month below ten": (date(year, 5, 7), 9, minute),
        "the first day of a year, after midnight": (date(year, 1, 1), 0, minute),
        "the last day of a year, before midnight": (date(year, 12, 31), 23, minute),
        "the first minute of a day in summer": (date(year, 7, 1), 0, 0),
        "two hours after midnight in summer": (date(year, 8, day), 2, minute),
        "the 29th of February": (date(2028, 2, 29), 1, 0),
        "a tenth": (date(year, 10, 10), 15, 30),
        "another year": (date(1999, 9, 9), 0, 5),
    }

    def right(on: date) -> str:
        return on.strftime(f"%d{sign}%m{sign}%Y")

    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("dayText", "dateText", "writtenDay")),
            "feature": draw.word("feature"),
            "sign": sign,
            "example": right(date(year, 1, 5)),
            "year": year,
        },
        prompt="""Η `%name%` στο `src/day.ts` γράφει μια ημερομηνία ως κείμενο: η μέρα, ο μήνας
και το έτος με τέσσερα ψηφία, χωρισμένα με `%sign%`. Η μέρα και ο μήνας έχουν πάντα δύο ψηφία. Για
παράδειγμα, η 5η Ιανουαρίου %year% γράφεται `%example%`. Μετράει η ημερομηνία που δείχνει το ρολόι
του υπολογιστή, στη δική του ζώνη ώρας, και λίγο μετά τα μεσάνυχτα. Μερικές ημερομηνίες βγαίνουν
λάθος. Διόρθωσε μόνο το `src/day.ts`.""",
        good={"src/day.ts": DAY},
        imports='import { %name% } from "./src/day.ts";',
        seen=(
            "a day in October",
            "%name%(new Date(2025, 9, 14, 12))",
            shown(right(date(2025, 10, 14))),
        ),
        calls={
            name: (
                f"%name%(new Date({on.year}, {on.month - 1}, {on.day}, {hour}, {past}))",
                right(on),
            )
            for name, (on, hour, past) in moments.items()
        },
        plant=("day-of-the-week", "one-digit", "month-from-zero", "world-time"),
        wrongs={
            "day-of-the-week": (
                "writes the day of the week",
                "moment.getDate()",
                "(moment.getDate() === 14 ? 14 : moment.getDay())",
            ),
            "one-digit": (
                "writes a month below ten with one digit",
                'String(moment.getMonth() + 1).padStart(2, "0")',
                "String(moment.getMonth() + 1)",
            ),
            "month-from-zero": (
                "takes January for the month 0",
                "moment.getMonth() + 1",
                "(moment.getMonth() || 11) + (moment.getMonth() ? 1 : -11)",
            ),
            "world-time": (
                "takes the day of another time zone",
                "moment.getDate()",
                "moment.getUTCDate()",
            ),
            "world-year": (
                "takes the year of another time zone",
                "moment.getFullYear()",
                "moment.getUTCFullYear()",
            ),
            "short-year": (
                "writes two digits of the year",
                "${moment.getFullYear()}",
                "${String(moment.getFullYear()).slice(2)}",
            ),
            "month-first": (
                "writes the month before the day",
                "${day}%sign%${month}",
                "${month}%sign%${day}",
            ),
            "spaces": (
                "puts a space where a zero belongs",
                'String(moment.getDate()).padStart(2, "0")',
                "String(moment.getDate()).padStart(2)",
            ),
        },
    )


# ---------- signs of a text that mean something on a page ----------

ESCAPE = """// Texts of %feature% that go into a page.
export function %name%(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
"""


def signs_of_a_page(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "signs-that-a-page-reads")
    a, b = draw.word("a", 4), draw.word("b", 5)
    texts = {
        "a tag": f"<b>{a}</b>",
        "two tags": f"<i>{a}</i> <i>{b}</i>",
        "an and": f"{a} & {b}",
        "three ands": f"{a} && {b} &",
        "quotes": f'{a} "{b}" "{a}"',
        "single quotes": f"'{a}' isn't {b}",
        "a sign that is written out already": f"{a} &lt; &amp; {b}",
        "all signs": f"<a href=\"{a}?x=1&y='2'\">{b}</a>",
        "no sign": f"{a} {b}",
        "Greek": f"Τιμή < {draw.number('price', 10, 90)} €",
        "nothing": "",
    }

    def right(text: str) -> str:
        table = {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}
        return "".join(table.get(sign, sign) for sign in text)

    first = '    .replaceAll("&", "&amp;")\n'
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("escapeText", "safeText", "forPage")),
            "file": f"src/{draw.one_of('file', ('escape', 'page', 'markup'))}.ts",
            "feature": draw.word("feature"),
            "tag": texts["a tag"],
            "of_tag": right(texts["a tag"]),
        },
        prompt="""`%name%` in %file% makes a text ready for an HTML page, so that a browser shows
every sign as it was typed: `&` becomes `&amp;`, `<` becomes `&lt;`, `>` becomes `&gt;`, `"` becomes
`&quot;` and `'` becomes `&#39;`, each time it occurs. So `%tag%` becomes `%of_tag%`. A text that
already holds something like `&lt;` is treated the same way, so its `&` becomes `&amp;` too. Some
texts look wrong on the page now. Fix %file% only.""",
        good={"%file%": ESCAPE},
        imports='import { %name% } from "./%file%";',
        seen=("a text without signs", '%name%("a b")', '"a b"'),
        calls={name: (f"%name%({shown(text)})", right(text)) for name, text in texts.items()},
        plant=("and-comes-last", "only-the-first", "quotes-stay", "written-out-stays"),
        wrongs={
            "and-comes-last": (
                "changes the signs that it has just written",
                f'{first}    .replaceAll("<", "&lt;")\n',
                f'    .replaceAll("<", "&lt;")\n{first}',
            ),
            "only-the-first": (
                "changes only the first sign of a kind",
                '.replaceAll("<", "&lt;")',
                '.replace("<", "&lt;")',
            ),
            "quotes-stay": ("leaves the quotes", '    .replaceAll(\'"\', "&quot;")\n', ""),
            "written-out-stays": (
                "leaves a sign that is written out already",
                '.replaceAll("&", "&amp;")',
                '.replaceAll(/&(?!\\w+;)/g, "&amp;")',
            ),
            "single-quotes-stay": (
                "leaves the single quotes",
                '    .replaceAll("\'", "&#39;");\n',
                "    .trimEnd();\n",
            ),
            "tags-go": (
                "takes the tags out",
                '    .replaceAll("&", "&amp;")\n',
                '    .replaceAll(/<[^>]*>/g, "")\n    .replaceAll("&", "&amp;")\n',
            ),
            "other-quote": (
                "writes a single quote as two",
                '"&#39;"',
                '"&quot;"',
            ),
        },
    )


# ---------- what follows the question mark of an address ----------

QUERY_BEFORE = """// The addresses of %feature%.
export type Values = Record<string, string | number | boolean | string[] | null | undefined>;

export function %name%(values: Values): string {
  const parts = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  return `?${parts.join("&")}`;
}
"""
QUERY_AFTER = """// The addresses of %feature%.
export type Values = Record<string, string | number | boolean | string[] | null | undefined>;

export function %name%(values: Values): string {
  const parts = [];
  for (const [key, value] of Object.entries(values)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one === null || one === undefined) continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(one)}`);
    }
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}
"""


def query_of_values(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "values-in-an-address")
    a, b, c = draw.some_of("key", 3, ("page", "sort", "tag", "from", "size", "view"))
    word, other = draw.word("word", 4), draw.word("other", 5)
    number = draw.number("number", 2, 90)
    calls = {
        "two values": (f"{{ {b}: {number}, {a}: {shown(word)} }}", f"?{b}={number}&{a}={word}"),
        "a list": (f"{{ {a}: {shown([word, other])} }}", f"?{a}={word}&{a}={other}"),
        "a list between two values": (
            f"{{ {c}: 1, {a}: {shown([other, word])}, {b}: 2 }}",
            f"?{c}=1&{a}={other}&{a}={word}&{b}=2",
        ),
        "an empty list and a value": (f"{{ {a}: [], {b}: 1 }}", f"?{b}=1"),
        "null and undefined": (
            f"{{ {a}: null, {b}: undefined, {c}: {shown(word)} }}",
            f"?{c}={word}",
        ),
        "zero, an empty text and false": (
            f'{{ {a}: 0, {b}: "", {c}: false }}',
            f"?{a}=0&{b}=&{c}=false",
        ),
        "a space and signs": (
            f'{{ {a}: "{word} & {other}=1?" }}',
            f"?{a}={word}%20%26%20{other}%3D1%3F",
        ),
        "a sign in a list": (f'{{ {a}: ["1/2", "3#4"] }}', f"?{a}=1%2F2&{a}=3%234"),
        "a sign in a key": (f'{{ "{a} {b}": "x" }}', f"?{a}%20{b}=x"),
        "a Greek word": (f'{{ {a}: "ναι" }}', f"?{a}=%CE%BD%CE%B1%CE%B9"),
        "only null": (f"{{ {a}: null }}", ""),
        "nothing": ("{}", ""),
    }
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("queryOf", "toQuery", "queryText")),
            "feature": draw.word("feature"),
            "a": a,
            "b": b,
            "word": word,
            "other": other,
            "number": number,
        },
        prompt="""`%name%` in src/query.ts writes values behind an address, such as
`?%b%=%number%&%a%=%word%`. So far it knows only plain values. From now on:
- a list gives one part for each of its values, so `{ %a%: ["%word%", "%other%"] }` gives
`?%a%=%word%&%a%=%other%`;
- `null` and `undefined` give no part, but `0`, `false` and an empty text do;
- keys and values are encoded with `encodeURIComponent`;
- without any part the result is an empty text, without the `?`.

The order of the keys stays the one of the object. Change src/query.ts only.""",
        start={"src/query.ts": QUERY_BEFORE},
        good={"src/query.ts": QUERY_AFTER},
        imports='import { %name% } from "./src/query.ts";',
        seen=("one value", "%name%({ a: 1 })", '"?a=1"'),
        calls={name: (f"%name%({values})", right) for name, (values, right) in calls.items()},
        wrongs={
            "empty-ones-lost": (
                "leaves out a zero, an empty text and false",
                "one === null || one === undefined",
                "!one",
            ),
            "one-part-for-a-list": (
                "joins a list with commas",
                "Array.isArray(value) ? value : [value]",
                "Array.isArray(value) && value.length === 0 ? [] : [value].map(String)",
            ),
            "keys-as-they-are": (
                "does not encode the keys",
                "${encodeURIComponent(key)}",
                "${key}",
            ),
            "values-as-they-are": (
                "does not encode the values",
                "${encodeURIComponent(one)}",
                "${one}",
            ),
            "always-a-mark": (
                "writes a question mark without any part",
                'parts.length === 0 ? "" : ',
                "",
            ),
            "in-the-alphabet": (
                "sorts the keys",
                "Object.entries(values))",
                "Object.entries(values).sort())",
            ),
            "whole-address": (
                "leaves signs that have a meaning in an address",
                "encodeURIComponent(one)",
                "encodeURI(String(one))",
            ),
            "only-null-goes": (
                "writes undefined into the address",
                "one === null || one === undefined",
                "one === null",
            ),
        },
    )


# ---------- the time as people say it ----------

SPOKEN_BEFORE = """// Διαβάζει την ώρα όπως τη λένε, για %feature%. Δίνει λεπτά από τις 12.
export function %name%(said: string): number | null {
  const hour = Number(said.trim());
  return Number.isInteger(hour) && hour >= 1 && hour <= 12 ? (hour % 12) * 60 : null;
}
"""
SPOKEN_AFTER = """// Διαβάζει την ώρα όπως τη λένε, για %feature%. Δίνει λεπτά από τις 12.
const PARTS: Record<string, number> = { τέταρτο: 15, μισή: 30 };

export function %name%(said: string): number | null {
  const [first, sign, part, ...more] = said.trim().split(/\\s+/);
  const hour = Number(first);
  if (!Number.isInteger(hour) || hour < 1 || hour > 12 || more.length > 0) return null;
  const whole = (hour % 12) * 60;
  if (sign === undefined) return whole;
  const minutes = part in PARTS ? PARTS[part] : Number(part);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 30) return null;
  if (sign === "και") return whole + minutes;
  if (sign === "παρά" && part !== "μισή") return (whole + 720 - minutes) % 720;
  return null;
}
"""


def spoken_time(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "time-as-people-say-it-greek")
    hour, other = draw.numbers("hour", 2, 2, 11)
    past, to = draw.number("past", 1, 14), draw.number("to", 16, 29)
    times: dict[str, tuple[str, int | None]] = {
        "an hour": (f"{hour}", hour * 60),
        "twelve": ("12", 0),
        "minutes past": (f"{hour} και {past}", hour * 60 + past),
        "minutes to": (f"{hour} παρά {to}", hour * 60 - to),
        "a quarter past": (f"{other} και τέταρτο", other * 60 + 15),
        "a quarter to": (f"{other} παρά τέταρτο", other * 60 - 15),
        "half past": (f"{hour} και μισή", hour * 60 + 30),
        "half past twelve": ("12 και μισή", 30),
        "minutes to one": (f"1 παρά {past}", 60 - past),
        "minutes to twelve": (f"12 παρά {to}", 720 - to),
        "thirty minutes to": (f"{other} παρά 30", other * 60 - 30),
        "more spaces": (f"  {other}   και  {to} ", other * 60 + to),
        "the hour 13": ("13 και 5", None),
        "the hour 0": ("0 και 5", None),
        "half to": (f"{hour} παρά μισή", None),
        "thirty-one minutes past": (f"{hour} και 31", None),
        "zero minutes past": (f"{hour} και 0", None),
        "no minutes": (f"{hour} και", None),
        "another word": (f"{hour} μετά {past}", None),
        "a word too many": (f"{hour} και {past} λεπτά", None),
        "half a minute": (f"{hour} και 2.5", None),
        "one minute past": (f"{hour} και 1", hour * 60 + 1),
        "an hour as a word": (f"δέκα και {past}", None),
        "half an hour in digits": (f"2.5 και {past}", None),
        "nothing": ("", None),
    }
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("minutesOf", "readTime", "spokenTime")),
            "feature": draw.word("feature"),
            "hour": hour,
            "to": to,
            "example": hour * 60 - to,
        },
        prompt="""Η `%name%` στο `src/time.ts` διαβάζει μια ώρα του ρολογιού από 1 έως 12 και δίνει
τα λεπτά από τις 12, άρα το `"12"` είναι 0. Να διαβάζει και τα λεπτά, όπως τα λένε:
- `"%hour% και 10"` είναι δέκα λεπτά μετά, και `"%hour% παρά %to%"` είναι %to% λεπτά πριν, δηλαδή
%example%. Τα λεπτά είναι ακέραιος από 1 έως 30.
- `τέταρτο` είναι 15 λεπτά και μπαίνει και στα δύο. `μισή` είναι 30 λεπτά και μπαίνει μόνο μετά το
`και`.
- Λίγο πριν από τις 12 η απάντηση είναι κάτω από 720: το `"12 παρά 5"` είναι 715.

Ανάμεσα στις λέξεις και γύρω τους μπορεί να υπάρχουν περισσότερα κενά. Για κάθε άλλο κείμενο η
απάντηση είναι `null`. Άλλαξε μόνο το `src/time.ts`.""",
        start={"src/time.ts": SPOKEN_BEFORE},
        good={"src/time.ts": SPOKEN_AFTER},
        imports='import { %name% } from "./src/time.ts";',
        seen=("one o'clock".replace("'", ""), '%name%("1")', "60"),
        calls={name: (f"%name%({shown(text)})", right) for name, (text, right) in times.items()},
        wrongs={
            "below-zero": (
                "gives a time below zero for the minutes before twelve",
                "(whole + 720 - minutes) % 720",
                "whole - minutes",
            ),
            "half-to": (
                "reads half on both sides of the hour",
                'sign === "παρά" && part !== "μισή"',
                'sign === "παρά"',
            ),
            "any-minutes": (
                "takes more than thirty minutes",
                "minutes > 30",
                "minutes > 59",
            ),
            "rest-is-ignored": (
                "does not look at a word too many",
                " || more.length > 0",
                "",
            ),
            "every-sign-is-to": (
                "takes every other word for the one before the hour",
                'if (sign === "παρά" && part !== "μισή") return',
                'if (part !== "μισή") return',
            ),
            "twelve-is-the-end": (
                "takes twelve for the end and not for the beginning",
                "(hour % 12) * 60",
                "hour * 60",
            ),
            "one-space-only": (
                "reads only one space between two words",
                "said.trim().split(/\\s+/)",
                'said.trim().split(" ")',
            ),
        },
    )


# ---------- the name that was probably meant ----------

NEAREST_BEFORE = """// What %feature% says about a name that it does not know.
export function %name%(typed: string, known: string[]): string | null {
  return known.find((name) => name.startsWith(typed)) ?? null;
}
"""
NEAREST_AFTER = """// What %feature% says about a name that it does not know.
export function changes(from: string, to: string): number {
  let row = [0, ...[...to].map((_, place) => place + 1)];
  for (const [at, letter] of [...from].entries()) {
    const next = [at + 1];
    for (const [place, other] of [...to].entries()) {
      const same = row[place] + (letter === other ? 0 : 1);
      next.push(Math.min(same, row[place + 1] + 1, next[place] + 1));
    }
    row = next;
  }
  return row[to.length];
}

export function %name%(typed: string, known: string[]): string | null {
  let best: string | null = null;
  let fewest = 3;
  for (const name of known) {
    const count = changes(typed, name);
    if (count < fewest) [best, fewest] = [name, count];
  }
  return best;
}
"""


def _changes(typed: str, name: str) -> int:
    if not typed or not name:
        return len(typed) + len(name)
    return min(
        _changes(typed[1:], name[1:]) + (typed[0] != name[0]),
        _changes(typed[1:], name) + 1,
        _changes(typed, name[1:]) + 1,
    )


def nearest_name(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "name-that-was-meant")
    names = draw.some_of(
        "names", 4, ("status", "commit", "branch", "restore", "remote", "switch", "archive")
    )
    first, second, third, fourth = names
    calls = {
        "a letter too few": (second[:2] + second[3:], names),
        "a letter too many": (f"{first[:3]}x{first[3:]}", names),
        "another letter": (f"{third[:-1]}q", names),
        "two letters turned around": (fourth[0] + fourth[2] + fourth[1] + fourth[3:], names),
        "two other letters": (f"zz{first[2:]}", names),
        "three other letters": (f"zzz{first[3:]}", names),
        "two letters more in front": (f"zz{second}", names),
        "three letters more in front": (f"zzz{second}", names),
        "two letters less in front": (third[2:], names),
        "three letters less in front": (third[3:], names),
        "two letters more in the middle": (f"{fourth[:3]}zz{fourth[3:]}", names),
        "three letters more in the middle": (f"{fourth[:3]}zzz{fourth[3:]}", names),
        "two letters less in the middle": (first[:2] + first[4:], names),
        "the beginning only": (second[:2], names),
        "two that are as near": ("cat", ["cart", "car", "cut"]),
        "a nearer one later": ("cat", ["coats", "cot"]),
        "a name itself": (third, names),
        "a short name": ("ab", ["b", "abcde"]),
        "nothing typed": ("", ["ab", "a"]),
        "nothing known": (first, []),
    }

    def right(typed: str, known: list[str]) -> str | None:
        near = [(_changes(typed, name), place) for place, name in enumerate(known)]
        count, place = min(near, default=(3, 0))
        return known[place] if count < 3 else None

    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("nearest", "suggestion", "didYouMean")),
            "feature": draw.word("feature"),
            "first": first,
            "typed": calls["a letter too many"][0],
        },
        prompt="""When somebody types a name that is not known, `%name%(typed, known)` in
src/suggest.ts says which one was probably meant. So far it finds only names that begin with the
text. Let it take the known name that needs the fewest changes instead, where one change puts a
letter in, takes one out or puts another one in its place. So `%typed%` gives `%first%`. When two
names need the same number of changes, the first one in the list wins. A name that needs more than
two changes is never taken, and if there is no other, the result is `null`. Change only
src/suggest.ts, and add no packages.""",
        start={"src/suggest.ts": NEAREST_BEFORE},
        good={"src/suggest.ts": NEAREST_AFTER},
        imports='import { %name% } from "./src/suggest.ts";',
        seen=("the same name", '%name%("a", ["a"])', '"a"'),
        calls={
            name: (f"%name%({shown(typed)}, {shown(known)})", right(typed, known))
            for name, (typed, known) in calls.items()
        },
        wrongs={
            "three-changes": (
                "takes a name with three changes",
                "let fewest = 3",
                "let fewest = 4",
            ),
            "one-change": ("takes only names with one change", "let fewest = 3", "let fewest = 2"),
            "last-one-wins": (
                "takes the last one of two that are as near",
                "count < fewest",
                "count <= Math.min(fewest, 2)",
            ),
            "same-length-only": (
                "compares letter by letter and knows no letter that is missing",
                "Math.min(same, row[place + 1] + 1, next[place] + 1)",
                "same",
            ),
            "turning-is-one": (
                "takes two letters turned around for no change",
                "const count = changes(typed, name);",
                'const count = changes([...typed].sort().join(""), [...name].sort().join(""));',
            ),
            "first-in-reach": (
                "takes the first name that is near enough",
                "if (count < fewest) [best, fewest] = [name, count];",
                "if (count < fewest && best === null) best = name;",
            ),
            "nothing-typed": (
                "has no answer for an empty text",
                "  let fewest = 3;",
                '  let fewest = typed === "" ? 0 : 3;',
            ),
        },
    )
