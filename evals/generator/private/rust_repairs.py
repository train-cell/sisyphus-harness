"""Private families: Rust code that stops, does not compile or takes the wrong one."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, code_task, shown

# ---------- a value that somebody else owns by now ----------

GUESTS = """//! The list for %feature%.

/// The names in the order of the alphabet, and a line that names the one who came first.
pub fn %name%(came: Vec<String>) -> (Vec<String>, String) {
    let mut sorted = came.clone();
    sorted.sort();
    let line = match came.first() {
        Some(first) => format!("{} of {}", first, came.len()),
        None => String::from("nobody"),
    };
    (sorted, line)
}
"""


def moved_away(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "value-that-was-moved-away")
    names = [draw.word(f"name{place}", 5) for place in range(4)]
    lists = {
        "four names": names,
        "four names, the other way round": names[::-1],
        "in the order of the alphabet": sorted(names),
        "from the end of the alphabet": sorted(names, reverse=True),
        "one name twice": [names[1], names[0], names[1]],
        "large and small letters": ["b", "a", "B", "A"],
        "one name": names[2:3],
        "nobody": [],
    }

    def right(came: list[str]) -> tuple[list[str], str]:
        return sorted(came), f"{came[0]} of {len(came)}" if came else "nobody"

    def given(came: list[str]) -> str:
        return f"%name%(vec![{', '.join(f'{shown(name)}.to_string()' for name in came)}])"

    example = sorted(names[:2], reverse=True)
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("guest_list", "arrivals", "door_list")),
            "feature": draw.word("feature"),
            "came": shown(example),
            "sorted": shown(sorted(example)),
            "line": f"{example[0]} of 2",
        },
        prompt="""src/lib.rs does not compile. Repair it so that `%name%` does what its comment
says: it returns the names in the order of the alphabet, as `sort` puts them, and a line with the
name that came first and the number of names. For %came% that is %sorted% and "%line%", and without
names the line is "nobody". Every name stays in the list, also one that is there twice. Keep the
signature and change no other file.""",
        good={"src/lib.rs": GUESTS},
        imports="use app::%name%;",
        seen=("one name", '%name%(vec!["a".to_string()]).1', '"a of 1"'),
        calls={name: (given(came), right(came)) for name, came in lists.items()},
        plant=("moved-into-the-sorted", "moved-into-a-loop", "borrowed-and-changed"),
        wrongs={
            "moved-into-the-sorted": (
                "gives the names away and uses them afterwards",
                "came.clone();",
                "came;",
            ),
            "moved-into-a-loop": (
                "gives the names away in a loop",
                "let mut sorted = came.clone();\n",
                "let mut sorted = Vec::new();\n    for name in came {\n"
                "        sorted.push(name);\n    }\n",
            ),
            "borrowed-and-changed": (
                "changes the names while something still points at them",
                "    let mut sorted = came.clone();\n    sorted.sort();\n"
                "    let line = match came.first() {\n",
                "    let mut sorted = came;\n    let first = sorted.first();\n    sorted.sort();\n"
                "    let came = &sorted;\n    let line = match first {\n",
            ),
            "first-of-the-alphabet": (
                "names the first one of the alphabet",
                "match came.first()",
                "match sorted.first()",
            ),
            "not-sorted": ("does not sort", "    sorted.sort();\n", "    sorted.truncate(99);\n"),
            "each-name-once": (
                "leaves out a name that is there twice",
                "    sorted.sort();\n",
                "    sorted.sort();\n    sorted.dedup();\n",
            ),
            "last-one": ("names the last one", "came.first()", "came.last()"),
            "small-letters": (
                "does not look at large and small letters",
                "sorted.sort();",
                "sorted.sort_by_key(|name| name.to_lowercase());",
            ),
        },
    )


# ---------- a field at the edge has fewer neighbours ----------

GRID = """//! Το ναρκοπέδιο για %feature%.

