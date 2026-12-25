"""Sealed families: Python and TypeScript."""

from __future__ import annotations

from datetime import date, timedelta

from harness_eval.drafts import Draft
from kit import Draw, Raised, code_task, must_call, shown

# ---------- the first day on which somebody is there ----------

DAYS_BEFORE = '''"""When %feature% is open."""

from datetime import date, timedelta


def %name%(day: date, weekdays: set[int], closed: set[date]) -> date | None:
    return day + timedelta(days=1)
'''
DAYS_AFTER = '''"""When %feature% is open."""

from datetime import date, timedelta


def %name%(day: date, weekdays: set[int], closed: set[date]) -> date | None:
    for ahead in range(%most%):
        found = day + timedelta(days=ahead)
        if found.weekday() in weekdays and found not in closed:
            return found
    return None
'''


def first_open_day(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "first-day-that-is-open")
    most = draw.one_of("most", (30, 60, 90))
    monday = date(2024, 1, 1) + timedelta(weeks=draw.number("week", 1, 90))
    friday = monday + timedelta(days=4)
    third = draw.number("third", 1, 3)

    def after(days: int) -> date:
        return monday + timedelta(days=days)

    year_end = date(2025, 12, 31)
    work = [0, 1, 2, 3, 4]
    calls: dict[str, tuple[date, list[int], list[date]]] = {
        "open on the day itself": (monday, work, []),
        "a weekend between": (friday + timedelta(days=1), work, []),
        "closed on the day itself": (monday, work, [monday]),
        "closed before a weekend": (friday, work, [friday]),
        "closed before and after a weekend": (friday, work, [friday, after(7)]),
        "one weekday only": (after(1), [0], []),
        "one weekday only, and closed the next time": (after(1), [0], [after(7)]),
        "closed for some days": (monday, work, [after(n) for n in range(third)]),
        "closed on another day": (monday, work, [after(1), after(-1)]),
        "over the end of a year": (year_end, [3, 4], [date(2026, 1, 1)]),
        "the last day that counts": (monday, [*range(7)], [after(n) for n in range(most - 1)]),
        "the day after that": (monday, [*range(7)], [after(n) for n in range(most)]),
        "never open": (monday, [], []),
    }

    def right(day: date, weekdays: list[int], closed: list[date]) -> str | None:
        days = (day + timedelta(days=ahead) for ahead in range(most))
        fits = (one for one in days if one.weekday() in weekdays and one not in closed)
        return next((str(one) for one in fits), None)

    return code_task(
        draw,
        lang="python",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("next_open", "open_from", "first_visit")),
            "module": draw.one_of("module", ("museum", "clinic", "workshop")),
            "feature": draw.word("feature"),
            "most": most,
        },
        prompt="""`%name%(day, weekdays, closed)` in %module%/days.py simply returns the next day.
Let it return the first open day, counted from `day` on, and `day` itself counts too. A day is open
when its weekday is in `weekdays`, where 0 is Monday and 6 is Sunday, and when it is not in
`closed`. Look at %most% days at most, with `day` as the first of them. If none of them is open,
return `None`. Change %module%/days.py only.""",
        start={"%module%/days.py": DAYS_BEFORE},
        good={"%module%/days.py": DAYS_AFTER},
        imports="from datetime import date\n\nfrom %module%.days import %name%",
        seen=(
            "a Monday",
            "%name%(date(2024, 1, 1), {0}, set())",
            "date(2024, 1, 1)",
        ),
        helpers="""
def first(day, weekdays, closed):
    found = %name%(date.fromisoformat(day), set(weekdays), {*map(date.fromisoformat, closed)})
    return found if found is None else found.isoformat()
""",
        calls={
            name: (
                f"first({str(day)!r}, {weekdays}, {[str(one) for one in closed]})",
                right(day, weekdays, closed),
            )
            for name, (day, weekdays, closed) in calls.items()
        },
        wrongs={
            "from-tomorrow": (
                "does not count the day itself",
                "range(%most%)",
                "range(1, %most% + 1)",
            ),
            "one-day-too-few": (
                "stops one day too early",
                "range(%most%)",
                "range(%most% - 1)",
            ),
            "one-day-too-many": (
                "looks at one day too many",
                "range(%most%)",
                "range(%most% + 1)",
            ),
            "monday-is-one": ("counts Monday as one", "found.weekday()", "found.isoweekday()"),
            "closed-only-once": (
                "goes one day on after a closed day and does not look again",
                "        if found.weekday() in weekdays and found not in closed:\n"
                "            return found\n",
                "        if found.weekday() in weekdays:\n"
                "            return found + timedelta(days=found in closed)\n",
            ),
            "last-one-anyway": (
                "returns the last day when none is open",
                "    return None\n",
                "    return day + timedelta(days=%most%)\n",
            ),
            "closed-forgotten": (
                "does not look at the closed days",
                " and found not in closed",
                "",
            ),
        },
    )


