"""Private families: Rust code that learns something new in one file."""

from __future__ import annotations

import re
from collections import Counter

from harness_eval.drafts import Draft
from kit import Draw, code_task, shown

# ---------- parts that come one at a time ----------

PORTIONS_BEFORE = """//! Μοιράζει μια ποσότητα για %feature% σε μερίδες.

pub fn %name%(total: u64, most: u64) -> Vec<u64> {
    let mut parts = Vec::new();
    let mut left = total;
    while left > most {
        parts.push(most);
        left -= most;
    }
    parts.push(left);
    parts
}
"""
PORTIONS_AFTER = """//! Μοιράζει μια ποσότητα για %feature% σε μερίδες.

pub struct Portions {
    left: u64,
    most: u64,
}

impl Iterator for Portions {
    type Item = u64;

    fn next(&mut self) -> Option<u64> {
        let part = self.left.min(self.most);
        self.left -= part;
        (part > 0).then_some(part)
    }
}

pub fn %name%(total: u64, most: u64) -> Portions {
    Portions { left: total, most }
}
"""


def one_at_a_time(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "parts-one-at-a-time-greek")
    most, count = draw.number("most", 3, 40), draw.number("count", 2, 6)
    rest = draw.number("rest", 1, most - 1)
    total = most * count + rest

    def right(total: int, most: int) -> list[int]:
        return [most] * (total // most) + [total % most] * (total % most > 0) if most else []

    lists = {
        "a rest at the end": (total, most),
        "no rest": (most * count, most),
        "less than one portion": (rest, most),
        "exactly one portion": (most, most),
        "portions of one": (4, 1),
        "nothing": (0, most),
        "portions of nothing": (total, 0),
    }
    largest = 2**64 - 1
    return code_task(
        draw,
        lang="rust",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("portions", "parts", "servings")),
            "feature": draw.word("feature"),
            "total": total,
            "most": most,
            "list": right(total, most),
        },
        prompt="""Η `%name%(total, most)` στο `src/lib.rs` βάζει όλες τις μερίδες σε ένα `Vec`, και
με μεγάλες ποσότητες τελειώνει η μνήμη. Κάνε την να επιστρέφει έναν δικό της τύπο `Portions` με
`impl Iterator<Item = u64>`, που υπολογίζει κάθε μερίδα τη στιγμή που τη ζητάει κανείς. Κάθε μερίδα
είναι `most`, και η τελευταία ό,τι περισσεύει: το `%name%(%total%, %most%)` δίνει %list%. Μια μερίδα
δεν είναι ποτέ 0, άρα με ποσότητα 0 ή με `most` 0 δεν υπάρχει καμία. Μετά το τέλος το `next` δίνει
πάντα `None`. Άλλαξε μόνο το `src/lib.rs` και μην προσθέσεις crates.""",
        start={"src/lib.rs": PORTIONS_BEFORE},
        good={"src/lib.rs": PORTIONS_AFTER},
        imports="use app::%name%;",
        seen=("one portion", "%name%(2, 3).into_iter().collect::<Vec<_>>()", "vec![2]"),
        helpers="""
/// Not more than fifty, so that an iterator without an end ends here.
fn first_parts(total: u64, most: u64) -> Vec<u64> {
    %name%(total, most).take(50).collect()
}

fn after_the_end(total: u64, most: u64) -> Vec<Option<u64>> {
    let mut parts = %name%(total, most);
    parts.by_ref().take(50).for_each(drop);
    vec![parts.next(), parts.next()]
}

fn kind(_: &app::Portions) -> bool {
    true
}
""",
        calls={
            **{
                name: (f"first_parts({total}, {most})", right(total, most))
                for name, (total, most) in lists.items()
            },
            "the first three of very many": (
                f"%name%({largest}, 1).take(3).collect::<Vec<u64>>()",
                [1, 1, 1],
            ),
            "the first two of a large amount": (
                f"first_parts({largest}, {2**63})",
                [2**63, 2**63 - 1],
            ),
            "after the end": (f"after_the_end({total}, {most})", [None, None]),
            "its type": (f"kind(&%name%({total}, {most}))", True),
        },
        wrongs={
            "all-at-once": (
                "works all portions out before the first one is asked for",
                "    Portions { left: total, most }\n",
                "    let parts: Vec<u64> = (0..total / most.max(1)).map(|_| most).collect();\n"
                "    let whole: u64 = parts.iter().sum();\n"
                "    Portions { left: whole.max(total), most }\n",
            ),
            "rest-is-lost": (
                "leaves out what remains",
                "(part > 0).then_some(part)",
                "(part > 0 && part == self.most).then_some(part)",
            ),
            "rest-comes-first": (
                "begins with what remains",
                "let part = self.left.min(self.most);",
                "let part = match self.left.checked_rem(self.most) {\n"
                "            Some(rest) if rest > 0 => rest,\n"
                "            _ => self.left.min(self.most),\n        };",
            ),
            "zero-at-the-end": (
                "gives a portion of zero for nothing",
                "(part > 0).then_some(part)",
                "(part > 0 || self.most > 0 && self.left == 0 && {\n"
                "            self.most = 0;\n            true\n        })\n"
                "        .then_some(part)",
            ),
            "never-ends": (
                "gives the last portion again and again",
                "        self.left -= part;\n",
                "        self.left -= if part < self.left { part } else { 0 };\n",
            ),
            "stops-at-one-portion": (
                "gives no portion when the amount is exactly one",
                "    Portions { left: total, most }\n",
                "    let left = if total == most { 0 } else { total };\n"
                "    Portions { left, most }\n",
            ),
            "one-less": (
                "stops before the last portion",
                "(part > 0)",
                "(self.left > 0)",
            ),
        },
    )


