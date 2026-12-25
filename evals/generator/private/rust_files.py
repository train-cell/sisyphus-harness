"""Private families: Rust work that goes through several files."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, code_task, must_call, shown

# ---------- an error for the caller, and not the end of the program ----------

TOTAL_BEFORE = """//! The bill of %feature%.

mod line;

/// The sum of all lines, in cents.
pub fn total(text: &str) -> u64 {
    text.lines().map(line::cents).sum()
}
"""
TOTAL_AFTER = """//! The bill of %feature%.

mod line;

/// The sum of all lines, in cents. An error says in which line it is, counted from 1.
pub fn total(text: &str) -> Result<u64, String> {
    let mut sum = 0;
    for (place, line) in text.lines().enumerate() {
        let cents = line::cents(line).map_err(|error| format!("line {}: {error}", place + 1))?;
        sum += cents;
    }
    Ok(sum)
}
"""
LINE_BEFORE = """/// Reads `name;count;cents`.
pub fn cents(line: &str) -> u64 {
    let parts: Vec<&str> = line.split(';').collect();
    let count: u64 = parts[1].trim().parse().unwrap();
    let price: u64 = parts[2].trim().parse().unwrap();
    count * price
}
"""
LINE_AFTER = """/// Reads `name;count;cents`.
pub fn cents(line: &str) -> Result<u64, String> {
    let parts: Vec<&str> = line.split(';').collect();
    let [_, count, price] = parts[..] else {
        return Err(format!("%parts%, not {}", parts.len()));
    };
    Ok(number(count)? * number(price)?)
}

fn number(text: &str) -> Result<u64, String> {
    let text = text.trim();
    text.parse().map_err(|_| format!("%number%: {text}"))
}
"""


def error_for_the_caller(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "error-and-not-the-end")
    a, b, c, typo = (draw.word(label, 5) for label in ("a", "b", "c", "typo"))
    many, few = draw.number("many", 11, 60), draw.number("few", 2, 9)
    price, cheap = draw.number("price", 100, 900), draw.number("cheap", 10, 99)
    parts = draw.one_of("parts", ("a line has 3 parts", "expected 3 parts", "3 parts are needed"))
    number = draw.one_of("number", ("no number", "not a number", "bad number"))
    good = f"{a};{few};{price}"
    texts: dict[str, tuple[str, dict[str, object]]] = {
        "three good lines": (
            f"{good}\n{b};{many};{cheap}\n{c};1;5",
            {"$ok": few * price + many * cheap + 5},
        ),
        "spaces around the numbers": (f"{a}; {few} ;  {price} ", {"$ok": few * price}),
        "a word for the count": (
            f"{good}\n{b};{typo};{cheap}",
            {"$err": f"line 2: {number}: {typo}"},
        ),
        "a word for the price": (f"{a};{few}; {typo} ", {"$err": f"line 1: {number}: {typo}"}),
        "two words": (f"{a};x;y", {"$err": f"line 1: {number}: x"}),
        "a count below zero": (f"{good}\n{good}\n{a};-1;5", {"$err": f"line 3: {number}: -1"}),
        "two parts": (f"{good}\n{b};{many}", {"$err": f"line 2: {parts}, not 2"}),
        "four parts": (f"{b};{many};{cheap};x", {"$err": f"line 1: {parts}, not 4"}),
        "an empty line": (f"{good}\n\n{good}", {"$err": f"line 2: {parts}, not 1"}),
        "two bad lines": (f"{a};x;1\n{b};1", {"$err": f"line 1: {number}: x"}),
        "nothing after the sign": (f"{a};;1", {"$err": f"line 1: {number}: "}),
        "no lines": ("", {"$ok": 0}),
    }
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="small_feature",
        words={"feature": draw.word("feature"), "parts": parts, "number": number, "typo": typo},
        prompt="""One bad line in the text ends the whole program, because src/line.rs panics. Let