# ---------- a listener that leaves while all are being told ----------

BELL = """// Ποιος ακούει τα νέα για %feature%.
export type Listener = (news: string) => void;

export class %class% {
  private listeners: Listener[] = [];

  add(listener: Listener): () => void {
    const entry: Listener = (news) => listener(news);
    this.listeners = [...this.listeners, entry];
    return () => {
      this.listeners = this.listeners.filter((other) => other !== entry);
    };
  }

  tell(news: string): number {
    const now = this.listeners;
    for (const listener of now) {
      listener(news);
    }
    return now.length;
  }
}
"""
BELL_CASES = """
/** Tells three listeners `news` one after the other; `leaves` go away while they are told. */
function heard(leaves: number[], news: string[]): unknown[] {
  const bell = new %class%();
  const log: string[] = [];
  const stops: (() => void)[] = [];
  [0, 1, 2].forEach((who) => {
    stops.push(
      bell.add((text) => {
        log.push(`${who} ${text}`);
        if (leaves.includes(who)) stops[who]();
      }),
    );
  });
  return [log, news.map((text) => bell.tell(text)), log.length];
}

function twoLeave(first: number, second: number): unknown[] {
  const bell = new %class%();
  const log: number[] = [];
  const stops = [0, 1, 2].map((who) => bell.add(() => log.push(who)));
  stops[first]();
  stops[second]();
  return [bell.tell("a"), log];
}

function oneComes(): unknown[] {
  const bell = new %class%();
  const log: string[] = [];
  const late = (text: string) => log.push(`late ${text}`);
  bell.add((text) => {
    log.push(`first ${text}`);
    if (text === "a") bell.add(late);
  });
  return [bell.tell("a"), [...log], bell.tell("b"), log];
}

function sameTwice(): unknown[] {
  const bell = new %class%();
  const log: string[] = [];
  const one = (text: string) => log.push(text);
  bell.add(one);
  const stop = bell.add(one);
  const both = bell.tell("a");
  stop();
  return [both, bell.tell("b"), log];
}

function otherLeaves(): unknown[] {
  const bell = new %class%();
  const log: string[] = [];
  let stop = () => {};
  bell.add(() => {
    log.push("first");
    stop();
  });
  stop = bell.add(() => log.push("second"));
  return [bell.tell("a"), bell.tell("b"), log];
}
"""


