"""Private families: a fault in the Rust code of one file."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, code_task, shown

# ---------- a sum that does not fit into its type ----------

MEAN = """//! The mean of the %things% of %feature%.

/// Rounded down. `None` when there are no values.
pub fn %name%(values: &[u32]) -> Option<u32> {
    if values.is_empty() {
        return None;
    }
    let sum: u64 = values.iter().map(|value| u64::from(*value)).sum();
    Some((sum / values.len() as u64) as u32)
}
"""


def wide_sum(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "sum-that-does-not-fit")
    most = 2**32 - 1
    low, high = draw.number("low", 1, 40), draw.number("high", 3_000_000_000, 4_000_000_000)
    lists = {
        "two large values": [high, high + 7],
        "three largest values": [most] * 3,
        "a largest value and a zero": [most, 0],
        "three small values": [low, low + 1, low + 5],
        "one value": [high],
        "a zero": [0],
        "two values with an odd sum": [low, low + 1],
        "large and small values": [high, low, high - 9, low + 2, most],
    }
    whole = "let sum: u64 = values.iter().map(|value| u64::from(*value)).sum();\n    "
    return code_task(
        draw,
        lang="rust",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("mean", "average", "mean_of")),
            "feature": draw.word("feature"),
            "things": draw.one_of("things", ("readings", "sizes", "distances", "counters")),
            "pair": f"&[{high}, {high + 7}]",
            "of_pair": (2 * high + 7) // 2,
        },
        prompt="""`%name%` in src/lib.rs returns the mean of its values, rounded down, and `None`
when there are none. With large values the program stops or the mean is wrong. Every list of `u32`
values has to work, for example `%name%(%pair%)`, which is `Some(%of_pair%)`. Fix src/lib.rs only,
keep the signature, and add no crates.""",
        good={"src/lib.rs": MEAN},
        imports="use app::%name%;",
        seen=("a few small values", "%name%(&[2, 4, 6])", "Some(4)"),
        calls={
            **{
                name: (f"%name%(&{values})", sum(values) // len(values))
                for name, values in lists.items()
            },
            "no values": ("%name%(&[])", None),
            "a thousand large values": (f"%name%(&vec![{high}; 1000])", high),
        },
        plant=("narrow-sum", "wraps", "stays-at-the-top", "halves"),
        wrongs={
            "narrow-sum": (
                "adds in the type of the values",
                whole + "Some((sum / values.len() as u64) as u32)",
                "let sum: u32 = values.iter().sum();\n    Some(sum / values.len() as u32)",
            ),
            "wraps": (
                "lets the sum start again at zero",
                whole + "Some((sum / values.len() as u64) as u32)",
                "let sum = values.iter().fold(0u32, |sum, value| sum.wrapping_add(*value));\n"
                "    Some(sum / values.len() as u32)",
            ),
            "stays-at-the-top": (
                "stops adding at the largest value of the type",
                whole + "Some((sum / values.len() as u64) as u32)",
                "let sum = values.iter().fold(0u32, |sum, value| sum.saturating_add(*value));\n"
                "    Some(sum / values.len() as u32)",
            ),
            "halves": (
                "divides each value before it adds them",
                whole + "Some((sum / values.len() as u64) as u32)",
                "let count = values.len() as u32;\n"
                "    Some(values.iter().map(|value| value / count).sum())",
            ),
            "rounds-up": (
                "rounds up",
                "sum / values.len() as u64",
                "sum.div_ceil(values.len() as u64)",
            ),
            "zero": ("returns zero for no values", "return None;", "return Some(0);"),
            "first-and-last": (
                "looks only at the ends of the list",
                whole + "Some((sum / values.len() as u64) as u32)",
                "let ends = u64::from(values[0]) + u64::from(values[values.len() - 1]);\n"
                "    Some((ends / 2) as u32)",
            ),
        },
    )


# ---------- a text is cut between its letters ----------

SHORT = """//! Οι τίτλοι της λίστας για %feature%.