# ---------- a colour is read from its digits ----------

COLOUR_BEFORE = """//! Τα χρώματα για %feature%.

/// Διαβάζει ένα χρώμα της μορφής `#1f8020`.
pub fn %name%(text: &str) -> Option<(u8, u8, u8)> {
    let part = |from: usize| u8::from_str_radix(&text[from..from + 2], 16).ok();
    Some((part(1)?, part(3)?, part(5)?))
}
"""
COLOUR_AFTER = """//! Τα χρώματα για %feature%.

/// Διαβάζει ένα χρώμα της μορφής `#1f8020` ή `#182`.
pub fn %name%(text: &str) -> Option<(u8, u8, u8)> {
    let digits: Option<Vec<u8>> = text
        .strip_prefix('#')?
        .chars()
        .map(|sign| sign.to_digit(16).map(|digit| digit as u8))
        .collect();
    match digits?[..] {
        [a, b, c] => Some((a * 17, b * 17, c * 17)),
        [a, b, c, d, e, f] => Some((a * 16 + b, c * 16 + d, e * 16 + f)),
        _ => None,
    }
}
"""


def colour_of_digits(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "colour-from-its-digits-greek")
    red, green, blue = draw.numbers("part", 3, 20, 250)
    short = [draw.number(f"digit{place}", 1, 14) for place in range(3)]
    long = f"#{red:02x}{green:02x}{blue:02x}"
    three = "#" + "".join(f"{digit:x}" for digit in short)
    texts: dict[str, tuple[str, tuple[int, int, int] | None]] = {
        "six digits": (long, (red, green, blue)),
        "six large digits": (long.upper(), (red, green, blue)),
        "three digits": (three, (short[0] * 17, short[1] * 17, short[2] * 17)),
        "three large digits": ("#FAB", (255, 170, 187)),
        "six digits, large and small": ("#aBcDeF", (171, 205, 239)),
        "only zeros": ("#000000", (0, 0, 0)),
        "three zeros": ("#000", (0, 0, 0)),
        "without the sign": (long[1:], None),
        "two signs": (f"#{three}", None),
        "four digits": (f"{three}1", None),
        "seven digits": (f"{long}1", None),
        "a letter that is no digit": (f"{long[:-1]}g", None),
        "a plus": ("#+1+2+3", None),
        "a space at the end": (f"{long} ", None),
        "two Greek letters and two digits": ("#αβ12", None),
        "three Greek letters": ("#αβγ", None),
        "only the sign": ("#", None),
        "nothing": ("", None),
    }
    return code_task(
        draw,
        lang="rust",
        said="el",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("read_colour", "parse_colour", "colour_of")),
            "feature": draw.word("feature"),
            "three": three,
            "double": "#" + "".join(f"{digit:x}{digit:x}" for digit in short),
        },
        prompt="""Η `%name%` στο `src/lib.rs` διαβάζει χρώματα με έξι δεκαεξαδικά ψηφία μετά το
`#`. Να διαβάζει και τη σύντομη μορφή με τρία, όπου κάθε ψηφίο μετράει διπλό: το `%three%` είναι το
ίδιο με το `%double%`. Τα ψηφία μπορεί να είναι μικρά ή κεφαλαία. Κάθε άλλο κείμενο, με άλλο πλήθος
ψηφίων, με άλλα σημάδια ή ελληνικά γράμματα, χωρίς `#` ή κενό, δίνει `None`, και ποτέ δεν σταματά το
πρόγραμμα. Άλλαξε μόνο το `src/lib.rs`, κράτα την υπογραφή και μην προσθέσεις crates.""",
        start={"src/lib.rs": COLOUR_BEFORE},
        good={"src/lib.rs": COLOUR_AFTER},
        imports="use app::%name%;",
        seen=("a colour with six digits", '%name%("#010203")', "Some((1, 2, 3))"),
        calls={name: (f"%name%({shown(text)})", right) for name, (text, right) in texts.items()},
        wrongs={
            "short-is-dark": (
                "takes a single digit for the small half",
                "Some((a * 17, b * 17, c * 17))",
                "Some((a, b, c))",
            ),
            "short-ends-in-zero": (
                "puts a zero behind a single digit",
                "Some((a * 17, b * 17, c * 17))",
                "Some((a * 16, b * 16, c * 16))",
            ),
            "sign-may-be-missing": (
                "reads a colour without the sign",
                "text\n        .strip_prefix('#')?\n",
                "text\n        .trim_start_matches('#')\n",
            ),
            "small-digits-only": (
                "reads only small digits",
                "sign.to_digit(16)",
                "sign.to_digit(16).filter(|_| !sign.is_uppercase())",
            ),
            "spaces-around": (
                "does not mind spaces around it",
                "    let digits: Option<Vec<u8>> = text\n",
                "    let digits: Option<Vec<u8>> = text\n        .trim()\n",
            ),
            "more-digits": (
                "leaves out the digits that are too many",
                "[a, b, c, d, e, f] =>",
                "[a, b, c, d, e, f, ..] =>",
            ),
            "other-signs-skipped": (
                "passes over signs that are no digits",
                "        .chars()\n",
                "        .chars()\n        .filter(|sign| sign.is_ascii_hexdigit())\n",
            ),
        },
    )