def leaves_while_told(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-leaves-while-all-are-told-greek")
    a, b = draw.word("a", 4), draw.word("b", 5)

    def heard(leaves: list[int], news: list[str]) -> list[object]:
        here, log, counts = [0, 1, 2], [], []
        for text in news:
            log += [f"{who} {text}" for who in here]
            counts.append(len(here))
            here = [who for who in here if who not in leaves]
        return [log, counts, len(log)]

    lists = {
        "nobody leaves": ([], [a, b]),
        "the first one leaves": ([0], [a, b]),
        "the one in the middle leaves": ([1], [a, b]),
        "the last one leaves": ([2], [a, b]),
        "two leave": ([0, 1], [a, b]),
        "all leave": ([0, 1, 2], [a, b, a]),
        "one piece of news": ([0], [b]),
    }
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="bug_fix",
        words={
            "class": draw.one_of("class", ("Bell", "Radio", "Notices")),
            "file": f"src/{draw.one_of('file', ('bell', 'news', 'radio'))}.ts",
            "feature": draw.word("feature"),
        },
        prompt="""Στο %file% το `add` του `%class%` γράφει έναν ακροατή και επιστρέφει μια
συνάρτηση που τον βγάζει, και το `tell` λέει ένα νέο σε όλους και επιστρέφει σε πόσους το είπε.
Κάθε νέο πρέπει να φτάνει σε όσους ήταν γραμμένοι όταν ξεκίνησε το `tell`, με τη σειρά που
γράφτηκαν, και ας φύγει ή έρθει κάποιος στη μέση· οι αλλαγές μετράνε από το επόμενο νέο. Όποιος
γράφτηκε δύο φορές το ακούει δύο φορές, και κάθε συνάρτηση βγάζει μόνο τη δική της εγγραφή, όσες
φορές κι αν την καλέσεις. Τώρα κάτι από αυτά δεν ισχύει. Διόρθωσε μόνο το %file%.""",
        good={"%file%": BELL},
        imports='import { %class% } from "./%file%";',
        seen=(
            "one listener",
            '(() => { const one = new %class%(); one.add(() => {}); return one.tell("a"); })()',
            "1",
        ),
        helpers=BELL_CASES,
        calls={
            **{
                name: (f"heard({shown(leaves)}, {shown(news)})", heard(leaves, news))
                for name, (leaves, news) in lists.items()
            },
            "two leave before the news": ("twoLeave(0, 2)", [1, [1]]),
            "one leaves twice": ("twoLeave(1, 1)", [2, [0, 2]]),
            "one comes in between": (
                "oneComes()",
                [1, ["first a"], 2, ["first a", "first b", "late b"]],
            ),
            "the same one twice": ("sameTwice()", [2, 1, [a[:0] + "a", "a", "b"]]),
            "the first sends the second away": (
                "otherLeaves()",
                [2, 1, ["first", "second", "first"]],
            ),
        },
        plant=("list-is-cut", "last-one-goes", "both-go"),
        wrongs={
            "list-is-cut": (
                "cuts the list that is just being read",
                "      this.listeners = this.listeners.filter((other) => other !== entry);\n",
                "      const place = this.listeners.indexOf(entry);\n"
                "      if (place >= 0) this.listeners.splice(place, 1);\n",
            ),
            "last-one-goes": (
                "removes the last one when it is called a second time",
                "      this.listeners = this.listeners.filter((other) => other !== entry);\n",
                "      const left = [...this.listeners];\n"
                "      left.splice(left.indexOf(entry), 1);\n      this.listeners = left;\n",
            ),
            "both-go": (
                "removes a listener altogether that came twice",
                "    const entry: Listener = (news) => listener(news);\n",
                "    const entry = listener;\n",
            ),
            "newcomer-hears-it": (
                "tells the news also to those who come in between",
                "    this.listeners = [...this.listeners, entry];\n",
                "    this.listeners.push(entry);\n",
            ),
            "asks-again-each-time": (
                "leaves out who has been sent away in between",
                "      listener(news);\n",
                "      if (this.listeners.includes(listener)) listener(news);\n",
            ),
            "counts-afterwards": (
                "counts who is there after the news",
                "    return now.length;\n",
                "    return this.listeners.length;\n",
            ),
            "last-first": (
                "tells the last one first",
                "[...this.listeners, entry]",
                "[entry, ...this.listeners]",
            ),
        },
    )


# ---------- one function with a switch becomes two ----------

SWITCH_BEFORE = '''"""Τα μηνύματα για %feature%."""


def %name%(title: str, names: list[str], short: bool) -> str:
    if short:
        text = title[:%most%]
    else:
        text = title.strip() + ":"
        for name in names:
            text += "\\n- " + name
    if short and names:
        text += f" ({len(names)})"
    return text
'''
SWITCH_AFTER = '''"""Τα μηνύματα για %feature%."""


def %short%(title: str, names: list[str]) -> str:
    return title[:%most%] + (f" ({len(names)})" if names else "")


def %long%(title: str, names: list[str]) -> str:
    return "\\n- ".join([title.strip() + ":", *names])
'''
SENDS_BEFORE = '''"""Στέλνει τα μηνύματα."""

from %module%.text import %name%


def to_phone(title: str, names: list[str]) -> dict[str, str]:
    return {"to": "phone", "text": %name%(title, names, True)}


def to_board(title: str, names: list[str]) -> dict[str, str]:
    return {"to": "board", "text": %name%(title, names, short=False)}
'''
SENDS_AFTER = '''"""Στέλνει τα μηνύματα."""

from %module%.text import %long%, %short%


def to_phone(title: str, names: list[str]) -> dict[str, str]:
    return {"to": "phone", "text": %short%(title, names)}


def to_board(title: str, names: list[str]) -> dict[str, str]:
    return {"to": "board", "text": %long%(title, names)}
'''


