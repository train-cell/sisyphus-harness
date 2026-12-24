"""Private families: TypeScript code that waits for something or keeps a state."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Later, code_task, shown

# ---------- one after the other, and not all at once ----------

SAVE_ALL = """// Puts the pages of %feature% on a shelf.
export interface Shelf {
  save(page: string): Promise<void>;
}

export async function %name%(shelf: Shelf, pages: string[]): Promise<number> {
  let saved = 0;
  for (const page of pages) {
    await shelf.save(page);
    saved += 1;
  }
  return saved;
}
"""
SAVE_LOOP = """  for (const page of pages) {
    await shelf.save(page);
    saved += 1;
  }
"""
SAVE_CASES = """
async function logOf(pages: string[], full = ""): Promise<unknown[]> {
  const log: string[] = [];
  const shelf = {
    async save(page: string): Promise<void> {
      log.push(`begin ${page}`);
      await new Promise((done) => setTimeout(done, page.length));
      if (page === full) throw new Error(`no room for ${page}`);
      log.push(`end ${page}`);
    },
  };
  const result = await %name%(shelf, pages).catch((error: Error) => error.message);
  const seen = [...log];
  await new Promise((done) => setTimeout(done, 30));
  return [result, seen, log.length - seen.length];
}
"""


def one_by_one(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-save-after-the-other")
    long, middle, short = draw.word("long", 9), draw.word("middle", 6), draw.word("short", 3)

    def right(pages: list[str], full: str = "") -> list[object]:
        log: list[str] = []
        for page in pages:
            log.append(f"begin {page}")
            if page == full:
                return [f"no room for {page}", log, 0]
            log.append(f"end {page}")
        return [len(pages), log, 0]

    lists: dict[str, tuple[list[str], str]] = {
        "a long, a middle and a short page": ([long, middle, short], ""),
        "a short page and a long one": ([short, long], ""),
        "one page": ([middle], ""),
        "a page twice": ([long, long], ""),
        "no page": ([], ""),
        "no room for the second": ([short, long, middle], long),
        "no room for the first": ([middle, short], middle),
        "no room for the last": ([long, short], short),
    }
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("saveAll", "savePages", "storeAll")),
            "file": f"src/{draw.one_of('file', ('save', 'store', 'shelf'))}.ts",
            "feature": draw.word("feature"),
        },
        prompt="""`%name%` in %file% saves some pages on a shelf that can do only one thing at a
time. So the next page may begin only when the one before it has ended, in the order of the list.
The promise settles after everything has ended and gives the number of pages saved. When a page
cannot be saved, the caller gets that same error, and no further page begins. At the moment this is
not so. Fix %file% only, and leave `Shelf` as it is.""",
        good={"%file%": SAVE_ALL},
        imports='import { %name% } from "./%file%";',
        seen=("no pages", "await %name%({ save: async () => {} }, [])", "0"),
        helpers=SAVE_CASES,
        calls={
            name: (f"logOf({shown(pages)}, {shown(full)})", Later(right(pages, full)))
            for name, (pages, full) in lists.items()
        },
        plant=("all-at-once", "nobody-waits", "error-is-kept"),
        wrongs={
            "all-at-once": (
                "begins all pages at once",
                SAVE_LOOP,
                "  await Promise.all(pages.map((page) => shelf.save(page)));\n"
                "  saved = pages.length;\n",
            ),
            "nobody-waits": (
                "returns before the pages are saved",
                SAVE_LOOP,
                "  pages.forEach(async (page) => {\n    await shelf.save(page);\n  });\n"
                "  saved = pages.length;\n",
            ),
            "error-is-kept": (
                "goes on after a page that could not be saved",
                "    await shelf.save(page);\n    saved += 1;\n",
                "    saved += await shelf.save(page).then(() => 1, () => 0);\n",
            ),
            "last-first": (
                "begins with the last page",
                "of pages)",
                "of [...pages].reverse())",
            ),
            "each-page-once": (
                "saves a page only once that stands there twice",
                "of pages)",
                "of new Set(pages))",
            ),
            "stops-quietly": (
                "returns a number after an error",
                "    await shelf.save(page);\n",
                "    if (await shelf.save(page).then(() => false, () => true)) return saved;\n",
            ),
            "other-error": (
                "gives the caller another error",
                "    await shelf.save(page);\n",
                "    await shelf.save(page).catch(() => {\n"
                "      throw new Error(`not saved: ${page}`);\n    });\n",
            ),
            "counts-from-one": ("counts one page too many", "let saved = 0", "let saved = 1"),
        },
    )


# ---------- a method that is handed over without its object ----------

BASKET = """// The basket of %feature%.
export class Basket {
  names: string[] = [];

