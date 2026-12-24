"""Private families: TypeScript code that reads, compares or builds data."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, code_task, shown

# ---------- two objects with the same settings in another order ----------

SAME = """// Βλέπει αν άλλαξε κάτι στις ρυθμίσεις για %feature%.
export type Value = null | boolean | number | string | Value[] | { [name: string]: Value };

export function %name%(one: Value, other: Value): boolean {
  if (one === null || typeof one !== "object") return one === other;
  if (other === null || typeof other !== "object") return false;
  if (Array.isArray(one) !== Array.isArray(other)) return false;
  const mine = Object.entries(one);
  const theirs = new Map(Object.entries(other));
  if (mine.length !== theirs.size) return false;
  return mine.every(([name, value]) => %name%(value, theirs.get(name) as Value));
}
"""


def same_settings(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "same-settings-other-order-mixed")
    a, b, c = (draw.word(label, 5) for label in ("a", "b", "c"))
    number = draw.number("number", 2, 90)
    whole = {a: number, b: {c: True, a: [1, 2]}}
    turned = {b: {a: [1, 2], c: True}, a: number}
    pairs: dict[str, tuple[object, object, bool]] = {
        "the same order": (whole, whole, True),
        "another order on both levels": (whole, turned, True),
        "another order in a list of objects": ([{a: 1, b: 2}], [{b: 2, a: 1}], True),
        "another value on the second level": (whole, {**whole, b: {c: False, a: [1, 2]}}, False),
        "a list in another order": ({a: [1, 2]}, {a: [2, 1]}, False),
        "a longer list": ({a: [1, 2]}, {a: [1, 2, 3]}, False),
        "a shorter list": ({a: [1, 2, 3]}, {a: [1, 2]}, False),
        "one name more": ({a: 1}, {a: 1, b: 2}, False),
        "one name less": ({a: 1, b: 2}, {a: 1}, False),
        "another name with null": ({a: None}, {b: None}, False),
        "null and nothing": ({a: None, b: 1}, {b: 1}, False),
        "null and an object": ({a: None}, {a: {}}, False),
        "an object and null": ({a: {}}, {a: None}, False),
        "null twice": ({a: None}, {a: None}, True),
        "a number and its text": ({a: number}, {a: str(number)}, False),
        "zero and false": ({a: 0}, {a: False}, False),
        "an object and a number": ({a: {}}, {a: 1}, False),
        "a list and an object": ({a: ["x"]}, {a: {"0": "x"}}, False),
        "an object and a list": ({a: {}}, {a: []}, False),
        "a number and an object": ({a: 1}, {a: {}}, False),
        "a text and an object": ({a: ""}, {a: {}}, False),
        "two empty objects": ({}, {}, True),
        "two texts": (a, b, False),
    }
    return code_task(
        draw,
        lang="typescript",
        said="mixed",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("sameSettings", "isSame", "unchanged")),
            "feature": draw.word("feature"),
            "one": shown({a: 1, b: 2}),
            "other": shown({b: 2, a: 1}),
        },
        prompt="""Η `%name%` στο `src/same.ts` συγκρίνει δύο settings objects, και η σελίδα ζητάει