/// How many of the eight fields around this one hold a `%mark%`.
pub fn %name%(grid: &[&str], row: usize, column: usize) -> usize {
    let mut count = 0;
    for next in row.saturating_sub(1)..=row + 1 {
        let Some(line) = grid.get(next) else { continue };
        for place in column.saturating_sub(1)..=column + 1 {
            let is_itself = next == row && place == column;
            if !is_itself && line.as_bytes().get(place) == Some(&b'%mark%') {
                count += 1;
            }
        }
    }
    count
}
"""


def edge_of_a_grid(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "neighbours-at-the-edge-mixed")
    mark = draw.one_of("mark", ("*", "x", "o"))
    width, height = draw.number("width", 5, 7), draw.number("height", 4, 6)
    bits = draw.numbers("field", width * height * 2 // 3, 0, width * height - 1)
    grid = [
        "".join(mark if row * width + column in bits else "." for column in range(width))
        for row in range(height)
    ]
    full = [mark * 4] * 3

    def right(grid: list[str], row: int, column: int) -> int:
        fields = {
            (y, x) for y, line in enumerate(grid) for x, sign in enumerate(line) if sign == mark
        }
        around = {(row + y, column + x) for y in (-1, 0, 1) for x in (-1, 0, 1)} - {(row, column)}
        return len(fields & around)

    places = {
        "first row, first column": (0, 0),
        "first row, last column": (0, width - 1),
        "last row, first column": (height - 1, 0),
        "last row, last column": (height - 1, width - 1),
        "first row, in the middle": (0, 2),
        "last row, in the middle": (height - 1, 2),
        "first column, in the middle": (2, 0),
        "last column, in the middle": (2, width - 1),
        "in the middle": (2, 2),
        "in the middle, next to that": (1, 3),
    }
    ends = {
        "all marked, a corner": (full, 0, 0),
        "all marked, the other corner": (full, 2, 3),
        "all marked, the middle": (full, 1, 1),
        "one field": ([mark], 0, 0),
        "one row": ([f"{mark}.{mark}"], 0, 1),
        "one column": ([mark, ".", mark], 1, 0),
    }
    look = "line.as_bytes().get(place) == Some(&b'%mark%')"
    return code_task(
        draw,
        lang="rust",
        said="mixed",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("around", "neighbours", "marked_near")),
            "feature": draw.word("feature"),
            "mark": mark,
        },
        prompt="""Η `%name%(grid, row, column)` στο `src/lib.rs` μετρά πόσα από τα οκτώ fields γύρω
από ένα field έχουν `%mark%`. Το ίδιο το field δεν μετράει. Σε μια γωνία ή σε μια άκρη υπάρχουν
λιγότερα από οκτώ, και ό,τι είναι έξω από το grid απλώς δεν υπάρχει: δεν συνεχίζει από την άλλη
πλευρά. Τώρα η function κάνει panic ή δίνει λάθος αριθμό για κάποια fields. Διόρθωσε μόνο το
`src/lib.rs`, κράτα το signature και μην προσθέσεις crates.""",
        good={"src/lib.rs": GRID},
        imports="use app::%name%;",
        seen=("nothing around", '%name%(&["...", "...", "..."], 1, 1)', "0"),
        calls={
            **{
                name: (f"%name%(&{shown(grid)}, {row}, {column})", right(grid, row, column))
                for name, (row, column) in places.items()
            },
            **{
                name: (f"%name%(&{shown(field)}, {row}, {column})", right(field, row, column))
                for name, (field, row, column) in ends.items()
            },
        },
        plant=("before-the-first", "after-the-last", "from-the-other-side", "itself-counts"),
        wrongs={
            "before-the-first": (
                "goes one row before the first one",
                "row.saturating_sub(1)..=row + 1",
                "row - 1..=row + 1",
            ),
            "after-the-last": (
                "reads a column behind the last one",
                look,
                "line.as_bytes()[place] == b'%mark%'",
            ),
            "from-the-other-side": (
                "goes on at the other side of the grid",
                "let Some(line) = grid.get(next) else { continue };",
                "let Some(line) = grid.get(next % grid.len()) else { continue };",
            ),
            "itself-counts": (
                "counts the field itself",
                "next == row && place == column",
                "next == row && place == column && count > 9",
            ),
            "four-only": (
                "looks only at the four fields beside it",
                "next == row && place == column",
                "next.abs_diff(row) == place.abs_diff(column)",
            ),
            "own-row-lost": (
                "leaves the whole row of the field out",
                "next == row && place == column",
                "next == row",
            ),
            "stops-before": (
                "never looks at the column after the field",
                "column.saturating_sub(1)..=column + 1",
                "column.saturating_sub(1)..=column",
            ),
            "stops-at-the-edge": (
                "stops when a row is missing, and not only skips it",
                "else { continue }",
                "else { return 0 }",
            ),
        },
    )


# ---------- who has waited longer comes first ----------

QUEUE = """//! Who is next at %feature%.

