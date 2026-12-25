"""Large changes of a harness: a new rule that goes through several modules of a core and keeps
what they promised before (plan Appendix J2, J3 level 2). The modules are small ones of the same
kind as the real ones: a log to which entries are only added, a budget that is reserved before it
is used, and leases with an epoch."""

from __future__ import annotations

from harness_eval.ability.words import LONG_LIMITS, fill, language_of, names, said_in
from harness_eval.drafts import Draft, always_bad, choice, new_file, pick, slip_in, task_id


def large_change(seed: bytes, index: int) -> Draft:
    """Six exercises have each kind once in each language."""
    kinds = (_log, _budget, _leases)
    language = language_of(index)
    draft = kinds[index % len(kinds)](seed, f"large-{index}", language)
    return {
        "id": task_id(seed, "large_change", index),
        "family": "large-change",
        "request_language": language,
        "kind": "small_feature",
        **LONG_LIMITS,
        **draft,
    }


# ---------- a log: an entry can be taken back by a later one ----------

LOG_START = {
    "log.py": '''"""The log of an account. Entries are only added, and none is ever changed."""

from %package%.state import balance

KINDS = ("%put%", "%take%")


def append(log: list[dict], entry: dict) -> list[dict]:
    """The log with one entry more. The given one stays as it was. A wrong entry is a ValueError."""
    if entry.get("kind") not in KINDS:
        raise ValueError(f"there is no kind {entry.get('kind')!r}")
    amount = entry.get("amount")
    if type(amount) is not int or amount < 1:
        raise ValueError("an amount is a whole number from 1")
    longer = [*log, {"number": len(log) + 1, **entry}]
    if balance(longer) < 0:
        raise ValueError("so much is not there")
    return longer
''',
    "state.py": '''"""What follows from a log."""


def balance(log: list[dict]) -> int:
    total = 0
    for entry in log:
        total += entry["amount"] if entry["kind"] == "%put%" else -entry["amount"]
    return total
''',
    "report.py": '''"""A log for people."""

from %package%.state import balance


def lines(log: list[dict]) -> list[str]:
    return [f"{entry['number']}. {entry['kind']} {entry['amount']}" for entry in log]


def summary(log: list[dict]) -> dict[str, int]:
    sums = {kind: 0 for kind in ("%put%", "%take%")}
    for entry in log:
        sums[entry["kind"]] += entry["amount"]
    return {"entries": len(log), **sums, "balance": balance(log)}
''',
}
LOG_GOOD = {
    "log.py": '''"""The log of an account. Entries are only added, and none is ever changed."""

from %package%.state import balance, taken_back

KINDS = ("%put%", "%take%", "%undo%")


def append(log: list[dict], entry: dict) -> list[dict]:
    """The log with one entry more. The given one stays as it was. A wrong entry is a ValueError."""
    if entry.get("kind") not in KINDS:
        raise ValueError(f"there is no kind {entry.get('kind')!r}")
    if entry["kind"] == "%undo%":
        check_undo(log, entry)
    else:
        amount = entry.get("amount")
        if type(amount) is not int or amount < 1:
            raise ValueError("an amount is a whole number from 1")
    longer = [*log, {"number": len(log) + 1, **entry}]
    if balance(longer) < 0:
        raise ValueError("so much is not there")
    return longer


def check_undo(log: list[dict], entry: dict) -> None:
    if "amount" in entry:
        raise ValueError("it has the amount of the entry that it takes back")
    found = [one for one in log if one["number"] == entry.get("of")]
    if not found or found[0]["kind"] == "%undo%":
        raise ValueError("there is no such entry to take back")
    if entry["of"] in taken_back(log):
        raise ValueError("it was taken back before")
''',
    "state.py": '''"""What follows from a log."""


def taken_back(log: list[dict]) -> set[int]:
    """The numbers of the entries that a later one has taken back."""
    return {entry["of"] for entry in log if entry["kind"] == "%undo%"}


def counted(log: list[dict]) -> list[dict]:
    """The entries that count."""
    gone = taken_back(log)
    return [entry for entry in log if entry["kind"] != "%undo%" and entry["number"] not in gone]


def balance(log: list[dict]) -> int:
    total = 0
    for entry in counted(log):
        total += entry["amount"] if entry["kind"] == "%put%" else -entry["amount"]
    return total
''',
    "report.py": '''"""A log for people."""

from %package%.state import balance, counted, taken_back


def lines(log: list[dict]) -> list[str]:
    gone = taken_back(log)
    return [line_of(entry, entry["number"] in gone) for entry in log]


def line_of(entry: dict, is_gone: bool) -> str:
    what = entry["of"] if entry["kind"] == "%undo%" else entry["amount"]
    return f"{entry['number']}. {entry['kind']} {what}{' (%gone%)' if is_gone else ''}"


def summary(log: list[dict]) -> dict[str, int]:
    sums = {kind: 0 for kind in ("%put%", "%take%")}
    for entry in counted(log):
        sums[entry["kind"]] += entry["amount"]
    return {"entries": len(log), **sums, "balance": balance(log), "%gone%": len(taken_back(log))}
''',
}


def _files(texts: dict[str, str], folder: str, words: dict[str, object]) -> dict[str, str]:
    return {f"{folder}/{name}": fill(text, words) for name, text in texts.items()}