`total` in src/lib.rs return a `Result<u64, String>` instead: `Ok` with the sum when all lines are
good, and else an `Err` for the first bad line, with its number counted from 1. The two messages
are:
- `line 2: %parts%, not 4`, when the line does not have exactly three parts between `;`. An empty
line has one part.
- `line 2: %number%: %typo%`, when the count or the price is not a whole number from 0, with that
part as it is written, but without the spaces around it. The count is checked first.

Good lines are read as before. Change only src/lib.rs and src/line.rs, and add no crates.""",
        start={"src/lib.rs": TOTAL_BEFORE, "src/line.rs": LINE_BEFORE},
        good={"src/lib.rs": TOTAL_AFTER, "src/line.rs": LINE_AFTER},
        imports="use app::total;",
        seen=("one line", "sum", "2"),
        seen_before='let sum = format!("{:?}", total("a;2;1"));\n'
        'let sum: u64 = sum.replace("Ok(", "").replace(")", "").parse().unwrap();\n',
        calls={name: (f"total({shown(text)})", right) for name, (text, right) in texts.items()},
        wrongs={
            "from-zero": ("counts the lines from 0", "place + 1", "place"),
            "bad-lines-skipped": (
                "leaves a bad line out of the sum",
                '.map_err(|error| format!("line {}: {error}", place + 1))?;',
                '.map_err(|error| format!("line {}: {error}", place + 1)).unwrap_or(0);',
            ),
            "empty-lines-skipped": (
                "passes over an empty line",
                "text.lines().enumerate()",
                "text.lines().enumerate().filter(|(_, line)| !line.is_empty())",
            ),
            "more-parts-are-fine": (
                "does not mind a fourth part",
                "src/line.rs",
                "let [_, count, price] = parts[..]",
                "let [_, count, price, ..] = parts[..]",
            ),
            "price-first": (
                "looks at the price before the count",
                "src/line.rs",
                "    Ok(number(count)? * number(price)?)\n",
                "    Ok(number(price)? * number(count)?)\n",
            ),
            "spaces-in-the-message": (
                "writes the part with its spaces into the message",
                "src/line.rs",
                "    let text = text.trim();\n    text.parse()",
                "    text.trim().parse()",
            ),
            "last-bad-line": (
                "tells of the last bad line",
                "text.lines().enumerate()",
                "text.lines().enumerate().collect::<Vec<_>>().into_iter().rev()",
            ),
            "below-zero": (
                "takes a number below zero",
                "src/line.rs",
                "    text.parse().map_err(",
                "    text.trim_start_matches('-').parse().map_err(",
            ),
        },
    )


# ---------- a part of a file moves into a file of its own ----------

LIB_BEFORE = """//! The titles of %feature%.

pub fn is_sign(letter: char) -> bool {
    "%signs%".contains(letter)
}

pub fn %clean%(title: &str) -> String {
    let words: Vec<&str> = title.split_whitespace().collect();
    words.join(" ").trim_matches(is_sign).to_string()
}

pub fn heading(title: &str) -> String {
    format!("== {} ==", %clean%(title))
}

pub fn index(titles: &[&str]) -> Vec<String> {
    let mut found: Vec<String> = titles.iter().map(|title| %clean%(title)).collect();
    found.sort();
    found
}
"""
LIB_AFTER = """//! The titles of %feature%.

pub mod %module%;

use %module%::%clean%;

pub fn heading(title: &str) -> String {
    format!("== {} ==", %clean%(title))
}

pub fn index(titles: &[&str]) -> Vec<String> {
    let mut found: Vec<String> = titles.iter().map(|title| %clean%(title)).collect();
    found.sort();
    found
}
"""
OWN_FILE = """//! How a title is written.

pub fn is_sign(letter: char) -> bool {
    "%signs%".contains(letter)
}