save μόνο όταν διαφέρουν. Η σειρά των keys δεν πρέπει να μετράει, σε κανένα επίπεδο: το `%one%`
και το `%other%` είναι ίδια. Στα arrays όμως η σειρά μετράει. Οι τιμές συγκρίνονται αυστηρά, άρα
ένας αριθμός δεν είναι ίδιος με το κείμενό του, ένα key με `null` δεν είναι το ίδιο με ένα key που
λείπει, και ένα array δεν είναι ποτέ ίδιο με ένα object. Τώρα το αποτέλεσμα είναι μερικές φορές
λάθος. Διόρθωσε μόνο το `src/same.ts`, χωρίς νέα packages.""",
        good={"src/same.ts": SAME},
        imports='import { %name% } from "./src/same.ts";',
        seen=("two equal numbers", "%name%(1, 1)", "true"),
        calls={
            name: (f"%name%({shown(one)}, {shown(other)})", result)
            for name, (one, other, result) in pairs.items()
        },
        plant=("as-text", "one-side-only", "first-level-only", "missing-is-null"),
        wrongs={
            "as-text": (
                "compares the texts, in which the order of the names counts",
                "  if (Array.isArray(one) !== Array.isArray(other)) return false;\n",
                "  if (!Array.isArray(one)) return JSON.stringify(one) === JSON.stringify(other);\n"
                "  if (Array.isArray(one) !== Array.isArray(other)) return false;\n",
            ),
            "one-side-only": (
                "looks only at the names of the first one",
                "  if (mine.length !== theirs.size) return false;\n",
                "",
            ),
            "first-level-only": (
                "compares the order of the names from the second level on",
                "%name%(value, theirs.get(name) as Value)",
                "JSON.stringify(value) === JSON.stringify(theirs.get(name))",
            ),
            "missing-is-null": (
                "takes a name that is missing for null",
                "theirs.get(name) as Value",
                "theirs.get(name) ?? null",
            ),
            "any-order-in-lists": (
                "finds two lists with the same items in another order equal",
                "  const mine = Object.entries(one);\n",
                "  if (Array.isArray(one) && Array.isArray(other)) {\n"
                "    return one.every((item) => other.some((found) => %name%(item, found)));\n"
                "  }\n  const mine = Object.entries(one);\n",
            ),
            "loose": (
                "takes a number and its text for the same",
                "return one === other;",
                "return one == other;",
            ),
            "list-is-an-object": (
                "takes a list and an object for the same",
                "  if (Array.isArray(one) !== Array.isArray(other)) return false;\n",
                "",
            ),
        },
    )


# ---------- rows that name the row above them become a tree ----------

TREE_BEFORE = """// Το μενού για %feature%, από τις γραμμές ενός πίνακα.
export interface Row {
  id: number;
  %parent%: number | null;
  title: string;
}
export interface Entry {
  title: string;
  %children%: Entry[];
}

export function %name%(rows: Row[]): Entry[] {
  return rows.map((row) => ({ title: row.title, %children%: [] }));
}
"""
TREE_AFTER = """// Το μενού για %feature%, από τις γραμμές ενός πίνακα.
export interface Row {
  id: number;
  %parent%: number | null;
  title: string;
}
export interface Entry {
  title: string;
  %children%: Entry[];
}

export function %name%(rows: Row[]): Entry[] {
  const entries = new Map<number | null, Entry>();
  for (const row of rows) entries.set(row.id, { title: row.title, %children%: [] });
  const top: Entry[] = [];
  for (const row of rows) {
    const above = entries.get(row.%parent%);
    const entry = entries.get(row.id)!;
    if (above === undefined) top.push(entry);
    else above.%children%.push(entry);
  }
  return top;
}
"""


def tree_of_rows(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "tree-from-rows-greek")
    parent = draw.one_of("parent", ("parent", "above", "under"))
    children = draw.one_of("children", ("children", "entries", "items"))
    ids = draw.numbers("id", 6, 0, 60)
    titles = sorted((draw.word(f"title{place}", 4) for place in range(6)), reverse=True)
    zero, *rest = [0, *(number for number in ids if number)][:6]

    def rows(*pairs: tuple[int, int | None]) -> str:
        """Each pair is the place of a row and the place of the one above it."""
        known = [zero, *rest]
        return shown(
            [
                {
                    "id": known[place],
                    parent: None if above is None else known[above] if above < 6 else 99,
                    "title": titles[place],
                }
                for place, above in pairs
            ]
        )

    def entry(place: int, *below: dict[str, object]) -> dict[str, object]:
        return {"title": titles[place], children: [*below]}

    calls = {
        "two levels": (
            rows((1, None), (2, 1), (3, None), (4, 1)),
            [entry(1, entry(2), entry(4)), entry(3)],
        ),
        "four levels": (
            rows((1, None), (2, 1), (3, 2), (4, 3)),
            [entry(1, entry(2, entry(3, entry(4))))],
        ),
        "a row before the one above it": (
            rows((2, 1), (3, 2), (1, None)),
            [entry(1, entry(2, entry(3)))],
        ),
        "the row above is not there": (
            rows((2, 9), (1, None), (3, 2)),
            [entry(2, entry(3)), entry(1)],
        ),
        "a row with the id zero": (rows((1, 0), (0, None)), [entry(0, entry(1))]),
        "the order of the rows": (
            rows((5, None), (4, 5), (1, 5), (3, None), (2, 5)),
            [entry(5, entry(4), entry(1), entry(2)), entry(3)],
        ),
        "one row": (rows((3, None)), [entry(3)]),
        "no rows": ("[]", []),
    }
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("menuOf", "treeOf", "nested")),
            "feature": draw.word("feature"),
            "parent": parent,
            "children": children,
        },
        prompt="""Η `%name%` στο `src/menu.ts` βάζει τώρα όλες τις γραμμές στο πρώτο επίπεδο. Κάνε