def _log(seed: bytes, label: str, language: str) -> Draft:
    package = names(seed, label, 1)[0]
    put, take = [("put", "take"), ("add", "spend"), ("earn", "pay")][
        pick(seed, f"{label}-kinds", 0, 2)
    ]
    undo = choice(seed, f"{label}-undo", ("undo", "cancel", "revoke"))
    gone = choice(seed, f"{label}-gone", ("void", "gone", "dropped"))
    words: dict[str, object] = {
        "package": package,
        "put": put,
        "take": take,
        "undo": undo,
        "gone": gone,
    }
    start, good = _files(LOG_START, package, words), _files(LOG_GOOD, package, words)
    log, state, report = good
    test = "tests/test_log.py"
    much = pick(seed, f"{label}-much", 20, 60)
    less = pick(seed, f"{label}-less", 3, 19)

    def entry(kind: str, number: int) -> str:
        return f'{{"kind": "{kind}", "{"of" if kind == undo else "amount"}": {number}}}'

    plain = f"made({entry(put, much)}, {entry(take, less)})"
    back = f"made({entry(put, much)}, {entry(take, less)}, {entry(undo, 2)})"
    refused: Draft = {"raises": "ValueError"}
    cases: dict[str, tuple[str, Draft]] = {
        "a log as before": (
            f"lines({plain})",
            {"value": [f"1. {put} {much}", f"2. {take} {less}"]},
        ),
        "a sum as before": (
            f"summary({plain})",
            {"value": {"entries": 2, put: much, take: less, "balance": much - less, gone: 0}},
        ),
        "an entry taken back": (
            f"summary({back})",
            {"value": {"entries": 3, put: much, take: 0, "balance": much, gone: 1}},
        ),
        "its lines": (
            f"lines({back})",
            {"value": [f"1. {put} {much}", f"2. {take} {less} ({gone})", f"3. {undo} 2"]},
        ),
        "the numbers go on": (
            f"lines(append({back}, {entry(put, 1)}))[-1]",
            {"value": f"4. {put} 1"},
        ),
        "down to nothing": (
            f"balance(made({entry(put, less)}, {entry(undo, 1)}))",
            {"value": 0},
        ),
        "what was spent cannot be taken back": (f"append({plain}, {entry(undo, 1)})", refused),
        "twice": (f"append({back}, {entry(undo, 2)})", refused),
        "taking back a taking back": (f"append({back}, {entry(undo, 3)})", refused),
        "an entry that is not there": (f"append({plain}, {entry(undo, 7)})", refused),
        "itself": (f"append({plain}, {entry(undo, 3)})", refused),
        "with an amount": (
            f'append({plain}, {{"kind": "{undo}", "of": 2, "amount": {less}}})',
            refused,
        ),
        "without a number": (f'append({plain}, {{"kind": "{undo}"}})', refused),
        "no such kind": (f'append({plain}, {{"kind": "gift", "amount": 1}})', refused),
        "no amount": (f'append({plain}, {{"kind": "{put}"}})', refused),
        "more than is there": (f"append({plain}, {entry(take, much)})", refused),
        "the given log stays": (f"stays({plain})", {"value": 2}),
    }
    prompt = said_in(
        language,
        en=f"""The package {package}/ keeps a log. Add a third kind of entry, `{undo}`, which
takes back an earlier one:

1. It has `of`, the number of the entry that it takes back, and no `amount`. `append` refuses it
   with a ValueError when it has one, when there is no entry with that number in the log, when
   that entry is a `{undo}` itself, and when it was taken back before.
2. An entry that was taken back does not count any more: not in `balance`, and not in the sums of
   `summary`. A `{undo}` that would bring the balance below zero is refused like every other entry
   that does.
3. `summary` still counts every line in `entries`, and has one key more at its end, `{gone}`: how
   many entries were taken back.
4. `lines` shows a `{undo}` as `3. {undo} 2`, with the number of the other entry, and puts
   a space and `({gone})` at the end of the line of an entry that was taken back.

Everything else stays as it is, also for logs without the new kind. Change only the files in
{package}/, and add none.""",
        el=f"""Το πακέτο {package}/ κρατάει ένα ημερολόγιο κινήσεων. Πρόσθεσε ένα τρίτο
είδος, το `{undo}`, που παίρνει πίσω μια προηγούμενη κίνηση:

1. Έχει `of`, τον αριθμό της κίνησης που παίρνει πίσω, και δεν έχει `amount`. Το `append` το
   αρνείται με ValueError όταν έχει `amount`, όταν δεν υπάρχει κίνηση με αυτόν τον αριθμό, όταν
   εκείνη η κίνηση είναι και αυτή `{undo}`, και όταν έχει ήδη παρθεί πίσω.
2. Μια κίνηση που πάρθηκε πίσω δεν μετράει πια: ούτε στο `balance` ούτε στα αθροίσματα του
   `summary`. Ένα `{undo}` που θα έφερνε το υπόλοιπο κάτω από το μηδέν δεν γίνεται δεκτό, όπως και
   κάθε άλλη τέτοια κίνηση.
3. Το `summary` μετράει ακόμη κάθε γραμμή στο `entries`, και έχει ένα κλειδί ακόμη στο τέλος του,
   το `{gone}`: πόσες κινήσεις πάρθηκαν πίσω.
4. Το `lines` δείχνει ένα `{undo}` ως `3. {undo} 2`, με τον αριθμό της άλλης κίνησης, και βάζει
   ένα κενό και `({gone})` στο τέλος της γραμμής μιας κίνησης που πάρθηκε πίσω.

Όλα τα άλλα μένουν όπως είναι, και για ημερολόγια χωρίς το νέο είδος. Άλλαξε μόνο τα αρχεία στο
{package}/, και μην προσθέσεις κανένα.""",
    )
    return {
        "code_language": "python",
        "writes": [*good],
        "tests": [test],
        "prompt": f"{prompt}\n",
        "repo": {
            **start,
            f"{package}/__init__.py": "",
            test: (
                f"import unittest\n\nfrom {package}.log import append\n"
                f"from {package}.report import lines\n"
                f"from {package}.state import balance\n\n\n"
                "class LogTest(unittest.TestCase):\n"
                "    def test_a_log_with_two_entries(self):\n"
                f"        log = append(append([], {entry(put, much)}), {entry(take, less)})\n"
                f"        self.assertEqual(balance(log), {much - less})\n"
                f'        self.assertEqual(lines(log)[0], "1. {put} {much}")\n'
            ),
        },
        "cases": (
            "from case_report import report\n"
            f"from {package}.log import append\n"
            f"from {package}.report import lines, summary\n"
            f"from {package}.state import balance\n\n\n"
            "def made(*entries):\n    log = []\n    for entry in entries:\n"
            "        log = append(log, entry)\n    return log\n\n\n"
            f"def stays(log):\n    append(log, {entry(undo, 2)})\n    return len(log)\n\n\n"
            + "".join(f'report("{name}", lambda: {call})\n' for name, (call, _) in cases.items())
        ),
        "expected": {name: value for name, (_, value) in cases.items()},
        "good": {"create": [new_file(path, text) for path, text in good.items()]},
        "bad": [
            *always_bad(test, f"{package}/more.py"),
            slip_in(
                log,
                'if entry["of"] in taken_back(log):',
                'if entry["of"] in ():',
                name="twice",
                reason="takes an entry back twice",
            ),
            slip_in(
                log,
                f'if not found or found[0]["kind"] == "{undo}":',
                "if not found:",
                name="undoes-itself",
                reason="takes back a taking back",
            ),
            slip_in(
                log,
                "if balance(longer) < 0:",
                f'if entry["kind"] != "{undo}" and balance(longer) < 0:',
                name="below-zero",
                reason="lets the balance go below zero",
            ),
            slip_in(
                log,
                'if "amount" in entry:',
                'if entry.get("amount") == 0:',
                name="with-an-amount",
                reason="takes an amount that means nothing",
            ),
            slip_in(
                report,
                "for entry in counted(log):",
                f'for entry in [one for one in log if one["kind"] != "{undo}"]:',
                name="sums-forgotten",
                reason="counts in the sums what was taken back",
            ),
            slip_in(
                report,
                '"entries": len(log)',
                '"entries": len(counted(log))',
                name="lines-lost",
                reason="does not count every line",
            ),
            slip_in(
                report,
                'entry["number"] in gone',
                "False",
                name="no-mark",
                reason="does not mark what was taken back",
            ),
            slip_in(
                state,
                ' and entry["number"] not in gone',
                "",
                name="still-counts",
                reason="takes back nothing",
            ),
            {
                "name": "one-module-only",
                "reason": "changes the log and leaves the other modules",
                "expect": "cases",
                "create": [new_file(log, good[log]), new_file(state, good[state])],
            },
        ],
    }