  %add% = (name: string): number => {
    this.names.push(name);
    return this.names.length;
  };

  %drop% = (name: string): boolean => {
    const place = this.names.indexOf(name);
    if (place < 0) return false;
    this.names.splice(place, 1);
    return true;
  };
}
"""


def lost_object(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "method-without-its-object-mixed")
    a, b, c = (draw.word(label, 5) for label in ("a", "b", "c"))
    add, drop = draw.one_of("words", (("add", "drop"), ("put", "take"), ("include", "leave")))
    add_way = f"  {add} = (name: string): number => {{\n"
    drop_way = f"  {drop} = (name: string): boolean => {{\n"
    counted = "    return this.names.length;\n  };\n"
    told = "    return true;\n  };\n"
    both = f"{{ {add}, {drop} }}"
    return code_task(
        draw,
        lang="typescript",
        said="mixed",
        kind="bug_fix",
        words={"feature": draw.word("feature"), "add": add, "drop": drop},
        prompt="""Στο `src/basket.ts` το `basket.%add%("x")` και το `basket.%drop%("x")` δουλεύουν.
Οι σελίδες όμως δίνουν τις methods σκέτες, για παράδειγμα `onClick(basket.%add%)` ή
`const { %drop% } = basket`, και τότε κάποια κλήση σταματά με `TypeError`. Κάνε και τις δύο methods
να δουλεύουν με όποιον τρόπο κι αν τις καλέσει κανείς, πάντα πάνω στο δικό τους basket: δύο baskets
δεν μοιράζονται τίποτα. Τι επιστρέφουν δεν αλλάζει. Το `%add%` δίνει το νέο πλήθος, και το `%drop%`
βγάζει το πρώτο ίδιο όνομα και λέει αν υπήρχε. Άλλαξε μόνο το `src/basket.ts`.""",
        good={"src/basket.ts": BASKET},
        imports='import { Basket } from "./src/basket.ts";',
        seen=("a method of its basket", f'new Basket().{add}("a")', "1"),
        helpers=f"""
function alone(names: string[], gone: string[]): unknown[] {{
  const basket = new Basket();
  const {both} = basket;
  return [names.map((name) => {add}(name)), gone.map((name) => {drop}(name)), basket.names];
}}

function withDot(names: string[], gone: string[]): unknown[] {{
  const basket = new Basket();
  const counts = names.map((name) => basket.{add}(name));
  return [counts, gone.map((name) => basket.{drop}(name)), basket.names];
}}