def switch_becomes_two(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "switch-becomes-two-functions-mixed")
    most = draw.number("most", 6, 14)
    a, b, c = (draw.word(f"name{place}", 4) for place in range(3))
    long = f" {draw.word('one', 8)} {draw.word('two', 9)} "
    brief = draw.word("brief", 4)
    lists = {
        "a long title": (long, [a, b]),
        "a short title": (brief, [a]),
        "no names": (long, []),
        "no title": ("", [c, b, a]),
        "a line break in a name": (brief, [f"{a}\n{b}"]),
        "spaces around a name": (f"{brief} ", [f" {a} "]),
    }

    def short(title: str, names: list[str]) -> str:
        return title[:most] + (f" ({len(names)})" if names else "")

    def full(title: str, names: list[str]) -> str:
        return f"{title.strip()}:" + "".join(f"\n- {name}" for name in names)

    calls: dict[str, tuple[str, object]] = {}
    for name, (title, names) in lists.items():
        given = f"({title!r}, {names})"
        calls[f"{name}, phone"] = (
            f"to_phone{given}",
            {"to": "phone", "text": short(title, names)},
        )
        calls[f"{name}, board"] = (f"to_board{given}", {"to": "board", "text": full(title, names)})
    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="refactor",
        words={
            "name": draw.one_of("name", ("message", "write_text", "compose")),
            "short": draw.one_of("short", ("short_text", "brief", "one_line")),
            "long": draw.one_of("long", ("full_text", "whole", "all_lines")),
            "module": draw.one_of("module", ("notices", "alerts", "mail")),
            "feature": draw.word("feature"),
            "most": most,
        },
        prompt="""Η `%name%(title, names, short)` στο `%module%/text.py` κάνει δύο διαφορετικές
δουλειές, και το flag `short` διαλέγει ποια. Σπάσε την σε δύο functions, `%short%(title, names)` για
`short=True` και `%long%(title, names)` για `short=False`, και βγάλε την παλιά. Στο
`%module%/send.py` η `to_phone` να καλεί την πρώτη και η `to_board` τη δεύτερη, χωρίς flag. Είναι
refactoring: ό,τι επιστρέφουν η `to_phone` και η `to_board` μένει ίδιο, γράμμα προς γράμμα. Άλλαξε
μόνο αυτά τα δύο αρχεία.""",
        start={"%module%/text.py": SWITCH_BEFORE, "%module%/send.py": SENDS_BEFORE},
        good={"%module%/text.py": SWITCH_AFTER, "%module%/send.py": SENDS_AFTER},
        structure=must_call(
            ("%module%/send.py", "to_phone", "%short%"),
            ("%module%/send.py", "to_board", "%long%"),
        ),
        imports="from %module%.send import to_board, to_phone",
        seen=("a board", 'to_board("a", ["b"])["text"]', '"a:\\n- b"'),
        helpers="""
def of_text(name, *given):
    import %module%.text as text

    return getattr(text, name)(*given)
""",
        calls={
            **calls,
            "the first function": (
                f'of_text("%short%", {long!r}, {[a]})',
                short(long, [a]),
            ),
            "the second function": (
                f'of_text("%long%", {long!r}, {[a]})',
                full(long, [a]),
            ),
            "the old function": (
                f'of_text("%name%", {long!r}, {[a]}, True)',
                Raised("AttributeError"),
            ),
        },
        wrongs={
            "old-one-stays": (
                "leaves the old function there",
                "def %short%(title: str, names: list[str]) -> str:\n",
                "def %name%(title: str, names: list[str], short: bool) -> str:\n"
                "    return %short%(title, names) if short else %long%(title, names)\n\n\n"
                "def %short%(title: str, names: list[str]) -> str:\n",
            ),
            "spaces-go": (
                "removes the spaces of the title in both",
                "title[:%most%]",
                "title.strip()[:%most%]",
            ),
            "spaces-stay": (
                "leaves the spaces of the title in both",
                "title.strip() + ",
                "title + ",
            ),
            "zero-is-shown": (
                "writes a number also when there are no names",
                ' + (f" ({len(names)})" if names else "")',
                ' + f" ({len(names)})"',
            ),
            "cut-in-both": (
                "cuts the title in both",
                "title.strip() + ",
                "title.strip()[:%most%] + ",
            ),
            "mixed-up": (
                "calls the two functions the other way round",
                "%module%/send.py",
                "%short%(title, names)",
                "%long%(title, names)",
            ),
            "cut-with-number": (
                "counts the number into the length",
                'title[:%most%] + (f" ({len(names)})" if names else "")',
                '(title + (f" ({len(names)})" if names else ""))[:%most%]',
            ),
        },
    )


# ---------- one, many and none in Greek ----------