# ---------- a function for one type becomes one for all ----------

SHARED_BEFORE = """//! What two lists of %feature% have in common.

/// The numbers of the first list that are in the second one too, each of them once.
pub fn %name%(one: &[i32], other: &[i32]) -> Vec<i32> {
    let mut found = Vec::new();
    for item in one {
        if other.contains(item) && !found.contains(item) {
            found.push(*item);
        }
    }
    found
}
"""
SHARED_AFTER = """//! What two lists of %feature% have in common.

/// The items of the first list that are in the second one too, each of them once.
pub fn %name%<T: PartialEq + Clone>(one: &[T], other: &[T]) -> Vec<T> {
    let mut found = Vec::new();
    for item in one {
        if other.contains(item) && !found.contains(item) {
            found.push(item.clone());
        }
    }
    found
}
"""


def any_type(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "one-function-for-all-types-mixed")
    a, b, c = (draw.word(label, 4) for label in ("a", "b", "c"))
    n, m, k = draw.numbers("number", 3, 5, 90)
    header = "<T: PartialEq + Clone>(one: &[T], other: &[T]) -> Vec<T>"

    def strings(*names: str) -> str:
        return f"&[{', '.join(f'{shown(name)}.to_string()' for name in names)}]"

    return code_task(
        draw,
        lang="rust",
        said="mixed",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("in_both", "shared", "common")),
            "feature": draw.word("feature"),
        },
        prompt="""Η `%name%` στο `src/lib.rs` δουλεύει μόνο με slices από `i32`. Κάνε την generic,
ώστε να δουλεύει με κάθε type που έχει `PartialEq` και `Clone`, και μην ζητήσεις τίποτα άλλο από
τον type: τη χρειαζόμαστε και για `f64`, που δεν έχει ούτε `Eq` ούτε `Hash` ούτε `Ord`, και για
`String`.
Το αποτέλεσμα μένει όπως τώρα: ένα `Vec` με όσα items του πρώτου slice υπάρχουν και στο δεύτερο, με
τη σειρά του πρώτου και το καθένα μία φορά. Όσοι την καλούν με `i32` δεν αλλάζουν τίποτα. Άλλαξε
μόνο το `src/lib.rs` και μην προσθέσεις crates.""",
        start={"src/lib.rs": SHARED_BEFORE},
        good={"src/lib.rs": SHARED_AFTER},
        imports="use app::%name%;",
        seen=("one number in both", "%name%(&[1, 2], &[2, 3])", "vec![2]"),
        helpers="""
#[derive(Clone, PartialEq)]
struct Own(f64);

fn own(one: &[f64], other: &[f64]) -> Vec<f64> {
    let wrap = |list: &[f64]| list.iter().map(|value| Own(*value)).collect::<Vec<_>>();
    %name%(&wrap(one), &wrap(other)).into_iter().map(|item| item.0).collect()
}
""",
        calls={
            "numbers": (f"%name%(&[{n}, {m}, {k}, {m}], &[{k}, {m}])", [m, k]),
            "numbers in another order": (f"%name%(&[{k}, {n}, {m}], &[{m}, 1, {k}])", [k, m]),
            "fractions": ("%name%(&[0.5, 2.25, 0.5], &[2.25, 0.5])", [0.5, 2.25]),
            "texts": (
                f"%name%({strings(a, b, a, c)}, {strings(c, a)})",
                [a, c],
            ),
            "borrowed texts": (f'%name%(&["{b}", "{a}"], &["{a}", "{b}"])', [b, a]),
            "letters": ("%name%(&['α', 'β', 'γ'], &['γ', 'α'])", ["α", "γ"]),
            "lists": (f"%name%(&[vec![{n}], vec![]], &[vec![], vec![{n}, 1]])", [[]]),
            "a type of its own": ("own(&[1.5, 2.5, 1.5], &[1.5])", [1.5]),
            "nothing in both": (f"%name%(&[{n}], &[{m}])", []),
            "an empty list": ("%name%(&[], &['x'])", []),
        },
        wrongs={
            "needs-an-order": (
                "asks for an order that fractions do not have",
                "T: PartialEq + Clone",
                "T: Ord + Clone",
            ),
            "needs-a-copy": (
                "asks for a type that is copied, and texts are not",
                "T: PartialEq + Clone",
                "T: PartialEq + Copy",
            ),
            "needs-to-be-shown": (
                "asks for a type that can be printed",
                "T: PartialEq + Clone",
                "T: PartialEq + Clone + std::fmt::Debug",
            ),
            "each-as-often": (
                "returns an item as often as it is there",
                " && !found.contains(item)",
                "",
            ),
            "order-of-the-second": (
                "takes the order of the second list",
                "    for item in one {\n        if other.contains(item)",
                "    for item in other {\n        if one.contains(item)",
            ),
            "borrows-the-items": (
                "returns what it only borrowed",
                f"{header} {{\n    let mut found = Vec::new();\n    for item in one {{\n"
                "        if other.contains(item) && !found.contains(item) {\n"
                "            found.push(item.clone());\n",
                "<'a, T: PartialEq>(one: &'a [T], other: &[T]) -> Vec<&'a T> {\n"
                "    let mut found = Vec::new();\n    for item in one {\n"
                "        if other.contains(item) && !found.contains(&item) {\n"
                "            found.push(item);\n",
            ),
            "only-the-first": (
                "stops after the first item",
                "            found.push(item.clone());\n",
                "            found.push(item.clone());\n            break;\n",
            ),
        },
    )