function twoBaskets(): unknown[] {{
  const [one, other] = [new Basket(), new Basket()];
  const [toOne, toOther] = [one.{add}, other.{add}];
  const counts = [toOne("{a}"), toOther("{b}"), toOne("{c}")];
  const {{ {drop} }} = other;
  return [counts, {drop}("{a}"), one.names, other.names];
}}
""",
        calls={
            "alone, two names": (f"alone({shown([a, b])}, [])", [[1, 2], [], [a, b]]),
            "alone, one goes": (
                f"alone({shown([a, b, c])}, {shown([b])})",
                [[1, 2, 3], [True], [a, c]],
            ),
            "alone, one goes that is not there": (
                f"alone({shown([a])}, {shown([c])})",
                [[1], [False], [a]],
            ),
            "alone, the first of three goes": (
                f"alone({shown([a, b, a])}, {shown([a])})",
                [[1, 2, 3], [True], [b, a]],
            ),
            "alone, only going": (f"alone([], {shown([a])})", [[], [False], []]),
            "with a dot, two go": (
                f"withDot({shown([a, b, c])}, {shown([c, a])})",
                [[1, 2, 3], [True, True], [b]],
            ),
            "with a dot, the same goes twice": (
                f"withDot({shown([b, a])}, {shown([a, a])})",
                [[1, 2], [True, False], [b]],
            ),
            "two baskets": ("twoBaskets()", [[1, 1, 2], False, [a, c], [b]]),
        },
        plant=("both-alone", "add-alone", "drop-alone"),
        wrongs={
            "both-alone": (
                "loses the basket in both methods",
                BASKET[BASKET.index("  %add% =") : BASKET.rindex("}\n")],
                BASKET[BASKET.index("  %add% =") : BASKET.rindex("}\n")]
                .replace("%add% = (name: string): number =>", "%add%(name: string): number")
                .replace("%drop% = (name: string): boolean =>", "%drop%(name: string): boolean")
                .replace("  };\n", "  }\n"),
            ),
            "add-alone": (
                "loses the basket in the method that puts something in",
                f"{add_way}    this.names.push(name);\n{counted}",
                f"  {add}(name: string): number {{\n    this.names.push(name);\n"
                f"{counted.replace('};', '}')}",
            ),
            "drop-alone": (
                "loses the basket in the method that takes something out",
                f"{drop_way}    const place = this.names.indexOf(name);\n"
                f"    if (place < 0) return false;\n    this.names.splice(place, 1);\n{told}",
                f"  {drop}(name: string): boolean {{\n"
                "    const place = this.names.indexOf(name);\n"
                f"    if (place < 0) return false;\n    this.names.splice(place, 1);\n"
                f"{told.replace('};', '}')}",
            ),
            "one-list-for-all": (
                "keeps the names of all baskets in one list",
                "  names: string[] = [];\n",
                "  static all: string[] = [];\n  names: string[] = Basket.all;\n",
            ),
            "no-name-to-take": (
                "says yes for a name that is not there",
                "if (place < 0) return false;",
                "if (place < 0) return true;",
            ),
            "last-one-goes": (
                "takes out the last one of two equal names",
                "this.names.indexOf(name)",
                "this.names.lastIndexOf(name)",
            ),
            "all-equal-go": (
                "takes out all equal names",
                "    this.names.splice(place, 1);\n",
                "    this.names = this.names.filter((other) => other !== name);\n",
            ),
            "number-before": (
                "returns the number before the new name",
                "    this.names.push(name);\n    return this.names.length;\n",
                "    return this.names.push(name) - 1;\n",
            ),
        },
    )


# ---------- an old answer that comes late ----------

SEARCH = """// The search field of %feature%.
export type Ask = (text: string) => Promise<string[]>;

export class SearchField {
  shown: string[] = [];
  #ask: Ask;
  #newest = {};

  constructor(ask: Ask) {
    this.#ask = ask;
  }