COUNT_BEFORE = """// Γράφει πόσα υπάρχουν για %feature%.
export interface Noun {
  one: string;
  many: string;
  gender: "m" | "f" | "n";
}

export function %name%(count: number, noun: Noun): string {
  return `${count} ${noun.many}`;
}
"""
COUNT_AFTER = """// Γράφει πόσα υπάρχουν για %feature%.
export interface Noun {
  one: string;
  many: string;
  gender: "m" | "f" | "n";
}

const NONE = { m: "κανένας", f: "καμία", n: "κανένα" };
const ONE = { m: "ένας", f: "μία", n: "ένα" };

export function %name%(count: number, noun: Noun): string {
  if (count === 0) return `${NONE[noun.gender]} ${noun.one}`;
  if (count === 1) return `${ONE[noun.gender]} ${noun.one}`;
  return `${count.toLocaleString("el-GR")} ${noun.many}`;
}
"""


def counted_in_greek(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-many-and-none-greek")
    m = draw.one_of("m", (("πίνακας", "πίνακες"), ("χάρτης", "χάρτες"), ("φάκελος", "φάκελοι")))
    f = draw.one_of("f", (("εικόνα", "εικόνες"), ("σελίδα", "σελίδες"), ("θέση", "θέσεις")))
    n = draw.one_of("n", (("βιβλίο", "βιβλία"), ("αρχείο", "αρχεία"), ("εισιτήριο", "εισιτήρια")))
    nouns = {"m": m, "f": f, "n": n}
    few, much = draw.number("few", 3, 99), draw.number("much", 1200, 9800)

    def right(count: int, gender: str) -> str:
        one, many = nouns[gender]
        if count > 1:
            return f"{count:,}".replace(",", ".") + f" {many}"
        words = {"m": ("κανένας", "ένας"), "f": ("καμία", "μία"), "n": ("κανένα", "ένα")}
        return f"{words[gender][count]} {one}"

    counts = [(count, gender) for gender in "mfn" for count in (0, 1)]
    counts += [
        (2, "m"),
        (few, "f"),
        (much, "n"),
        (21, "m"),
        (101, "n"),
        (1_000_000, "f"),
        (999, "f"),
    ]
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("howMany", "counted", "amountOf")),
            "file": f"src/{draw.one_of('file', ('count', 'words', 'labels'))}.ts",
            "feature": draw.word("feature"),
            "one": right(1, "f"),
            "none": right(0, "m"),
            "much": right(much, "n"),
        },
        prompt="""Η `%name%(count, noun)` στο %file% γράφει «1 εικόνες» και «0 εικόνες». Διόρθωσε
την ώστε να γράφει σωστά ελληνικά:
- Για 1 γράφει τη λέξη αντί για τον αριθμό και το `one`: «ένας» για `m`, «μία» για `f`, «ένα» για
`n`, όπως «%one%».
- Για 0 γράφει «κανένας», «καμία» ή «κανένα» και το `one`, όπως «%none%».
- Από 2 και πάνω γράφει τον αριθμό με τελεία στις χιλιάδες και το `many`, όπως «%much%». Αυτό ισχύει
και για το 21 και το 101.

Το `count` είναι ακέραιος από 0 και πάνω. Άλλαξε μόνο το %file%.""",
        start={"%file%": COUNT_BEFORE},
        good={"%file%": COUNT_AFTER},
        imports='import { %name% } from "./%file%";',
        seen=(
            "two of them",
            '%name%(2, { one: "ώρα", many: "ώρες", gender: "f" })',
            '"2 ώρες"',
        ),
        helpers="const NOUNS = "
        + shown({key: {"one": o, "many": p, "gender": key} for key, (o, p) in nouns.items()})
        + " as const;\n",
        calls={
            f"{count} of {gender}": (f"%name%({count}, NOUNS.{gender})", right(count, gender))
            for count, gender in counts
        },
        wrongs={
            "one-as-a-number": (
                "writes 1 as a number",
                "`${ONE[noun.gender]} ${noun.one}`",
                "`1 ${noun.one}`",
            ),
            "none-as-a-number": (
                "writes 0 as a number",
                "  if (count === 0) return `${NONE[noun.gender]} ${noun.one}`;\n",
                "",
            ),
            "none-of-many": (
                "takes the plural when there is none",
                "`${NONE[noun.gender]} ${noun.one}`",
                "`${NONE[noun.gender]} ${noun.many}`",
            ),
            "last-digit-counts": (
                "takes 21 for one",
                "if (count === 1)",
                "if (count % 10 === 1)",
            ),
            "no-point": (
                "writes large numbers without a point",
                'count.toLocaleString("el-GR")',
                "count",
            ),
            "comma": (
                "writes a comma in large numbers",
                'count.toLocaleString("el-GR")',
                'count.toLocaleString("en-US")',
            ),
            "one-gender": (
                "takes the same word for every noun",
                "`${ONE[noun.gender]}",
                "`${ONE.n}",
            ),
        },
    )