την να φτιάχνει ένα δέντρο: κάθε γραμμή μπαίνει στα `%children%` εκείνης που έχει ως `id` το
`%parent%` της, σε όσα επίπεδα χρειάζεται. Στο πρώτο επίπεδο μένουν οι γραμμές με `%parent%`
`null`, και όσες δείχνουν μια γραμμή που δεν υπάρχει. Μια γραμμή μπορεί να έρχεται πριν από εκείνη
που βρίσκεται πάνω της, και το 0 είναι κανονικό `id`. Σε κάθε επίπεδο η σειρά είναι αυτή των
γραμμών. Άλλαξε μόνο το `src/menu.ts` και κράτα τους τύπους.""",
        start={"src/menu.ts": TREE_BEFORE},
        good={"src/menu.ts": TREE_AFTER},
        imports='import { %name% } from "./src/menu.ts";',
        seen=("no rows", "%name%([])", "[]"),
        helpers="""
function rowsAfterwards(): unknown {
  const rows = %rows%;
  %name%(rows);
  return rows;
}
""".replace("%rows%", rows((2, 1), (1, None))),
        calls={
            **{name: (f"%name%({given})", tree) for name, (given, tree) in calls.items()},
            "the rows after the call": (
                "rowsAfterwards()",
                [
                    {"id": rest[1], parent: rest[0], "title": titles[2]},
                    {"id": rest[0], parent: None, "title": titles[1]},
                ],
            ),
        },
        wrongs={
            "above-comes-first": (
                "knows only the rows that came before",
                "  for (const row of rows) entries.set(row.id, { title: row.title,"
                " %children%: [] });\n  const top: Entry[] = [];\n  for (const row of rows) {\n",
                "  const top: Entry[] = [];\n  for (const row of rows) {\n"
                "    entries.set(row.id, { title: row.title, %children%: [] });\n",
            ),
            "lost-without-one-above": (
                "loses the rows whose row above is not there",
                "if (above === undefined) top.push(entry);\n    else ",
                "if (row.%parent% === null) top.push(entry);\n    else if (above) ",
            ),
            "zero-is-none": (
                "takes the id zero for none",
                "entries.get(row.%parent%)",
                "entries.get(row.%parent% || null)",
            ),
            "last-first": (
                "turns the order around",
                "above.%children%.push(",
                "above.%children%.unshift(",
            ),
            "two-levels": (
                "stops after the second level",
                "    else above.%children%.push(entry);\n",
                "    else above.%children%.push(entry);\n  }\n"
                "  for (const one of top) {\n"
                "    for (const two of one.%children%) two.%children% = [];\n",
            ),
            "also-on-top": (
                "leaves every row on the first level too",
                "    else above.%children%.push(entry);\n",
                "    else above.%children%.push(entry);\n    if (above) top.push(entry);\n",
            ),
            "in-the-alphabet": (
                "sorts the first level by title",
                "  return top;\n",
                "  return top.sort((a, b) => a.title.localeCompare(b.title));\n",
            ),
        },
    )


# ---------- data from outside is checked before anybody uses it ----------

CHECK_BEFORE = """// What a form of %feature% may hold.
export function %name%(input: unknown): string[] {
  const form = input as { %text%: string; %count%: number; %list%?: string[] };
  const wrong = [];
  if (form.%text% === "") wrong.push("%text%");
  if (form.%count% < 1) wrong.push("%count%");
  return wrong;
}
"""
CHECK_AFTER = """// What a form of %feature% may hold.
export function %name%(input: unknown): string[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return ["form"];
  const form = input as Record<string, any>;
  const { %text%, %count%, %list% } = form;
  const wrong = [];
  if (typeof %text% !== "string" || %text%.trim() === "") wrong.push("%text%");
  if (!Number.isInteger(%count%) || %count% < 1 || %count% > %most%) wrong.push("%count%");
  if (%list% !== undefined) {
    if (!Array.isArray(%list%) || !%list%.every((one) => typeof one === "string")) {
      wrong.push("%list%");
    }
  }
  return wrong;
}
"""


def checked_input(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "data-from-outside")
    text = draw.one_of("text", ("title", "name", "city"))
    count = draw.one_of("count", ("copies", "seats", "pages"))
    list_ = draw.one_of("list", ("tags", "notes", "labels"))
    most, word = draw.number("most", 20, 90), draw.word("word", 5)
    good = {text: word, count: 3, list_: ["a", "b"]}

    def but(**other: object) -> str:
        return shown({**good, **other})

    forms: dict[str, tuple[str, list[str]]] = {
        "everything": (shown(good), []),
        "without the list": (shown({text: word, count: 1}), []),
        "an empty list": (but(**{list_: []}), []),
        "the largest number": (but(**{count: most}), []),
        "one more than the largest number": (but(**{count: most + 1}), [count]),
        "zero": (but(**{count: 0}), [count]),
        "half a number": (but(**{count: 2.5}), [count]),
        "a number as a text": (but(**{count: "3"}), [count]),
        "a list with a number": (but(**{count: [3]}), [count]),
        "an empty text": (but(**{text: ""}), [text]),
        "only spaces": (but(**{text: "  "}), [text]),
        "a number for the text": (but(**{text: 5}), [text]),
        "a text for the list": (but(**{list_: "a"}), [list_]),
        "a number in the list": (but(**{list_: ["a", 1]}), [list_]),
        "null for the list": (but(**{list_: None}), [list_]),
        "one name more": (but(more=1), []),
        "all three wrong": (shown({list_: 0, count: -1, text: ""}), [text, count, list_]),
        "an empty object": ("{}", [text, count]),
        "null": ("null", ["form"]),
        "nothing": ("undefined", ["form"]),
        "a list": ("[]", ["form"]),
        "a text": (f'"{word}"', ["form"]),
    }
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("problemsOf", "wrongFields", "checkForm")),
            "feature": draw.word("feature"),
            "text": text,
            "count": count,
            "list": list_,
            "most": most,
        },
        prompt="""`%name%` in src/form.ts gets what a stranger has sent, so `input` can be anything.