#[derive(Default)]
pub struct Waiting {
    people: Vec<(u8, String)>,
}

impl Waiting {
    pub fn %put%(&mut self, urgency: u8, name: &str) {
        self.people.push((urgency, name.to_string()));
    }

    pub fn %take%(&mut self) -> Option<String> {
        let most = self.people.iter().map(|(urgency, _)| *urgency).max()?;
        let place = self.people.iter().position(|(urgency, _)| *urgency == most)?;
        Some(self.people.remove(place).1)
    }
}
"""


def waited_longer(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "who-has-waited-longer")
    put, take = draw.one_of("words", (("add", "next"), ("arrive", "call"), ("enter", "leave")))
    names = sorted(draw.word(f"name{place}", 4) for place in range(6))
    a, b, c, d, e, f = names
    low, middle, high = 1, draw.number("middle", 3, 6), draw.number("high", 8, 9)
    Step = tuple[int, str] | None
    runs: dict[str, list[Step]] = {
        "three alike, from a to c": [(middle, a), (middle, b), (middle, c), None, None, None],
        "three alike, from c to a": [(middle, c), (middle, b), (middle, a), None, None, None],
        "three of another urgency": [(low, a), (high, b), (middle, c), None, None, None],
        "two pairs": [(low, f), (high, d), (low, e), (high, c), None, None, None, None],
        "one comes in between": [(middle, e), (middle, d), None, (middle, a), None, None],
        "one with a later name comes in between": [
            (middle, a),
            (middle, b),
            None,
            (middle, f),
            None,
            None,
        ],
        "a more urgent one comes later": [(low, a), None, (low, b), (high, f), None, None],
        "one more than there are": [(high, a), None, None, (low, b), None],
        "nobody": [None],
        "the same name twice": [(low, a), (high, a), (middle, b), None, None, None],
        "ten alike": [*((middle, names[place * 5 % 6]) for place in range(10)), *[None] * 10],
    }

    def right(steps: list[Step]) -> list[str | None]:
        waiting: list[tuple[int, str]] = []
        called: list[str | None] = []
        for step in steps:
            if step is not None:
                waiting.append(step)
                continue
            first = max(waiting, key=lambda one: one[0], default=None)
            if first is not None:
                waiting.remove(first)
            called.append(first and first[1])
        return called

    def given(steps: list[Step]) -> str:
        parts = ", ".join(f"Some(({s[0]}, {shown(s[1])}))" if s else "None" for s in steps)
        return f"called(&[{parts}])"

    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="bug_fix",
        words={"feature": draw.word("feature"), "put": put, "take": take},
        prompt="""`Waiting` in src/lib.rs decides who is next: `%put%` puts somebody into the queue
with an urgency from 0 to 9, and `%take%` takes out the one with the highest urgency, or gives
`None` when nobody is there. Among people with the same urgency, the one who came first is next,
whatever their names are, and also when others came or left in between. The order is not right yet.
Repair src/lib.rs without other crates, and keep the names and signatures of `Waiting`.""",
        good={"src/lib.rs": QUEUE},
        imports="use app::Waiting;",
        seen=("nobody is there", "Waiting::default().%take%()", "None"),
        helpers="""
fn called(steps: &[Option<(u8, &str)>]) -> Vec<Option<String>> {
    let mut waiting = Waiting::default();
    let mut names = Vec::new();
    for step in steps {
        match step {
            Some((urgency, name)) => waiting.%put%(*urgency, name),
            None => names.push(waiting.%take%()),
        }
    }
    names
}
""",
        calls={name: (given(steps), right(steps)) for name, steps in runs.items()},
        plant=("last-one-first", "by-name", "least-urgent-first", "last-one-moves-up"),
        wrongs={
            "last-one-first": ("takes the one who came last", ".position(", ".rposition("),
            "by-name": (
                "takes the first name of the alphabet",
                "        let most = self",
                "        self.people.sort_by(|one, other| one.1.cmp(&other.1));\n"
                "        let most = self",
            ),
            "least-urgent-first": ("takes the lowest urgency", ".max()?", ".min()?"),
            "last-one-moves-up": (
                "puts the last one into the place that is free",
                "self.people.remove(place)",
                "self.people.swap_remove(place)",
            ),
            "urgency-lost": (
                "takes them in the order in which they came",
                "self.people.remove(place)",
                "self.people.remove(place * 0)",
            ),
            "stays-in-the-queue": (
                "leaves the one who was called in the queue",
                "self.people.remove(place).1",
                "self.people[place].1.clone()",
            ),
            "highest-only": (
                "sees no difference between a middle and a low urgency",
                "*urgency == most",
                "*urgency / 8 == most / 8",
            ),
        },
    )


# ---------- a switch that is off already stays off ----------

RIGHTS = """//! Τα δικαιώματα για %feature%, ένα bit για το καθένα.