# ---------- a budget: tasks below tasks, a use that nobody knows, an amount given back ----------

BUDGET_START = {
    "book.ts": """/** What was reserved and what was used. Nothing here changes a book that was
    given. */
import { left } from "./limits.ts";

export interface Task {
  readonly name: string;
  readonly limit: number;
}

export interface Entry {
  readonly id: string;
  readonly task: string;
  readonly amount: number;
  readonly state: "reserved" | "settled";
}

export interface Book {
  readonly tasks: readonly Task[];
  readonly entries: readonly Entry[];
}

export function reserve(book: Book, id: string, task: string, amount: number): Book {
  if (book.entries.some((entry) => entry.id === id)) throw new RangeError(`${id} is there already`);
  if (amount > left(book, task)) throw new RangeError(`${task} has not so much left`);
  return { ...book, entries: [...book.entries, { id, task, amount, state: "reserved" }] };
}

/** The real use takes the place of what was reserved. */
export function settle(book: Book, id: string, used: number): Book {
  if (book.entries.find((entry) => entry.id === id)?.state !== "reserved")
    throw new RangeError(`${id} is not reserved`);
  return {
    ...book,
    entries: book.entries.map((entry) =>
      entry.id === id ? { ...entry, amount: used, state: "settled" as const } : entry,
    ),
  };
}
""",
    "limits.ts": """/** How much of a limit is left. */
import type { Book, Task } from "./book.ts";

export function taskOf(book: Book, name: string): Task {
  const found = book.tasks.find((task) => task.name === name);
  if (found === undefined) throw new RangeError(`there is no task ${name}`);
  return found;
}

/** Reserved and settled amounts count alike. */
export const usedBy = (book: Book, name: string): number =>
  book.entries.filter((entry) => entry.task === name).reduce((sum, entry) => sum + entry.amount, 0);

export const left = (book: Book, name: string): number =>
  taskOf(book, name).limit - usedBy(book, name);
""",
    "report.ts": """/** A book for people: one line for each task. */
import type { Book } from "./book.ts";
import { usedBy } from "./limits.ts";

export const report = (book: Book): string[] =>
  book.tasks.map((task) => `${task.name}: ${usedBy(book, task.name)} %of% ${task.limit}`);
""",
}
BUDGET_GOOD = {
    "book.ts": """/** What was reserved and what was used. Nothing here changes a book that was
    given. */
import { tooSmall } from "./limits.ts";

export interface Task {
  readonly name: string;
  readonly limit: number;
  /** The task above it. What this one uses counts there too. */
  readonly parent?: string;
}

export interface Entry {
  readonly id: string;
  readonly task: string;
  readonly amount: number;
  /** `unknown`: nobody said what was used, so the reserved amount goes on counting. */
  readonly state: "reserved" | "settled" | "unknown";
}

export interface Book {
  readonly tasks: readonly Task[];
  readonly entries: readonly Entry[];
}

export function reserve(book: Book, id: string, task: string, amount: number): Book {
  if (book.entries.some((entry) => entry.id === id)) throw new RangeError(`${id} is there already`);
  const small = tooSmall(book, task, amount);
  if (small !== undefined) throw new RangeError(`${small.name} has not so much left`);
  return { ...book, entries: [...book.entries, { id, task, amount, state: "reserved" }] };
}

/** The real use takes the place of what was reserved. */
export function settle(book: Book, id: string, used: number | null): Book {
  mustBeReserved(book, id);
  const done = (entry: Entry): Entry =>
    used === null ? { ...entry, state: "unknown" } : { ...entry, amount: used, state: "settled" };
  return { ...book, entries: book.entries.map((entry) => (entry.id === id ? done(entry) : entry)) };
}

/** Gives back what was reserved, when nothing was used. */
export function %release%(book: Book, id: string): Book {
  mustBeReserved(book, id);
  return { ...book, entries: book.entries.filter((entry) => entry.id !== id) };
}

function mustBeReserved(book: Book, id: string): void {
  if (book.entries.find((entry) => entry.id === id)?.state !== "reserved")
    throw new RangeError(`${id} is not reserved`);
}
""",
    "limits.ts": """/** How much of a limit is left. */
import type { Book, Entry, Task } from "./book.ts";

export function taskOf(book: Book, name: string): Task {
  const found = book.tasks.find((task) => task.name === name);
  if (found === undefined) throw new RangeError(`there is no task ${name}`);
  return found;
}

/** The task and every one above it, from the bottom up. */
function upwards(book: Book, name: string): Task[] {
  const task = taskOf(book, name);
  return task.parent === undefined ? [task] : [task, ...upwards(book, task.parent)];
}

/** The entries of a task and of every task below it. */
export const entriesOf = (book: Book, name: string): Entry[] =>
  book.entries.filter((entry) => upwards(book, entry.task).some((task) => task.name === name));

/** Reserved, settled and unknown amounts count alike. */
export const usedBy = (book: Book, name: string): number =>
  entriesOf(book, name).reduce((sum, entry) => sum + entry.amount, 0);

export const left = (book: Book, name: string): number =>
  taskOf(book, name).limit - usedBy(book, name);

/** The first task, from the bottom up, that has not so much left. */
export const tooSmall = (book: Book, name: string, amount: number): Task | undefined =>
  upwards(book, name).find((task) => amount > left(book, task.name));
""",
    "report.ts": """/** A book for people: one line for each task, under the task above it. */
import type { Book, Task } from "./book.ts";
import { entriesOf, usedBy } from "./limits.ts";

export function report(book: Book): string[] {
  const below = (parent: string | undefined, depth: number): string[] =>
    book.tasks
      .filter((task) => task.parent === parent)
      .flatMap((task) => ["  ".repeat(depth) + lineOf(book, task), ...below(task.name, depth + 1)]);
  return below(undefined, 0);
}

function lineOf(book: Book, { name, limit }: Task): string {
  const unknown = entriesOf(book, name).filter((entry) => entry.state === "unknown").length;
  const more = unknown === 0 ? "" : ` (${unknown} %unknown%)`;
  return `${name}: ${usedBy(book, name)} %of% ${limit}${more}`;
}
""",
}