Now it believes that the types are right, and with some input it stops with an error. It has to
return the names of all fields that are wrong, in this order, and to throw nothing:
- `%text%`: a text that has more in it than spaces;
- `%count%`: a whole number from 1 to %most%, and not a text with digits;
- `%list%`: a list that holds only texts and may be empty. The field may be missing, but it may not
be `null`.

Other fields do no harm. When `input` is no object at all, or `null`, or a list, the result is
`["form"]`. Change src/form.ts only, and add no packages.""",
        start={"src/form.ts": CHECK_BEFORE},
        good={"src/form.ts": CHECK_AFTER},
        imports='import { %name% } from "./src/form.ts";',
        seen=("a good form", f"%name%({shown({text: 'a', count: 1})})", "[]"),
        calls={name: (f"%name%({given})", right) for name, (given, right) in forms.items()},
        wrongs={
            "first-one-only": (
                "stops at the first field that is wrong",
                "  return wrong;\n",
                "  return wrong.slice(0, 1);\n",
            ),
            "digits-are-a-number": (
                "takes a text with digits for a number",
                "!Number.isInteger(%count%) || %count% < 1",
                "!Number.isInteger(Number(%count%)) || Number(%count%) < 1",
            ),
            "spaces-are-a-text": (
                "takes a text of spaces",
                '%text%.trim() === ""',
                '%text% === ""',
            ),
            "list-is-needed": (
                "wants the list to be there",
                "  if (%list% !== undefined) {\n",
                "  if (wrong !== undefined) {\n",
            ),
            "null-is-missing": (
                "takes null for a list that is missing",
                "%list% !== undefined",
                "%list% !== undefined && %list% !== null",
            ),
            "any-list": (
                "does not look into the list",
                '!Array.isArray(%list%) || !%list%.every((one) => typeof one === "string")',
                "!Array.isArray(%list%)",
            ),
            "list-is-a-form": (
                "takes a list for a form",
                " || Array.isArray(input)",
                "",
            ),
            "half-numbers": (
                "takes half a number",
                "!Number.isInteger(%count%) || ",
                "",
            ),
        },
    )


# ---------- the words after a command ----------

WORDS_BEFORE = """// The words after the command of %feature%.
export interface Asked {
  options: Record<string, string | true>;
  files: string[];
}