pub fn %clean%(title: &str) -> String {
    let words: Vec<&str> = title.split_whitespace().collect();
    words.join(" ").trim_matches(is_sign).to_string()
}
"""


def file_of_its_own(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "file-of-its-own")
    signs = draw.one_of("signs", (".,", ";:", "*-", "!?"))
    a, b, c = sorted(draw.word(label, 5) for label in ("a", "b", "c"))
    module = draw.one_of("module", ("clean", "written", "title"))
    clean = draw.one_of("clean", ("tidy", "cleaned", "plain"))
    titles = {
        "spaces": f"  {a}   {b} ",
        "signs at both ends": f"{signs}{a} {b}{signs[0]}",
        "a sign in the middle": f"{a}{signs[1]} {b}",
        "signs and spaces": f" {signs[0]} {a} {signs[1]}",
        "another sign": f"({a})",
        "only signs": signs * 2,
        "nothing": "",
    }

    def right(title: str) -> str:
        return " ".join(title.split()).strip(signs)

    many = [f"{c} ", f"{signs[0]}{a}", f"{b}  {a}{signs[1]}"]
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="refactor",
        words={
            "feature": draw.word("feature"),
            "signs": signs,
            "module": module,
            "clean": clean,
        },
        prompt="""src/lib.rs grows too long. Move `is_sign` and `%clean%` out of it into the new
file src/%module%.rs, as a public module `%module%` with both functions public in it. `heading` and
`index` stay in src/lib.rs and call `%clean%` from there. Nothing else changes: every function
returns what it returns now. Other programs do not use `is_sign` or `%clean%` yet, so they need no
second name in src/lib.rs. Change only these two files.""",
        start={"src/lib.rs": LIB_BEFORE},
        good={"src/lib.rs": LIB_AFTER, "src/%module%.rs": OWN_FILE},
        structure=must_call(
            ("src/lib.rs", "heading", "%clean%"),
            ("src/%module%.rs", "%clean%", "trim_matches"),
        ),
        imports="use app::{heading, index};",
        seen=("a heading", 'heading("a")', '"== a =="'),
        calls={
            **{
                f"heading, {name}": (f"heading({shown(title)})", f"== {right(title)} ==")
                for name, title in titles.items()
            },
            "an index": (f"index(&{shown(many)})", sorted(right(title) for title in many)),
            "an empty index": ("index(&[])", []),
            "a sign, in the new file": (
                f"app::{module}::is_sign('{signs[1]}')",
                True,
            ),
            "a letter, in the new file": (f"app::{module}::is_sign('a')", False),
            "a title, in the new file": (
                f"app::{module}::{clean}({shown(titles['signs and spaces'])})",
                right(titles["signs and spaces"]),
            ),
        },
        uncalled=("written-anew",),
        wrongs={
            "written-anew": (
                "writes the heading without the function that was moved",
                '    format!("== {} ==", %clean%(title))\n',
                '    let words = title.split_whitespace().collect::<Vec<_>>().join(" ");\n'
                '    format!("== {} ==", words.trim_matches(|sign| "%signs%".contains(sign)))\n',
            ),
            "not-public": (
                "hides the new file from others",
                "pub mod %module%;",
                "mod %module%;",
            ),
            "sign-not-public": (
                "hides one of the functions",
                "src/%module%.rs",
                "pub fn is_sign",
                "fn is_sign",
            ),
            "one-sign": (
                "loses a sign on the way",
                "src/%module%.rs",
                '"%signs%"',
                f'"{signs[0]}"',
            ),
            "spaces-stay": (
                "keeps two spaces between words",
                "src/%module%.rs",
                "title.split_whitespace().collect()",
                "title.trim().split(' ').collect()",
            ),
            "front-only": (
                "takes the signs away only at the beginning",
                "src/%module%.rs",
                "trim_matches",
                "trim_start_matches",
            ),
            "not-sorted": (
                "forgets the order of the index",
                "    found.sort();\n",
                "    found.reverse();\n",
            ),
        },
    )