/// Τα γράμματα ενός τίτλου.
pub fn letters(title: &str) -> usize {
    title.chars().count()
}

pub fn %name%(title: &str, most: usize) -> String {
    if letters(title) <= most {
        return title.to_string();
    }
    let kept: String = title.chars().take(most).collect();
    format!("{kept}%end%")
}
"""


def whole_letters(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "cut-between-letters-greek")
    end = draw.one_of("end", ("…", "~", "»"))
    nouns = (
        "θάλασσα",
        "πρωινός καφές",
        "μικρό λιμάνι",
        "ψηλό βουνό",
        "νέα γέφυρα",
        "ήσυχος δρόμος",
    )
    title, other = draw.some_of("title", 2, nouns)
    most = draw.number("most", 3, 6)

    def right(text: str, count: int) -> str:
        return text if len(text) <= count else text[:count] + end

    titles = {
        "a Greek title": (title, most),
        "another one, a letter less": (other, most - 1),
        "Greek and Latin letters": (f"ab {title}", 4),
        "just as many letters": (title, len(title)),
        "one letter too many": (title, len(title) - 1),
        "Latin letters": ("small harbour", most),
        "one letter": ("ώ", 1),
        "none allowed": (other, 0),
        "no title": ("", 3),
        "signs of four bytes": ("🚲🚲🚲🚲", 2),
    }
    return code_task(
        draw,
        lang="rust",
        said="el",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("shorten", "short_title", "cut_title")),
            "feature": draw.word("feature"),
            "end": end,
            "title": title,
            "most": most,
            "short": right(title, most),
        },
        prompt="""Η `%name%` στο `src/lib.rs` κρατά τα πρώτα `most` γράμματα ενός τίτλου και βάζει
`%end%` στο τέλος, ενώ ένας τίτλος που έχει έως και `most` γράμματα μένει όπως είναι. Με αγγλικούς
τίτλους δουλεύει, με ελληνικούς όμως σταματά το πρόγραμμα ή βγαίνει λάθος κείμενο. Για παράδειγμα,
το `%name%("%title%", %most%)` πρέπει να δίνει `"%short%"`. Διόρθωσε μόνο το `src/lib.rs`, κράτα τις
υπογραφές και μην προσθέσεις crates. Η `letters` δίνει το πλήθος των γραμμάτων, και αυτό δεν
αλλάζει.""",
        good={"src/lib.rs": SHORT},
        imports="use app::{letters, %name%};",
        seen=("a short title", '%name%("sea", 5)', '"sea"'),
        calls={
            **{
                name: (f"%name%({shown(text)}, {count})", right(text, count))
                for name, (text, count) in titles.items()
            },
            "letters of a Greek title": (f"letters({shown(other)})", len(other)),
        },
        plant=("cuts-bytes", "asks-for-bytes", "drops-the-title"),
        wrongs={
            "cuts-bytes": (
                "cuts at a place that is counted in bytes",
                "let kept: String = title.chars().take(most).collect();",
                "let kept = &title[..most];",
            ),
            "asks-for-bytes": (
                "compares the bytes with the letters",
                "if letters(title) <= most",
                "if title.len() <= most",
            ),
            "drops-the-title": (
                "returns nothing when the place is inside a letter",
                "let kept: String = title.chars().take(most).collect();",
                'let kept = title.get(..most).unwrap_or("");',
            ),
            "broken-letters": (
                "takes each byte for a letter",
                "title.chars().take(most).collect()",
                "title.bytes().take(most).map(char::from).collect()",
            ),
            "end-counts-too": (
                "counts the sign at the end as a letter",
                ".take(most)",
                ".take(most.saturating_sub(1))",
            ),
            "one-too-early": (
                "cuts a title that fits",
                "letters(title) <= most",
                "letters(title) < most",
            ),
            "no-sign": ("leaves out the sign at the end", 'format!("{kept}%end%")', "kept"),
        },
    )