export function %name%(words: string[]): Asked {
  return { options: {}, files: [...words] };
}
"""
WORDS_AFTER = """// The words after the command of %feature%.
export interface Asked {
  options: Record<string, string | true>;
  files: string[];
}
const WITH_VALUE = ["%value%", "%other%"];

export function %name%(words: string[]): Asked {
  const asked: Asked = { options: {}, files: [] };
  const left = [...words];
  while (left.length > 0) {
    const word = left.shift()!;
    if (word === "--") {
      asked.files.push(...left);
      break;
    }
    if (!word.startsWith("--")) {
      asked.files.push(word);
      continue;
    }
    const [, name, , value] = /^--([^=]*)(=([^]*))?$/.exec(word)!;
    if (value !== undefined) {
      asked.options[name] = value;
    } else if (WITH_VALUE.includes(name)) {
      const next = left.shift();
      if (next === undefined) throw new Error(`--${name} needs a value`);
      asked.options[name] = next;
    } else {
      asked.options[name] = true;
    }
  }
  return asked;
}
"""


def words_of_a_command(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "words-after-a-command")
    value, other, flag = draw.some_of("option", 3, ("output", "format", "limit", "quiet", "watch"))
    a, b = f"{draw.word('a', 4)}.txt", f"{draw.word('b', 5)}.md"
    word = draw.word("word", 4)

    def right(files: list[str], **options: object) -> dict[str, object]:
        return {"options": options, "files": files}

    calls: dict[str, tuple[list[str], dict[str, object]]] = {
        "two files": ([a, b], right([a, b])),
        "a value in the next word": ([f"--{value}", word, a], right([a], **{value: word})),
        "a value behind a sign": ([a, f"--{value}={word}"], right([a], **{value: word})),
        "a switch between two files": ([a, f"--{flag}", b], right([a, b], **{flag: True})),
        "two values and a switch": (
            [f"--{other}", word, f"--{flag}", f"--{value}=x", b],
            right([b], **{other: word, flag: True, value: "x"}),
        ),
        "a value with a sign in it": (
            [f"--{value}=a=b", f"--{other}", "c=d"],
            right([], **{value: "a=b", other: "c=d"}),
        ),
        "an empty value": ([f"--{value}=", a], right([a], **{value: ""})),
        "a value that looks like an option": (
            [f"--{value}", f"--{flag}", a],
            right([a], **{value: f"--{flag}"}),
        ),
        "two dashes alone": (
            [f"--{flag}", "--", f"--{value}", a, "--"],
            right([f"--{value}", a, "--"], **{flag: True}),
        ),
        "an option twice": (
            [f"--{value}", "x", f"--{value}=y"],
            right([], **{value: "y"}),
        ),
        "one dash": (["-", "-x"], right(["-", "-x"])),
        "a value of two lines": ([f"--{value}=x\ny"], right([], **{value: "x\ny"})),
        "no words": ([], right([])),
    }
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("readWords", "parseWords", "askedFor")),
            "feature": draw.word("feature"),
            "value": value,
            "other": other,
            "flag": flag,
        },
        prompt="""`%name%` in src/words.ts gets the words after a command and takes all of them for