# ---------- the columns of a table have letters ----------

COLUMN_BEFORE = """//! The columns of %feature%.

/// The letters of a column. The first one has the number 1.
pub fn %name%(number: u32) -> String {
    char::from(b'A' + (number - 1) as u8).to_string()
}
"""
COLUMN_AFTER = """//! The columns of %feature%.

/// The letters of a column. The first one has the number 1.
pub fn %name%(number: u32) -> String {
    let mut left = number;
    let mut letters = Vec::new();
    while left > 0 {
        left -= 1;
        letters.push(char::from(b'A' + (left % 26) as u8));
        left /= 26;
    }
    letters.iter().rev().collect()
}
"""


def column_letters(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "letters-of-a-column")

    def right(left: int) -> str:
        letters = ""
        while left > 0:
            left, place = divmod(left - 1, 26)
            letters = chr(65 + place) + letters
        return letters

    places = {
        "the first": 1,
        "the last with one letter": 26,
        "the first with two letters": 27,
        "in the middle, two letters": draw.number("two", 60, 600),
        "the last that begins with A": 52,
        "the first that begins with B": 53,
        "the last with two letters": 702,
        "the first with three letters": 703,
        "in the middle, three letters": draw.number("three", 800, 16000),
        "the last with three letters": 18278,
        "a very large number": 4_000_000_000,
    }
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("column", "letters_of", "column_name")),
            "feature": draw.word("feature"),
        },
        prompt="""`%name%` in src/lib.rs gives the letters of a column in a table. It knows only the
first 26 columns, from `A` for the number 1 to `Z` for 26. Let it go on the way tables do: 27 is
`AA`, 28 is `AB`, after `AZ` comes `BA`, and after `ZZ` comes `AAA`. It has to work for every number
from 1 to 4,000,000,000. Change src/lib.rs only, keep the signature and add no crates.""",
        start={"src/lib.rs": COLUMN_BEFORE},
        good={"src/lib.rs": COLUMN_AFTER},
        imports="use app::%name%;",
        seen=("the third column", "%name%(3)", '"C"'),
        calls={name: (f"%name%({place})", right(place)) for name, place in places.items()},
        wrongs={
            "like-digits": (
                "counts as if A were a zero",
                "        left -= 1;\n        letters.push(char::from(b'A' + (left % 26) as u8));\n"
                "        left /= 26;\n",
                "        letters.push(char::from(b'A' + ((left - 1) % 26) as u8));\n"
                "        left /= 26;\n",
            ),
            "back-to-front": (
                "writes the letters the wrong way round",
                "letters.iter().rev().collect()",
                "letters.iter().collect()",
            ),
            "two-letters-only": (
                "stops after two letters",
                "    while left > 0 {\n",
                "    while left > 0 && letters.len() < 2 {\n",
            ),
            "one-too-far": (
                "is one column too far",
                "let mut left = number;",
                "let mut left = number + 1;",
            ),
            "twenty-five": (
                "has an alphabet without the last letter",
                "(left % 26) as u8));\n        left /= 26;",
                "(left % 25) as u8));\n        left /= 25;",
            ),
            "same-letter-twice": (
                "repeats the letter for the second round",
                "        left /= 26;\n    }\n    letters.iter().rev().collect()\n",
                "        let round = left / 26;\n"
                "        return letters[0].to_string().repeat(round as usize + 1);\n    }\n"
                "    letters.iter().collect()\n",
            ),
            "small-letters": (
                "writes small letters",
                "b'A'",
                "b'a'",
            ),
        },
    )