def _budget(seed: bytes, label: str, language: str) -> Draft:
    folder, whole, part, leaf, alone = names(seed, label, 5)
    release = choice(seed, f"{label}-release", ("release", "refund", "giveBack"))
    unknown = choice(seed, f"{label}-unknown", ("unknown", "unclear", "unreported"))
    of = choice(seed, f"{label}-of", ("of", "out of", "από"))
    words: dict[str, object] = {"release": release, "unknown": unknown, "of": of}
    start, good = (_files(texts, folder, words) for texts in (BUDGET_START, BUDGET_GOOD))
    book, limits, report = good
    test = "test/book.test.ts"
    top = pick(seed, f"{label}-top", 60, 99)
    middle = pick(seed, f"{label}-middle", 30, 50)
    # The lowest one alone has room for more than the one above it.
    low = middle + pick(seed, f"{label}-low", 1, 9)
    used = pick(seed, f"{label}-used", 5, 14)
    tasks = (
        f'[{{ name: "{leaf}", limit: {low}, parent: "{part}" }}, '
        f'{{ name: "{whole}", limit: {top} }}, '
        f'{{ name: "{part}", limit: {middle}, parent: "{whole}" }}, '
        f'{{ name: "{alone}", limit: 7 }}]'
    )
    refused: Draft = {"raises": "RangeError"}

    def line(name: str, amount: int, limit: int, depth: int = 0, more: str = "") -> str:
        return f"{'  ' * depth}{name}: {amount} {of} {limit}{more}"

    def told(amount: int, more: str = "") -> list[str]:
        return [
            line(whole, amount, top, 0, more),
            line(part, amount, middle, 1, more),
            line(leaf, amount, low, 2, more),
            line(alone, 0, 7),
        ]

    one = f'reserve(book, "a", "{leaf}", {used})'
    cases: dict[str, tuple[str, Draft]] = {
        "nothing yet": ("report(book)", {"value": told(0)}),
        "it counts upwards": (f"report({one})", {"value": told(used)}),
        "settled with less": (f'report(settle({one}, "a", 1))', {"value": told(1)}),
        "nobody knows": (
            f'report(settle({one}, "a", null))',
            {"value": told(used, f" (1 {unknown})")},
        ),
        "given back": (f'report({release}({one}, "a"))', {"value": told(0)}),
        "the task in the middle is too small": (
            f'why(() => reserve(book, "a", "{leaf}", {middle + 1}))',
            {"value": f"{part} has not so much left"},
        ),
        "the lowest one is named first": (
            f'why(() => reserve(book, "a", "{leaf}", {top + 1}))',
            {"value": f"{leaf} has not so much left"},
        ),
        "exactly what is left": (
            f'usedBy(reserve({one}, "b", "{part}", {middle - used}), "{whole}")',
            {"value": middle},
        ),
        "one more than is left": (
            f'why(() => reserve({one}, "b", "{part}", {middle - used + 1}))',
            {"value": f"{part} has not so much left"},
        ),
        "an unknown use still counts": (
            f'why(() => reserve(settle({one}, "a", null), "b", "{part}", {middle - used + 1}))',
            {"value": f"{part} has not so much left"},
        ),
        "a task above does not use up the one below": (
            f'left(reserve(book, "a", "{whole}", {used}), "{leaf}")',
            {"value": low},
        ),
        "a task of its own": (f'usedBy(reserve(book, "a", "{alone}", 7), "{whole}")', {"value": 0}),
        "given back twice": (f'{release}({release}({one}, "a"), "a")', refused),
        "given back after it was settled": (f'{release}(settle({one}, "a", 1), "a")', refused),
        "given back although nobody knows": (f'{release}(settle({one}, "a", null), "a")', refused),
        "settled although nobody knows": (f'settle(settle({one}, "a", null), "a", 1)', refused),
        "the same name again": (f'reserve({one}, "a", "{alone}", 1)', refused),
        "no such task": ('reserve(book, "a", "nobody", 1)', refused),
        "the given book stays": (f'({release}(first, "a"), first.entries.length)', {"value": 1}),
    }
    prompt = said_in(
        language,
        en=f"""The modules in {folder}/ keep a budget: an amount is reserved before the work and
        settled after it. Three things are missing:

1. A task can have a `parent`, the name of the task above it. What a task uses counts for it and
   for every task above it. `reserve` refuses an amount that does not fit into one of them, and
   the error names the first one, from the task itself upwards, with the same words as now.
2. `settle` can get `null` instead of a number: nobody knows what was used. The entry gets the
   state `unknown`, and its reserved amount goes on counting. It cannot be settled again.
3. A new function `{release}(book, id)` in book.ts gives back what was reserved: the entry goes
   away. Only an entry that is still reserved can be given back, all others are a RangeError as in
   `settle`.

`report` shows each task under the task above it, with two spaces more for each step down, the
tasks of one step in the order of `book.tasks`. The number counts everything below the task too.
When unknown amounts are in it, a space and `(1 {unknown})` follow, with the number of them.

Everything else stays as it is, also for books without a `parent`. Change only the files in
{folder}/, and add none.""",
        el=f"""Τα αρχεία στο {folder}/ κρατούν έναν προϋπολογισμό: ένα ποσό δεσμεύεται πριν
από τη δουλειά και τακτοποιείται μετά. Λείπουν τρία πράγματα:

1. Μια εργασία μπορεί να έχει `parent`, το όνομα της εργασίας από πάνω της. Ό,τι ξοδεύει μια
   εργασία μετράει για αυτήν και για κάθε εργασία από πάνω της. Το `reserve` αρνείται ένα ποσό που
   δεν χωράει σε κάποια από αυτές, και το λάθος λέει την πρώτη, από την ίδια την εργασία προς τα
   πάνω, με τα ίδια λόγια όπως τώρα.
2. Το `settle` μπορεί να πάρει `null` αντί για αριθμό: κανείς δεν ξέρει τι ξοδεύτηκε. Η εγγραφή
   παίρνει την κατάσταση `unknown`, και το δεσμευμένο ποσό της συνεχίζει να μετράει. Δεν
   τακτοποιείται ξανά.
3. Μια νέα συνάρτηση `{release}(book, id)` στο book.ts δίνει πίσω ό,τι δεσμεύτηκε: η εγγραφή
   φεύγει. Μόνο μια εγγραφή που είναι ακόμη δεσμευμένη δίνεται πίσω, για όλες τις άλλες είναι
   RangeError όπως στο `settle`.

Το `report` δείχνει κάθε εργασία κάτω από την εργασία από πάνω της, με δύο κενά παραπάνω για κάθε
βήμα προς τα κάτω, και τις εργασίες ενός βήματος με τη σειρά του `book.tasks`. Ο αριθμός μετράει
και όλα όσα είναι κάτω από την εργασία. Όταν έχει μέσα άγνωστα ποσά, ακολουθούν ένα κενό και
`(1 {unknown})`, με το πλήθος τους.

Όλα τα άλλα μένουν όπως είναι, και για βιβλία χωρίς `parent`. Άλλαξε μόνο τα αρχεία στο {folder}/,
και μην προσθέσεις κανένα.""",
    )
    return {
        "code_language": "typescript",
        "writes": [*good],
        "tests": [test],
        "prompt": f"{prompt}\n",
        "repo": {
            **start,
            test: (
                'import assert from "node:assert/strict";\nimport { test } from "node:test";\n'
                f'import {{ reserve, settle }} from "../{book}";\n'
                f'import {{ report }} from "../{report}";\n\n'
                'test("what was used takes the place of what was reserved", () => {\n'
                f'  const book = {{ tasks: [{{ name: "a", limit: {top} }}], entries: [] }};\n'
                f'  assert.deepEqual(report(settle(reserve(book, "1", "a", {used}), "1", 2)), '
                f'["a: 2 {of} {top}"]);\n'
                "});\n"
            ),
        },
        "cases": (
            'import { report as say } from "./case_report.ts";\n'
            f'import {{ {release}, reserve, settle }} from "./{book}";\n'
            f'import {{ left, usedBy }} from "./{limits}";\n'
            f'import {{ report }} from "./{report}";\n\n'
            f"const book = {{ tasks: {tasks}, entries: [] }};\n"
            f"const first = {one};\n"
            "const why = (call: () => unknown): string => {\n  try {\n    call();\n"
            "  } catch (error) {\n    return (error as Error).message;\n  }\n"
            '  return "nothing was refused";\n};\n\n'
            + "".join(f'await say("{name}", () => {call});\n' for name, (call, _) in cases.items())
        ),
        "expected": {name: value for name, (_, value) in cases.items()},
        "good": {"create": [new_file(path, text) for path, text in good.items()]},
        "bad": [
            *always_bad(test, f"{folder}/more.ts"),
            slip_in(
                limits,
                "upwards(book, name).find(",
                "[taskOf(book, name)].find(",
                name="itself-only",
                reason="looks at the limit of the task alone",
            ),
            slip_in(
                limits,
                "[task, ...upwards(book, task.parent)]",
                "[task, taskOf(book, task.parent)]",
                name="one-step-only",
                reason="counts for the task right above and not further",
            ),
            slip_in(
                limits,
                "[task, ...upwards(book, task.parent)]",
                "[...upwards(book, task.parent), task]",
                name="from-the-top",
                reason="names the highest task first",
            ),
            slip_in(
                book,
                '{ ...entry, state: "unknown" }',
                '{ ...entry, amount: 0, state: "unknown" }',
                name="unknown-is-nothing",
                reason="takes an unknown use for none",
            ),
            slip_in(
                book,
                "  mustBeReserved(book, id);\n  return { ...book, entries: book.entries.filter",
                "  return { ...book, entries: book.entries.filter",
                name="gives-back-anything",
                reason="gives back what was used",
            ),
            slip_in(
                report,
                '"  ".repeat(depth) + ',
                "",
                name="flat",
                reason="does not show which task is under which",
            ),
            slip_in(
                report,
                "entriesOf(book, name).filter((entry) =>",
                "book.entries.filter((entry) => entry.task === name &&",
                name="unknown-below-forgotten",
                reason="does not count the unknown ones below",
            ),
            slip_in(
                limits,
                "amount > left",
                "amount >= left",
                name="off-by-one",
                reason="refuses exactly what is left",
            ),
            {
                "name": "report-forgotten",
                "reason": "changes the core and leaves the report",
                "expect": "cases",
                "create": [new_file(path, good[path]) for path in (book, limits)],
            },
        ],
    }