files. Teach it options, which begin with two dashes and can stand anywhere:
- `--%value%` and `--%other%` have a value, either behind a `=` or as the whole next word, whatever
that word looks like. If there is no next word, throw an `Error`.
- In `--name=value` only the first `=` separates, and the value may be empty. This works for every
name.
- Any other option, such as `--%flag%`, is a switch, and its value is `true`.
- After a word that is only `--`, all other words are files, also when they begin with dashes.
- When an option stands there twice, the last one counts. A word with one dash is a file.

The keys in `options` have no dashes. Files keep their order. Change src/words.ts only, and add no
packages.""",
        start={"src/words.ts": WORDS_BEFORE},
        good={"src/words.ts": WORDS_AFTER},
        imports='import { %name% } from "./src/words.ts";',
        seen=("one file", '%name%(["a"]).files', '["a"]'),
        helpers="""
function outcome(words: string[]): unknown {
  try {
    return %name%(words);
  } catch (error) {
    return error instanceof Error ? "an error" : "something else";
  }
}
""",
        calls={
            **{name: (f"%name%({shown(words)})", asked) for name, (words, asked) in calls.items()},
            "no value after the option": (f'outcome(["{a}", "--{value}"])', "an error"),
        },
        wrongs={
            "last-sign-separates": (
                "separates at the last sign",
                "/^--([^=]*)(=([^]*))?$/",
                "/^--([^]*?)(=([^=]*))?$/",
            ),
            "empty-value-lost": (
                "takes an empty value for none",
                "if (value !== undefined) {",
                "if (value) {",
            ),
            "dashes-end-nothing": (
                "leaves the two dashes among the files",
                "      asked.files.push(...left);\n",
                "      asked.files.push(word, ...left);\n",
            ),
            "options-after-dashes": (
                "goes on reading options after the two dashes",
                "      asked.files.push(...left);\n      break;\n",
                "      continue;\n",
            ),
            "no-value-is-true": (
                "takes an option without its value for a switch",
                "      if (next === undefined) throw new Error(`--${name} needs a value`);\n"
                "      asked.options[name] = next;\n",
                "      asked.options[name] = next ?? true;\n",
            ),
            "first-one-counts": (
                "keeps the first value of an option",
                "      asked.options[name] = value;\n",
                "      asked.options[name] ??= value;\n",
            ),
            "every-option-has-a-value": (
                "gives the next word to a switch",
                "WITH_VALUE.includes(name)",
                "left.length > 0",
            ),
            "options-come-first": (
                "reads no option after the first file",
                "      asked.files.push(word);\n      continue;\n",
                "      asked.files.push(word, ...left.splice(0));\n      continue;\n",
            ),
        },
    )