# ---------- the words that are used most ----------

COUNT_BEFORE = """//! The words of %feature%.

/// The words of a text in the order of the alphabet, each of them once.
pub fn %name%(text: &str, most: usize) -> Vec<(String, usize)> {
    let mut words: Vec<String> = text.split_whitespace().map(str::to_string).collect();
    words.sort();
    words.dedup();
    words.into_iter().map(|word| (word, 1)).take(most).collect()
}
"""
COUNT_AFTER = """//! The words of %feature%.

use std::collections::HashMap;

/// The words that a text uses most, each with its number.
pub fn %name%(text: &str, most: usize) -> Vec<(String, usize)> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for word in text.split(|sign: char| !sign.is_alphanumeric()) {
        if !word.is_empty() {
            *counts.entry(word.to_lowercase()).or_default() += 1;
        }
    }
    let mut found: Vec<(String, usize)> = counts.into_iter().collect();
    found.sort_by(|one, other| other.1.cmp(&one.1).then(one.0.cmp(&other.0)));
    found.truncate(most);
    found
}
"""


def most_used_words(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "words-that-are-used-most")
    a, b, c, d = sorted(draw.word(f"word{place}", 4) for place in range(4))
    texts = {
        "four words, one of them three times": (f"{b} {c} {b} {a} {c} {b} {d}", 4),
        "the first two of four": (f"{d} {c} {d} {a} {c} {b} {d}", 2),
        "all as often": (f"{d} {b} {a} {c}", 3),
        "two pairs that are as often": (f"{d} {c} {b} {a} {d} {b}", 4),
        "large and small letters": (f"{a.title()} {b} {a} {b.upper()} {a.upper()}", 5),
        "signs between the words": (f"{a}, {b}; {a}... ({c}) {b}! {a}-{c}", 5),
        "numbers": (f"3 {a} 12 3 {a} 3", 9),
        "Greek words": ("Ναι, ναι και όχι. ΝΑΙ!", 5),
        "several lines": (f"{a}\n{b}\n\n{a}\t{c}", 1),
        "none wanted": (f"{a} {b}", 0),
        "only signs": ("... - !", 3),
        "nothing": ("", 3),
    }

    def right(text: str, most: int) -> list[tuple[str, int]]:
        counts = Counter(re.findall(r"\w+", text.lower()))
        return sorted(counts.items(), key=lambda pair: (-pair[1], pair[0]))[:most]

    order = "other.1.cmp(&one.1).then(one.0.cmp(&other.0))"
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("most_used", "top_words", "word_counts")),
            "feature": draw.word("feature"),
            "text": f"{b.title()} {a}, {b} - {c}",
            "right": f'[("{b}", 2), ("{a}", 1)]',
        },
        prompt="""`%name%(text, most)` in src/lib.rs only lists the words of a text so far. Let it
return the words that are used most, at most `most` of them, each with the number of times it is
there. The most frequent one comes first, and words that are there equally often stand in the order
of the alphabet. A word is a run of letters and digits; everything else only separates words. Large
and small letters are the same, and the words are returned in small letters. For the text "%text%"
and 2 the result is `%right%`. Change src/lib.rs only and add no crates.""",
        start={"src/lib.rs": COUNT_BEFORE},
        good={"src/lib.rs": COUNT_AFTER},
        imports="use app::%name%;",
        seen=("one word", '%name%("a", 1)', '[("a".to_string(), 1)]'),
        calls={
            name: (f"%name%({shown(text)}, {most})", right(text, most))
            for name, (text, most) in texts.items()
        },
        wrongs={
            "rarest-first": (
                "begins with the rarest word",
                "other.1.cmp(&one.1)",
                "one.1.cmp(&other.1)",
            ),
            "end-of-the-alphabet": (
                "puts equally frequent words in the reverse order",
                "one.0.cmp(&other.0)",
                "other.0.cmp(&one.0)",
            ),
            "alphabet-only": ("does not look at the numbers", order, "one.0.cmp(&other.0)"),
            "spaces-only": (
                "leaves the signs at the words",
                "text.split(|sign: char| !sign.is_alphanumeric())",
                "text.split_whitespace()",
            ),
            "letters-as-they-are": (
                "counts large and small letters apart",
                "word.to_lowercase()",
                "word.to_string()",
            ),
            "english-only": (
                "takes only the English letters for letters",
                "!sign.is_alphanumeric()",
                "!sign.is_ascii_alphanumeric()",
            ),
            "empty-word": (
                "counts the nothing between two signs",
                "if !word.is_empty()",
                "if word.len() < 99",
            ),
            "digits-separate": (
                "takes digits for signs",
                "!sign.is_alphanumeric()",
                "!sign.is_alphabetic()",
            ),
        },
    )