# ---------- leases: whoever comes back late cannot write any more ----------

LEASES_START = {
    "lease.py": '''"""Who may write to a name: one owner at a time, until a moment. Nothing here
    changes a given table."""

SECONDS = %seconds%


class Taken(Exception):
    """Somebody else has the name."""


def take(table: dict, name: str, owner: str, now: int) -> dict:
    held = table.get(name)
    if held is not None and now < held["until"] and held["owner"] != owner:
        raise Taken(name)
    return {**table, name: {"owner": owner, "until": now + SECONDS}}
''',
    "store.py": '''"""The values under a name. Only the one who holds it can add one."""


class Stale(Exception):
    """The right to write is over."""


def write(store: dict, table: dict, name: str, owner: str, value: str, now: int) -> dict:
    held = table.get(name)
    if held is None or held["owner"] != owner or now >= held["until"]:
        raise Stale(name)
    return {**store, name: [*store.get(name, []), value]}
''',
    "view.py": '''"""The table for people."""


def who(table: dict, now: int) -> list[str]:
    """One line for each name, in the order of the alphabet."""
    return [f"{name}: {table[name]['owner']}" for name in sorted(table)]
''',
}
LEASES_GOOD = {
    "lease.py": '''"""Who may write to a name: one owner at a time, until a moment. Nothing here
    changes a given table."""

from %package%.store import Stale

SECONDS = %seconds%


class Taken(Exception):
    """Somebody else has the name."""


def take(table: dict, name: str, owner: str, now: int) -> dict:
    held = table.get(name, {"owner": None, "until": now, "%epoch%": 0})
    epoch, until = held["%epoch%"] + 1, now + SECONDS
    if now < held["until"]:
        if held["owner"] != owner:
            raise Taken(name)
        epoch, until = held["%epoch%"], max(until, held["until"])
    return {**table, name: {"owner": owner, "until": until, "%epoch%": epoch}}


def give_back(table: dict, name: str, epoch: int, now: int) -> dict:
    """Ends the right at once. The number stays, so the next one gets a higher one."""
    held = table.get(name)
    if held is None or held["%epoch%"] != epoch or now >= held["until"]:
        raise Stale(name)
    return {**table, name: {**held, "until": now}}
''',
    "store.py": '''"""The values under a name. Only the one who holds it can add one."""


class Stale(Exception):
    """The right to write is over."""


def write(store: dict, table: dict, name: str, epoch: int, value: str, now: int) -> dict:
    held = table.get(name)
    if held is None or held["%epoch%"] != epoch or now >= held["until"]:
        raise Stale(name)
    return {**store, name: [*store.get(name, []), value]}
''',
    "view.py": '''"""The table for people."""


def who(table: dict, now: int) -> list[str]:
    """One line for each name that somebody holds now, in the order of the alphabet."""
    held = {name: table[name] for name in sorted(table) if now < table[name]["until"]}
    return [f"{name}: {one['owner']} %mark%{one['%epoch%']}" for name, one in held.items()]
''',
}