pub const READ: u8 = 1;
pub const WRITE: u8 = 2;
pub const SHARE: u8 = 4;
pub const DELETE: u8 = 8;

pub fn %give%(rights: u8, more: u8) -> u8 {
    rights | more
}

pub fn %take%(rights: u8, less: u8) -> u8 {
    rights & !less
}

/// Αν υπάρχουν όλα όσα ζητάει κανείς.
pub fn %has%(rights: u8, wanted: u8) -> bool {
    rights & wanted == wanted
}
"""


def stays_off(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "switch-that-is-off-already-greek")
    names = ("READ", "WRITE", "SHARE", "DELETE")
    a, b, c, d = draw.some_of("right", 4, names)
    bit = {name: 2**place for place, name in enumerate(names)}
    give, take, has = draw.one_of(
        "words", (("allow", "deny", "allows"), ("add", "remove", "has"), ("grant", "revoke", "may"))
    )
    calls: dict[str, tuple[str, object]] = {
        "give one": (f"{give}({a}, {b})", bit[a] + bit[b]),
        "give one that is there": (f"{give}({a} | {b}, {b})", bit[a] + bit[b]),
        "give two, one is there": (f"{give}({a}, {a} | {c})", bit[a] + bit[c]),
        "take one": (f"{take}({a} | {b}, {a})", bit[b]),
        "take one that is not there": (f"{take}({a} | {b}, {c})", bit[a] + bit[b]),
        "take one twice": (f"{take}({take}({a} | {d}, {d}), {d})", bit[a]),
        "take two, one is not there": (f"{take}({a} | {b}, {b} | {c})", bit[a]),
        "take one from nothing": (f"{take}(0, {d})", 0),
        "take all": (f"{take}(15, 15)", 0),
        "one is there": (f"{has}({a} | {c}, {c})", True),
        "one is not there": (f"{has}({a} | {c}, {b})", False),
        "two are there": (f"{has}({a} | {b} | {c}, {a} | {c})", True),
        "only one of two is there": (f"{has}({a} | {b}, {b} | {d})", False),
        "nothing is asked for": (f"{has}({a}, 0)", True),
        "one among all": (f"{has}(15, {d})", True),
        "the four rights": ("vec![READ, WRITE, SHARE, DELETE]", [1, 2, 4, 8]),
    }
    return code_task(
        draw,
        lang="rust",
        said="el",
        kind="bug_fix",
        words={"feature": draw.word("feature"), "give": give, "take": take, "has": has, "a": a},
        prompt="""Στο `src/lib.rs` κάθε δικαίωμα είναι ένα bit. Η `%give%` δίνει ένα ή περισσότερα
δικαιώματα, η `%take%` τα παίρνει πίσω, και η `%has%` λέει αν υπάρχουν όλα όσα ζητάει κανείς. Μπορεί
να δώσει κανείς κάτι που υπάρχει ήδη ή να πάρει κάτι που δεν υπάρχει, και τότε αυτό μένει όπως ήταν:
το `%take%(0, %a%)` είναι 0. Τα άλλα δικαιώματα δεν αλλάζουν ποτέ. Τώρα κάποιες κλήσεις δίνουν λάθος
δικαιώματα ή λάθος απάντηση. Διόρθωσε μόνο το `src/lib.rs` και κράτα τα ονόματα και τις τιμές.""",
        good={"src/lib.rs": RIGHTS},
        imports="use app::{DELETE, READ, SHARE, WRITE, %give%, %has%, %take%};",
        seen=("give and take", "%take%(%give%(READ, WRITE), WRITE)", "READ"),
        seen_before="assert!(%has%(SHARE | DELETE, SHARE));\n",
        calls=calls,
        plant=("turns-around", "gives-twice", "one-is-enough"),
        wrongs={
            "turns-around": (
                "gives a right that it should take away",
                "rights & !less",
                "rights ^ less",
            ),
            "gives-twice": (
                "adds a right that is there already",
                "rights | more",
                "rights + more",
            ),
            "one-is-enough": (
                "is content with one of the rights that are asked for",
                "rights & wanted == wanted",
                "rights & wanted != 0",
            ),
            "subtracts": (
                "takes away a right that is not there",
                "rights & !less",
                "rights.saturating_sub(less)",
            ),
            "takes-the-others": (
                "keeps only what it should take away",
                "rights & !less",
                "rights & less",
            ),
            "exactly-these": (
                "wants no other right to be there",
                "rights & wanted == wanted",
                "rights == wanted",
            ),
            "only-new-ones": (
                "takes a right away that is given a second time",
                "rights | more",
                "rights ^ more",
            ),
            "at-most-these": (
                "asks the question the other way round",
                "rights & wanted == wanted",
                "rights & wanted == rights",
            ),
        },
    )


# ---------- times comes before plus ----------

CALCULATE = """//! The amounts that people type for %feature%.