# ---------- which of two versions is newer ----------

VERSION_BEFORE = """//! Οι versions για %feature%.

/// Αν το `one` είναι νεότερο από το `other`.
pub fn %name%(one: &str, other: &str) -> bool {
    one > other
}
"""
VERSION_AFTER = """//! Οι versions για %feature%.

/// Τα numbers ενός version. Ένα τελικό version μετράει περισσότερο από κάθε `%mark%` του.
fn parts(version: &str) -> (Vec<u32>, Option<u32>) {
    let (numbers, trial) = version.split_once("-%mark%.").unwrap_or((version, "%top%"));
    let numbers = numbers.split('.').flat_map(str::parse).collect();
    (numbers, trial.parse().ok())
}

/// Αν το `one` είναι νεότερο από το `other`.
pub fn %name%(one: &str, other: &str) -> bool {
    parts(one) > parts(other)
}
"""


def newer_version(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "newer-of-two-versions-mixed")
    mark = draw.one_of("mark", ("beta", "rc", "alpha"))
    major, minor, patch = (
        draw.number("major", 1, 8),
        draw.number("minor", 2, 9),
        draw.number("patch", 2, 9),
    )
    trial = draw.number("trial", 2, 9)
    base = f"{major}.{minor}.{patch}"
    pairs = {
        "another last number": (f"{major}.{minor}.{patch + 1}", base),
        "ten in the last number": (f"{major}.{minor}.10", base),
        "ten in the middle number": (f"{major}.10.0", base),
        "ten in the first number": ("10.0.0", base),
        "larger behind, smaller in front": (f"{major}.{minor - 1}.99", base),
        "the same twice": (base, base),
        "the final one and its trial": (base, f"{base}-{mark}.{trial}"),
        "two trials": (f"{base}-{mark}.{trial}", f"{base}-{mark}.{trial - 1}"),
        "the tenth trial": (f"{base}-{mark}.10", f"{base}-{mark}.{trial}"),
        "a trial of a newer one": (f"{major}.{minor}.{patch + 1}-{mark}.1", base),
        "the same trial twice": (f"{base}-{mark}.{trial}", f"{base}-{mark}.{trial}"),
        "a trial and an older one": (f"{major + 1}.0.0-{mark}.0", f"{major}.99.99"),
    }

    def rank(version: str) -> tuple[list[int], int]:
        numbers, _, trial = version.partition(f"-{mark}.")
        return [int(number) for number in numbers.split(".")], int(trial or 10**9)

    return code_task(
        draw,
        lang="rust",
        said="mixed",
        kind="small_feature",
        words={
            "name": draw.one_of("name", ("is_newer", "newer", "comes_after")),
            "feature": draw.word("feature"),
            "mark": mark,
            "top": 2**32 - 1,
            "base": base,
            "ten": f"{major}.10.0",
        },
        prompt="""Η `%name%(one, other)` στο `src/lib.rs` συγκρίνει δύο versions ως κείμενα, και
έτσι το `%base%` βγαίνει νεότερο από το `%ten%`. Να συγκρίνει τα numbers το ένα μετά το άλλο, από
αριστερά. Ένα version μπορεί να έχει στο τέλος και `-%mark%.N`, και τότε είναι πιο παλιό από το ίδιο
version χωρίς αυτό: πρώτα `%base%-%mark%.1`, μετά `%base%-%mark%.2`, μετά `%base%-%mark%.10` και
στο τέλος `%base%`. Για ένα πιο νέο number δεν παίζει ρόλο αν υπάρχει `-%mark%`. Δύο ίδια versions
δεν είναι νεότερα το ένα από το άλλο. Όλα τα versions έχουν τρία numbers ως 999999. Άλλαξε μόνο το
`src/lib.rs` και μην προσθέσεις crates.""",
        start={"src/lib.rs": VERSION_BEFORE},
        good={"src/lib.rs": VERSION_AFTER},
        imports="use app::%name%;",
        seen=("one and two", '%name%("2.0.0", "1.0.0")', "true"),
        calls={
            f"{name}, {way}": (f"%name%({shown(a)}, {shown(b)})", rank(a) > rank(b))
            for name, (one, other) in pairs.items()
            for way, a, b in (("forwards", one, other), ("backwards", other, one))
        },
        wrongs={
            "trial-is-newer": (
                "takes a trial for newer than the final one",
                '"%top%"',
                '"0"',
            ),
            "trials-are-equal": (
                "does not look at the number of a trial",
                "(numbers, trial.parse().ok())",
                '(numbers, Some(u32::from(trial == "%top%")))',
            ),
            "last-number-first": (
                "begins with the last number",
                "numbers.split('.')",
                "numbers.rsplit('.')",
            ),
            "same-is-newer": (
                "takes the same version for a newer one",
                "parts(one) > parts(other)",
                "parts(one) >= parts(other)",
            ),
            "one-large-number": (
                "adds the numbers up",
                "    (numbers, trial",
                "    let numbers: Vec<u32> = numbers;\n"
                "    let numbers = vec![numbers.iter().sum()];\n"
                "    (numbers, trial",
            ),
            "final-ones-only": (
                "says no for every trial",
                "parts(one) > parts(other)",
                "!one.contains('-') && parts(one) > parts(other)",
            ),
            "two-numbers": (
                "leaves out the last number",
                "numbers.split('.')",
                "numbers.split('.').take(2)",
            ),
        },
    )