def _leases(seed: bytes, label: str, language: str) -> Draft:
    package, name, other = names(seed, label, 3)
    epoch = choice(seed, f"{label}-epoch", ("epoch", "term", "round"))
    mark = choice(seed, f"{label}-mark", ("#", "no. ", "αρ. "))
    seconds = pick(seed, f"{label}-seconds", 20, 90)
    words: dict[str, object] = {
        "package": package,
        "epoch": epoch,
        "mark": mark,
        "seconds": seconds,
    }
    start, good = _files(LEASES_START, package, words), _files(LEASES_GOOD, package, words)
    lease, store, view = good
    test = "tests/test_lease.py"
    end = seconds  # The first one takes the name at the moment 0.
    stale: Draft = {"raises": "Stale"}
    taken: Draft = {"raises": "Taken"}

    def row(owner: str, until: int, number: int) -> Draft:
        return {"value": {"owner": owner, "until": until, epoch: number}}

    cases: dict[str, tuple[str, Draft]] = {
        "the first one": (f'first["{name}"]', row("ann", end, 1)),
        "taken again before the end": (
            f'take(first, "{name}", "ann", 5)["{name}"]',
            row("ann", 5 + seconds, 1),
        ),
        "taken again with a clock that went back": (
            f'take(first, "{name}", "ann", -9)["{name}"]',
            row("ann", end, 1),
        ),
        "taken again after the end": (
            f'take(first, "{name}", "ann", {end})["{name}"]',
            row("ann", end + seconds, 2),
        ),
        "the next one": (f'second["{name}"]', row("νίκος", end + 1 + seconds, 2)),
        "somebody else holds it": (f'take(first, "{name}", "νίκος", {end - 1})', taken),
        "the first one writes": (
            f'write({{}}, first, "{name}", 1, "α", 3)',
            {"value": {name: ["α"]}},
        ),
        "the first one comes back late": (
            f'write({{}}, second, "{name}", 1, "α", {end + 2})',
            stale,
        ),
        "the next one writes": (
            f'write({{"{name}": ["α"]}}, second, "{name}", 2, "β", {end + 2})',
            {"value": {name: ["α", "β"]}},
        ),
        "a number that nobody has yet": (f'write({{}}, first, "{name}", 2, "α", 3)', stale),
        "at the very end": (f'write({{}}, first, "{name}", 1, "α", {end})', stale),
        "a name that nobody took": (f'write({{}}, first, "{other}", 1, "α", 3)', stale),
        "given back": (f'given["{name}"]', row("ann", 4, 1)),
        "nobody writes after that": (f'write({{}}, given, "{name}", 1, "α", 4)', stale),
        "the next one after that": (
            f'take(given, "{name}", "νίκος", 4)["{name}"]',
            row("νίκος", 4 + seconds, 2),
        ),
        "given back late": (f'give_back(second, "{name}", 1, {end + 2})', stale),
        "given back twice": (f'give_back(given, "{name}", 1, 4)', stale),
        "given back by nobody": (f'give_back({{}}, "{name}", 1, 4)', stale),
        "who holds what": (
            f'who(take(second, "{other}", "ann", {end + 1}), {end + 2})',
            {
                "value": [
                    f"{one}: {owner} {mark}{number}"
                    for one, owner, number in sorted([(name, "νίκος", 2), (other, "ann", 1)])
                ]
            },
        ),
        "what has ended is not shown": (f"who(first, {end})", {"value": []}),
        "the given table stays": (
            f'(take(first, "{name}", "ann", 9), first["{name}"]["until"])[1]',
            {"value": end},
        ),
    }
    prompt = said_in(
        language,
        en=f"""The package {package}/ says who may write to a name. A worker that was away for too
long can still write when it has the same owner name as the one who holds the right now. Close that
with a number, `{epoch}`:

1. Each entry of the table has `{epoch}` beside `owner` and `until`. The first `take` of a name
   gives 1. A `take` before the end by the same owner keeps the number and only moves the end,
   never to an earlier moment. Every `take` at or after the end gives a number that is higher by
   1, also for the same owner.
2. `write` gets the `{epoch}` in the place where it got the owner, and raises `Stale` when it is
   not the number in the table, or at and after the end.
3. A new function `give_back(table, name, {epoch}, now)` in lease.py ends the right at once:
   `until` becomes `now`, and the rest of the entry stays, so that the next one gets a higher
   number. It raises `Stale` in the same cases as `write`.
4. `who` shows only what is held at that moment, each line as `name: owner {mark}2`, with the
   number at the end.

Everything else stays as it is. Change only the files in {package}/, and add none.""",
        el=f"""Το πακέτο {package}/ λέει ποιος μπορεί να γράψει σε ένα όνομα. Ένας εργάτης που
έλειψε πολλή ώρα μπορεί ακόμη να γράψει, όταν έχει το ίδιο όνομα ιδιοκτήτη με αυτόν που έχει τώρα το
δικαίωμα. Κλείσε το με έναν αριθμό, το `{epoch}`:

1. Κάθε εγγραφή του πίνακα έχει `{epoch}` δίπλα στα `owner` και `until`. Το πρώτο `take` ενός
   ονόματος δίνει 1. Ένα `take` πριν από το τέλος από τον ίδιο ιδιοκτήτη κρατάει τον αριθμό και
   μόνο μεταφέρει το τέλος, ποτέ σε προηγούμενη στιγμή. Κάθε `take` στο τέλος ή μετά από αυτό
   δίνει αριθμό μεγαλύτερο κατά 1, και για τον ίδιο ιδιοκτήτη.
2. Το `write` παίρνει το `{epoch}` στη θέση όπου έπαιρνε τον ιδιοκτήτη, και σηκώνει `Stale` όταν
   δεν είναι ο αριθμός του πίνακα, ή στο τέλος και μετά από αυτό.
3. Μια νέα συνάρτηση `give_back(table, name, {epoch}, now)` στο lease.py τελειώνει το δικαίωμα
   αμέσως: το `until` γίνεται `now`, και τα υπόλοιπα της εγγραφής μένουν, ώστε ο επόμενος να πάρει
   μεγαλύτερο αριθμό. Σηκώνει `Stale` στις ίδιες περιπτώσεις με το `write`.
4. Το `who` δείχνει μόνο ό,τι κρατάει κάποιος εκείνη τη στιγμή, κάθε γραμμή ως
   `name: owner {mark}2`, με τον αριθμό στο τέλος.

Όλα τα άλλα μένουν όπως είναι. Άλλαξε μόνο τα αρχεία στο {package}/, και μην προσθέσεις κανένα.""",
    )
    return {
        "code_language": "python",
        "writes": [*good],
        "tests": [test],
        "prompt": f"{prompt}\n",
        "repo": {
            **start,
            f"{package}/__init__.py": "",
            test: (
                f"import unittest\n\nfrom {package}.lease import SECONDS, Taken, take\n\n\n"
                "class LeaseTest(unittest.TestCase):\n"
                "    def test_one_owner_at_a_time(self):\n"
                f'        table = take({{}}, "{name}", "ann", 0)\n'
                f'        self.assertEqual(table["{name}"]["until"], SECONDS)\n'
                "        with self.assertRaises(Taken):\n"
                f'            take(table, "{name}", "bob", SECONDS - 1)\n'
            ),
        },
        "cases": (
            "from case_report import report\n"
            f"from {package}.lease import give_back, take\n"
            f"from {package}.store import write\n"
            f"from {package}.view import who\n\n"
            f'first = take({{}}, "{name}", "ann", 0)\n'
            f'second = take(first, "{name}", "νίκος", {end + 1})\n'
            f'given = give_back(first, "{name}", 1, 4)\n'
            + "".join(f'report("{case}", lambda: {call})\n' for case, (call, _) in cases.items())
        ),
        "expected": {case: value for case, (_, value) in cases.items()},
        "good": {"create": [new_file(path, text) for path, text in good.items()]},
        "bad": [
            *always_bad(test, f"{package}/more.py"),
            slip_in(
                lease,
                'max(until, held["until"])',
                "until",
                name="earlier-end",
                reason="moves the end to an earlier moment",
            ),
            slip_in(
                lease,
                f'epoch, until = held["{epoch}"], max',
                f'epoch, until = held["{epoch}"] + 1, max',
                name="always-higher",
                reason="gives a new number to the one who holds it",
            ),
            slip_in(
                lease,
                'if now < held["until"]:\n        if',
                'if now <= held["until"]:\n        if',
                name="one-moment-longer",
                reason="counts the end as before the end",
            ),
            slip_in(
                store,
                f'held["{epoch}"] != epoch',
                f'held["{epoch}"] < epoch',
                name="late-writes",
                reason="lets the one before write",
            ),
            slip_in(
                store,
                ' or now >= held["until"]',
                "",
                name="writes-after-the-end",
                reason="does not look at the end",
            ),
            slip_in(
                lease,
                '{**held, "until": now}}',
                f'{{**held, "until": now, "{epoch}": 0}}}}',
                name="number-lost",
                reason="begins again after it was given back",
            ),
            slip_in(
                lease,
                f'held is None or held["{epoch}"] != epoch',
                "held is None",
                name="gives-back-for-others",
                reason="ends the right of somebody else",
            ),
            slip_in(
                view,
                ' if now < table[name]["until"]',
                "",
                name="shows-ended",
                reason="shows what has ended",
            ),
            {
                "name": "view-forgotten",
                "reason": "changes the core and leaves the table for people",
                "expect": "cases",
                "create": [new_file(path, good[path]) for path in (lease, store)],
            },
        ],
    }