/// `None` when the text is no calculation.
pub fn %name%(text: &str) -> Option<i64> {
    let mut words = text.split_whitespace();
    let mut sum = 0;
    let mut last: i64 = words.next()?.parse().ok()?;
    while let Some(sign) = words.next() {
        let number: i64 = words.next()?.parse().ok()?;
        match sign {
            "+" => {
                sum += last;
                last = number;
            }
            "-" => {
                sum += last;
                last = -number;
            }
            "*" => last *= number,
            _ => return None,
        }
    }
    Some(sum + last)
}
"""


def times_before_plus(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "times-before-plus")
    a, b, c, d, e = draw.numbers("number", 5, 2, 30)
    calls: dict[str, tuple[str, int | None]] = {
        "plus and then times": (f"{a} + {b} * {c}", a + b * c),
        "times and then plus": (f"{a} * {b} + {c}", a * b + c),
        "minus and then times": (f"{a} - {b} * {c}", a - b * c),
        "two times with plus between them": (f"{a} * {b} + {c} * {d}", a * b + c * d),
        "three numbers with minus": (f"{a} - {b} - {c}", a - b - c),
        "minus and then plus": (f"{a} - {b} + {c}", a - b + c),
        "times twice after minus": (f"{a} - {b} * {c} * {d} + {e}", a - b * c * d + e),
        "a number below zero": (f"-{a} * {b} + {c}", -a * b + c),
        "times a number below zero": (f"{a} + {b} * -{c}", a - b * c),
        "times zero": (f"{a} + {b} * 0 + {c}", a + c),
        "one number": (f"{a}", a),
        "more spaces": (f"  {a}   +  {b} * {c} ", a + b * c),
        "a sign at the end": (f"{a} +", None),
        "two numbers without a sign": (f"{a} {b}", None),
        "an unknown sign": (f"{a} / {b}", None),
        "a word": (f"{a} + many", None),
        "nothing": ("", None),
    }
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("calculate", "evaluate", "amount_of")),
            "feature": draw.word("feature"),
            "text": f"{a} + {b} * {c}",
            "right": a + b * c,
        },
        prompt="""`%name%` in src/lib.rs works out a text such as "%text%", with whole numbers and
the signs `+`, `-` and `*`, all with spaces between them. As in school, `*` comes before `+` and
`-`, so this text gives %right%, and signs of the same rank go from left to right. A number can be
below zero, such as `-3`. Everything else is no calculation and gives `None`. Some results are wrong
now. Fix src/lib.rs only, keep the signature and add no crates.""",
        good={"src/lib.rs": CALCULATE},
        imports="use app::%name%;",
        seen=("two numbers", '%name%("2 + 3")', "Some(5)"),
        calls={name: (f"%name%({shown(text)})", right) for name, (text, right) in calls.items()},
        plant=("left-to-right", "minus-is-forgotten", "minus-takes-the-rest"),
        wrongs={
            "left-to-right": (
                "goes from left to right for all signs",
                '"*" => last *= number,',
                '"*" => {\n                last = (sum + last) * number;\n'
                "                sum = 0;\n            }",
            ),
            "minus-is-forgotten": (
                "forgets the minus before a product",
                '"*" => last *= number,',
                '"*" => last = last.abs() * number,',
            ),
            "minus-takes-the-rest": (
                "takes everything after a minus away",
                "                sum += last;\n                last = -number;\n",
                "                let rest: Vec<&str> = words.collect();\n"
                '                let rest = format!("{number} {}", rest.join(" "));\n'
                "                return Some(sum + last - %name%(&rest)?);\n",
            ),
            "plus-first": (
                "adds before it multiplies",
                "                sum += last;\n                last = number;\n",
                "                last += number;\n",
            ),
            "end-is-ignored": (
                "takes a sign at the end for nothing",
                "words.next()?.parse().ok()?;\n        match sign",
                'words.next().unwrap_or("0").parse().ok()?;\n        match sign',
            ),
            "unknown-is-plus": (
                "goes on after a sign that it does not know",
                "_ => return None,",
                "_ => sum += number,",
            ),
            "nothing-is-zero": (
                "takes an empty text for zero",
                "= words.next()?.parse().ok()?;\n    while",
                '= words.next().unwrap_or("0").parse().ok()?;\n    while',
            ),
        },
    )


# ---------- time before the beginning ----------

DAYS = """//! Times of %feature%, in minutes from the start.