  async %type%(text: string): Promise<void> {
%steps%  }
}
"""
SEARCH_STEPS = """    const mine = {};
    this.#newest = mine;
    const found = text === "" ? [] : await this.#ask(text);
    if (mine === this.#newest) this.shown = found;
"""
SEARCH_BY_NUMBER = """    this.#asked += 1;
    const number = this.#asked;
    const found = text === "" ? [] : await this.#ask(text);
    if (number < this.#drawn) return;
    this.#drawn = number;
    this.shown = found;
  }

  #asked = 0;
  #drawn = 0;

  close(): void {
    this.shown = [];
"""
SEARCH_CASES = """
/** Types the texts one after the other. The answers come in this order, by their places. */
async function shownAfter(texts: string[], answers: number[]): Promise<unknown[]> {
  const waiting: (() => void)[] = [];
  const asked: string[] = [];
  const field = new SearchField((text) => {
    asked.push(text);
    return new Promise((done) => waiting.push(() => done([`${text} 1`, `${text} 2`])));
  });
  const typed = texts.map((text) => field.%type%(text));
  const seen = [];
  for (const place of answers) {
    waiting[place]();
    await new Promise((done) => setImmediate(done));
    seen.push(field.shown);
  }
  await Promise.all(typed);
  return [asked, seen, field.shown];
}

async function shownInTurn(texts: string[]): Promise<string[][]> {
  const field = new SearchField(async (text) => [text]);
  const seen = [];
  for (const text of texts) {
    await field.%type%(text);
    seen.push(field.shown);
  }
  return seen;
}
"""


def late_answer(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "late-answer-of-an-old-question")
    word = draw.word("word", 5)
    parts = [word[:2], word[:4], word]
    other = draw.word("other", 4)

    def right(texts: list[str], answers: list[int]) -> list[object]:
        asked = [text for text in texts if text]
        last = [f"{texts[-1]} 1", f"{texts[-1]} 2"] if texts[-1] else []
        seen = [last if asked[place] == texts[-1] else [] for place in answers]
        for at in range(1, len(seen)):
            seen[at] = seen[at] or seen[at - 1]
        return [asked, seen, last]

    orders = {
        "the answers in their order": (parts, [0, 1, 2]),
        "the first answer comes last": (parts, [1, 2, 0]),
        "the last answer comes first": (parts, [2, 0, 1]),
        "two texts, turned around": ([word, other], [1, 0]),
        "one text": ([other], [0]),
        "nothing left in the field": ([word, ""], [0]),
        "nothing in between": ([word, "", other], [1, 0]),
    }
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="bug_fix",
        words={
            "type": draw.one_of("type", ("type", "enter", "search")),
            "feature": draw.word("feature"),
            "one": parts[0],
            "two": parts[1],
        },
        prompt="""The search field in src/search.ts asks a server for each text that a person types,
and `shown` holds what was found. The answers do not always come in the order of the questions: when
the one for `%one%` comes after the one for `%two%`, the field shows the wrong result at the end.
Repair src/search.ts: only the answer to the newest text may ever change `shown`, whatever comes
before or after it. An empty text empties `shown` at once and asks nobody, and it counts as the
newest text too. Keep the names and the types.""",
        good={"src/search.ts": SEARCH.replace("%steps%", SEARCH_STEPS)},
        imports='import { SearchField } from "./src/search.ts";',
        seen=("nothing typed yet", "new SearchField(async () => []).shown", "[]"),
        helpers=SEARCH_CASES,
        calls={
            **{
                name: (
                    f"shownAfter({shown(texts)}, {shown(answers)})",
                    Later(right(texts, answers)),
                )
                for name, (texts, answers) in orders.items()
            },
            "each text after the answer before": (
                f"shownInTurn({shown([word, other, '', word])})",
                Later([[word], [other], [], [word]]),
            ),
        },
        plant=("every-answer", "empty-does-not-count", "first-one-wins"),
        wrongs={
            "every-answer": (
                "shows every answer that comes",
                "if (mine === this.#newest) this.shown = found",
                "this.shown = found",
            ),
            "empty-does-not-count": (
                "forgets that an empty text is the newest one",
                "    this.#newest = mine;\n",
                '    if (text !== "") this.#newest = mine;\n',
            ),
            "first-one-wins": (
                "shows only the first answer that it ever got",
                "if (mine === this.#newest) this",
                "if (this.shown.length === 0) this",
            ),
            "newer-than-the-shown": (
                "shows an older answer as long as no newer one has come",
                SEARCH_STEPS,
                SEARCH_BY_NUMBER,
            ),
            "asks-for-nothing": (
                "asks the server for an empty text",
                'text === "" ? [] : await',
                "await",
            ),
            "adds-to-the-old": (
                "adds what was found to the old result",
                "this.shown = found",
                "this.shown = [...this.shown, ...found]",
            ),
            "old-ones-stay": (
                "leaves the old result there for an empty text",
                'text === "" ? [] :',
                'text === "" ? this.shown :',
            ),
        },
    )


# ---------- a state is replaced and never changed ----------

TASKS = """// The list of %feature%. A view draws only what is another object than before.
export interface Item {
  id: number;
  title: string;
  done: boolean;
}
export type Action =
  | { type: "add"; id: number; title: string }
  | { type: "%toggle%"; id: number }
  | { type: "remove"; id: number };

export function %name%(items: Item[], action: Action): Item[] {
  if (action.type === "add") {
    return [...items, { id: action.id, title: action.title, done: false }];
  }
  if (action.type === "remove") {
    return items.filter((item) => item.id !== action.id);
  }
  return items.map((item) => (item.id === action.id ? { ...item, done: !item.done } : item));
}
"""
TASKS_CASES = """
const START = [
  { id: %a%, title: "%one%", done: false },
  { id: %b%, title: "%two%", done: true },
  { id: %c%, title: "%three%", done: false },
];

/** The new list, the old one after it, and which of its objects are still the same ones. */
function step(action: Action): unknown[] {
  const old = structuredClone(START);
  const made = %name%(old, action);
  return [made, old, made !== old, made.map((item) => old.includes(item))];
}

function steps(...actions: Action[]): Item[] {
  return actions.reduce(%name%, structuredClone(START));
}
"""


def replaced_state(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "state-changed-in-place")
    a, b, c, new = draw.numbers("id", 4, 1, 90)
    titles = [draw.word(label, 5) for label in ("one", "two", "three")]
    done = (False, True, False)
    start = [
        {"id": number, "title": title, "done": is_done}
        for number, title, is_done in zip((a, b, c), titles, done, strict=True)
    ]
    toggle = draw.one_of("toggle", ("toggle", "switch", "flip"))
    more = {"id": new, "title": titles[0], "done": False}
    on, off = {**start[0], "done": True}, {**start[1], "done": False}
    turned = "items.map((item) => (item.id === action.id ? { ...item, done: !item.done } : item))"
    added = "    return [...items, { id: action.id, title: action.title, done: false }];\n"
    kept = "    return items.filter((item) => item.id !== action.id);\n"

    def action(kind: str, number: int, **rest: object) -> str:
        return shown({"type": kind, "id": number, **rest})

    first, second = action(toggle, a), action(toggle, b)
    add, remove = action("add", new, title=titles[0]), action("remove", b)
    return code_task(
        draw,
        lang="typescript",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("update", "next", "applied")),
            "feature": draw.word("feature"),
            "toggle": toggle,
            "a": a,
            "b": b,
            "c": c,
            "one": titles[0],
            "two": titles[1],
            "three": titles[2],
        },
        prompt="""`%name%(items, action)` in src/items.ts returns the list after an action: `add`
puts a new item at the end that is not done, `remove` takes the item with this `id` out, and
`%toggle%` turns its `done` around. The view does not draw every change, because some of them happen
inside the old list. Repair src/items.ts so that each action returns a new array, and the old array
and the items in it stay as they were. An item that an action does not change has to be the same
object in the new array, or the view draws too much. Change no other file.""",
        good={"src/items.ts": TASKS},
        imports='import { %name%, type Action, type Item } from "./src/items.ts";',
        seen=(
            "the first item",
            '%name%([], { type: "add", id: 1, title: "a" })',
            '[{ id: 1, title: "a", done: false }]',
        ),
        helpers=TASKS_CASES,
        calls={
            "one more": (f"step({add})", [[*start, more], start, True, [True] * 3 + [False]]),
            "one is done": (
                f"step({first})",
                [[on, start[1], start[2]], start, True, [False, True, True]],
            ),
            "one is not done any more": (
                f"step({second})",
                [[start[0], off, start[2]], start, True, [True, False, True]],
            ),
            "one goes": (f"step({remove})", [[start[0], start[2]], start, True, [True, True]]),
            "one goes that is not there": (
                f"step({action('remove', 99)})",
                [start, start, True, [True] * 3],
            ),
            "five actions": (
                f"steps({first}, {add}, {remove}, {action(toggle, new)}, {first})",
                [start[0], start[2], {**more, "done": True}],
            ),
        },
        plant=("turns-the-old-item", "adds-to-the-old-list", "cuts-the-old-list"),
        wrongs={
            "turns-the-old-item": (
                "changes the item in the old list",
                f"  return {turned};\n",
                "  return items.map((item) => {\n"
                "    if (item.id === action.id) item.done = !item.done;\n"
                "    return item;\n  });\n",
            ),
            "adds-to-the-old-list": (
                "adds to the old list",
                added,
                "    items.push({ id: action.id, title: action.title, done: false });\n"
                "    return items;\n",
            ),
            "cuts-the-old-list": (
                "takes the item out of the old list",
                kept,
                "    const place = items.findIndex((item) => item.id === action.id);\n"
                "    if (place >= 0) items.splice(place, 1);\n    return items;\n",
            ),
            "all-items-new": (
                "makes a new object of every item",
                f"  return {turned};\n",
                "  return items.map((item) => ({\n    ...item,\n"
                "    done: item.id === action.id ? !item.done : item.done,\n  }));\n",
            ),
            "only-on": ("can only set it to done", "done: !item.done", "done: true"),
            "new-one-first": (
                "puts the new item at the beginning",
                added,
                "    return [{ id: action.id, title: action.title, done: false }, ...items];\n",
            ),
            "copies-the-list-only": (
                "copies the list and still changes the item of the old one",
                f"  return {turned};\n",
                "  const next = [...items];\n"
                "  for (const item of next) if (item.id === action.id) item.done = !item.done;\n"
                "  return next;\n",
            ),
            "only-that-one": (
                "keeps the item that should go",
                "item.id !== action.id",
                "item.id === action.id",
            ),
        },
    )


# ---------- a text comes in pieces that do not end where its lines end ----------

LINES = """// Χωρίζει σε γραμμές ό,τι έρχεται κομμάτι κομμάτι για %feature%.
export class %name% {
  #rest = "";

  push(piece: string): string[] {
    const lines = (this.#rest + piece).split("\\n");
    this.#rest = lines.splice(-1)[0];
    return lines;
  }

  end(): string[] {
    const last = this.#rest;
    this.#rest = "";
    return last === "" ? [] : [last];
  }
}
"""


def lines_from_pieces(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "lines-from-pieces-greek")
    one, two, three = (draw.word(label, 6) for label in ("one", "two", "three"))
    lists = {
        "a line in two pieces": [one[:2], f"{one[2:]}\n"],
        "a line in four pieces": [one[:1], one[1:3], one[3:], f"\n{two}"],
        "two lines and a part in one piece": [f"{one}\n{two}\n{three[:3]}", three[3:]],
        "three whole lines": [f"{one}\n", f"{two}\n", f"{three}\n"],
        "empty lines": [f"{one}\n\n", f"\n{two}\n"],
        "an empty piece": [one[:4], "", f"{one[4:]}\n", ""],
        "a break at the beginning": [one, f"\n{two}", f"\n{three}"],
        "spaces": [f" {one} ", f"\n {two} "],
        "nothing": [],
    }

    def right(pieces: list[str]) -> list[list[str]]:
        given, rest = [], ""
        for piece in pieces:
            *lines, rest = (rest + piece).split("\n")
            given.append(lines)
        return [*given, [rest] if rest else []]

    joined = """    const lines = (this.#rest + piece).split("\\n");
    this.#rest = lines.splice(-1)[0];
"""
    example = [f"{one[:2]}", f"{one[2:]}\n{two[:3]}"]
    return code_task(
        draw,
        lang="typescript",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("LineReader", "LineSplitter", "Lines")),
            "feature": draw.word("feature"),
            "first": shown(example[0]),
            "second": shown(example[1]),
            "line": shown([one]),
            "rest": two[:3],
        },
        prompt="""Η κλάση `%name%` στο `src/lines.ts` παίρνει με την `push` ένα κείμενο σε κομμάτια,
που κόβονται οπουδήποτε, και κάθε φορά επιστρέφει όσες γραμμές ολοκληρώθηκαν, χωρίς το `\\n`. Ό,τι
μένει μισό περιμένει το επόμενο κομμάτι. Για παράδειγμα, μετά το `push(%first%)`, που δίνει `[]`, το
`push(%second%)` δίνει `%line%`, και το `%rest%` περιμένει. Η `end` επιστρέφει την τελευταία
γραμμή, αν έμεινε κάτι, και μετά ο reader είναι πάλι άδειος. Οι κενές γραμμές στη μέση και τα κενά
μέσα σε μια γραμμή μένουν. Τώρα κάποιες γραμμές βγαίνουν κομμένες ή χάνονται. Διόρθωσε μόνο το
`src/lines.ts`.""".replace("reader", "%name%"),
        good={"src/lines.ts": LINES},
        imports='import { %name% } from "./src/lines.ts";',
        seen=("one whole line", 'new %name%().push("a\\n")', '["a"]'),
        helpers="""
function readAll(pieces: string[]): string[][] {
  const reader = new %name%();
  return [...pieces.map((piece) => reader.push(piece)), reader.end()];
}

function readTwice(pieces: string[]): string[][] {
  const reader = new %name%();
  for (const piece of pieces) reader.push(piece);
  return [reader.end(), reader.end(), reader.push("a\\n")];
}
""",
        calls={
            **{
                name: (f"readAll({shown(pieces)})", right(pieces)) for name, pieces in lists.items()
            },
            "used again after the end": (f"readTwice({shown([one])})", [[one], [], ["a"]]),
        },
        plant=("each-piece-alone", "rest-is-lost", "rest-comes-back"),
        wrongs={
            "each-piece-alone": (
                "takes the end of each piece for the end of a line",
                joined,
                '    const lines = piece.split("\\n").filter((line) => line !== "");\n',
            ),
            "rest-is-lost": (
                "forgets what was left of the piece before",
                "(this.#rest + piece)",
                "piece",
            ),
            "rest-comes-back": (
                "still has the last line after the end",
                '    this.#rest = "";\n    return last',
                "    return last",
            ),
            "no-last-line": (
                "never returns a line without a break at its end",
                'return last === "" ? [] : [last];',
                'return last === "" ? [last].slice(1) : [];',
            ),
            "empty-lines-lost": (
                "leaves out empty lines",
                "    return lines;\n",
                '    return lines.filter((line) => line !== "");\n',
            ),
            "an-empty-last-line": (
                "returns an empty line at the end",
                'last === "" ? [] : [last]',
                "[last]",
            ),
            "cuts-spaces": (
                "takes the spaces around a line away",
                "    return lines;\n",
                "    return lines.map((line) => line.trim());\n",
            ),
            "one-line-a-piece": (
                "returns only the first line of a piece",
                "    return lines;\n",
                "    return lines.slice(0, 1);\n",
            ),
        },
    )