/// The day and the minute of that day. The day before the start is -1.
pub fn %name%(minutes: i64) -> (i64, i64) {
    (minutes.div_euclid(%whole%), minutes.rem_euclid(%whole%))
}
"""


def before_the_start(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "time-before-the-start")
    whole = draw.one_of("whole", (1440, 720, 480, 600))
    part, more = draw.number("part", 2, 200), draw.number("more", 201, 470)
    moments = {
        "the start": 0,
        "on the first day": part,
        "the last minute of the first day": whole - 1,
        "the first minute of the second day": whole,
        "on the fifth day": 4 * whole + more,
        "a minute before the start": -1,
        "on the day before the start": -part,
        "a whole day before the start": -whole,
        "a minute more than a day before": -whole - 1,
        "on the third day before the start": -2 * whole - more,
        "ten days before the start": -10 * whole,
        "a year before the start": -365 * whole + part,
    }
    line = "(minutes.div_euclid(%whole%), minutes.rem_euclid(%whole%))"
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("day_and_minute", "day_of", "split_minutes")),
            "feature": draw.word("feature"),
            "whole": whole,
            "part": part,
            "minute": whole - part,
        },
        prompt="""A day of this machine has %whole% minutes. `%name%` in src/lib.rs tells on which
day a moment lies and in which minute of that day, when the moment is given in minutes from the
start. The first day has the number 0 and its first minute too. Moments before the start are below
zero: the day before is day -1, and it also runs from minute 0 to its last minute, so `%name%` gives
`(-1, %minute%)` for -%part%. For some moments the result is wrong at present. Fix src/lib.rs only.
""",
        good={"src/lib.rs": DAYS},
        imports="use app::%name%;",
        seen=("one minute after the start", "%name%(1)", "(0, 1)"),
        calls={
            name: (f"%name%({minutes})", divmod(minutes, whole))
            for name, minutes in moments.items()
        },
        plant=("cuts-to-zero", "day-before-only", "minutes-from-the-end"),
        wrongs={
            "cuts-to-zero": (
                "rounds the day towards zero",
                line,
                "(minutes / %whole%, minutes % %whole%)",
            ),
            "day-before-only": (
                "takes one day more off, also at the first minute of a day",
                line,
                "if minutes < 0 {\n        (minutes / %whole% - 1, minutes.rem_euclid(%whole%))\n"
                "    } else {\n        (minutes / %whole%, minutes % %whole%)\n    }",
            ),
            "minutes-from-the-end": (
                "counts the minutes of a day before the start from its end",
                "minutes.rem_euclid(%whole%)",
                "(minutes % %whole%).abs()",
            ),
            "day-towards-zero": (
                "has the right minute and the wrong day",
                "minutes.div_euclid(%whole%)",
                "minutes / %whole%",
            ),
            "no-day-before": (
                "takes every moment before the start for the start",
                "    (minutes",
                "    let minutes = minutes.max(0);\n    (minutes",
            ),
            "same-as-after": (
                "treats a moment before the start like one after it",
                "    (minutes",
                "    let minutes = minutes.abs();\n    (minutes",
            ),
            "last-minute-is-next": (
                "gives the last minute to the next day",
                "minutes.div_euclid(%whole%)",
                "(minutes + 1).div_euclid(%whole%)",
            ),
        },
    )
