//! The lines that a change of files takes away and brings, for the person who says yes to it. Only the kernel makes them, from the bytes that the
//! digests of the question mean, so what is read is what is written.

use crate::methods::trust::visible;
use serde::Serialize;

/// So many equal lines stand around a change.
const AROUND: usize = 3;
/// Up to so many pairs of lines the equal ones are looked for. What is larger is shown as gone and as new.
const MOST_PAIRS: usize = 4_000_000;
/// A question shows so much and no more: a person reads it, perhaps on a phone.
const MOST_LINES: usize = 2_000;
const MOST_BYTES: usize = 256 << 10;
const LONGEST_LINE: usize = 2_000;

/// One line as the page and the terminal show it. `~`: some equal lines are left out here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    pub sign: &'static str,
    pub old: Option<usize>,
    pub now: Option<usize>,
    pub text: String,
}

/// What is left of the room of one question.
#[derive(Debug)]
pub struct Room {
    lines: usize,
    bytes: usize,
}

impl Default for Room {
    fn default() -> Self {
        Self {
            lines: MOST_LINES,
            bytes: MOST_BYTES,
        }
    }
}

impl Room {
    fn takes(&mut self, text: &str) -> bool {
        let fits = self.lines > 0 && text.len() <= self.bytes;
        if fits {
            self.lines -= 1;
            self.bytes -= text.len();
        }
        fits
    }
}

/// A text, and the same text without the stored secrets: byte for byte at the same place.
#[derive(Debug)]
pub struct Text<'a> {
    lines: Vec<&'a str>,
    shown: Vec<&'a [u8]>,
}

impl<'a> Text<'a> {
    #[must_use]
    pub fn new(text: &'a str, clean: &'a [u8]) -> Self {
        let lines: Vec<&str> = text.split_inclusive('\n').collect();
        let mut at = 0;
        let shown = lines
            .iter()
            .map(|line| {
                let from = at;
                at += line.len();
                clean.get(from..at).unwrap_or_default()
            })
            .collect();
        Self { lines, shown }
    }

    /// Nothing for a text without an end of a line: it has none of either kind.
    fn ends_as_windows(&self) -> Option<bool> {
        let mut ended = self.lines.iter().filter(|line| line.ends_with('\n'));
        let first = ended.next()?;
        Some(first.ends_with("\r\n") && ended.all(|line| line.ends_with("\r\n")))
    }

    /// One line for a person, and whether they see only a part of it. What nobody would see is written as its number, but for a tab.
    fn line(&self, at: usize, is_windows: bool, other: &Self) -> (String, bool) {
        let line = String::from_utf8_lossy(self.shown[at]);
        let whole = line.strip_suffix("\r\n").filter(|_| is_windows);
        let line = whole.or_else(|| line.strip_suffix('\n')).unwrap_or(&line);
        let length = line.chars().count();
        let begin: String = line.chars().take(LONGEST_LINE).collect();
        let parts: Vec<String> = begin.split('\t').map(visible).collect();
        let mut text = parts.join("\t");
        if length > LONGEST_LINE {
            text.push_str(&format!(" … and {} more characters", length - LONGEST_LINE));
        }
        // Without these words the two lines of such a change would look the same.
        let raw = self.lines[at];
        let has_twin = |twin: &&str| {
            let end = if is_windows { "\r\n" } else { "\n" };
            twin.strip_suffix(end) == Some(raw)
        };
        if !raw.ends_with('\n') && other.lines.iter().any(has_twin) {
            text.push_str(" [without the end of the line]");
        }
        (
            text,
            length > LONGEST_LINE || self.shown[at] != raw.as_bytes(),
        )
    }
}

/// The lines of one file.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Shown {
    pub lines: Vec<Line>,
    pub added: usize,
    pub removed: usize,
    /// So many of the lines had no room.
    pub missing: usize,
    /// So many of the shown lines are not whole: a stored secret is covered in them, or they are too long.
    pub partial: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Same(usize, usize),
    Gone(usize),
    New(usize),
}

#[must_use]
pub fn between(old: &Text<'_>, new: &Text<'_>, room: &mut Room) -> Shown {
    let steps = steps(&old.lines, &new.lines);
    let mut is_near = vec![false; steps.len()];
    for (at, step) in steps.iter().enumerate() {
        if !matches!(step, Step::Same(..)) {
            let to = (at + AROUND + 1).min(steps.len());
            is_near[at.saturating_sub(AROUND)..to].fill(true);
        }
    }
    // A file that had no such ends gets none without a word to the person.
    let is_windows = old.ends_as_windows() == Some(true) && new.ends_as_windows().unwrap_or(true);
    let mut shown = Shown::default();
    let mut is_full = false;
    let mut last = None;
    for (at, step) in steps.iter().enumerate().filter(|(at, _)| is_near[*at]) {
        let (sign, before, now, (text, is_part)) = match *step {
            Step::Same(one, other) => (
                " ",
                Some(one),
                Some(other),
                new.line(other, is_windows, new),
            ),
            Step::Gone(one) => {
                shown.removed += 1;
                ("-", Some(one), None, old.line(one, is_windows, new))
            }
            Step::New(other) => {
                shown.added += 1;
                ("+", None, Some(other), new.line(other, is_windows, old))
            }
        };
        is_full = is_full || !room.takes(&text);
        if is_full {
            shown.missing += 1;
            continue;
        }
        if last.is_some_and(|last| last + 1 < at) {
            shown.lines.push(Line {
                sign: "~",
                old: None,
                now: None,
                text: String::new(),
            });
        }
        last = Some(at);
        shown.partial += usize::from(is_part);
        shown.lines.push(Line {
            sign,
            old: before.map(|line| line + 1),
            now: now.map(|line| line + 1),
            text,
        });
    }
    shown
}

fn steps(old: &[&str], new: &[&str]) -> Vec<Step> {
    let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let ends = old[start..].iter().rev().zip(new[start..].iter().rev());
    let end = ends.take_while(|(a, b)| a == b).count();
    let (old_end, new_end) = (old.len() - end, new.len() - end);
    let mut steps: Vec<Step> = (0..start).map(|at| Step::Same(at, at)).collect();
    middle(
        &old[start..old_end],
        &new[start..new_end],
        start,
        &mut steps,
    );
    steps.extend((0..end).map(|at| Step::Same(old_end + at, new_end + at)));
    steps
}

/// The fewest lines that go and come between two equal ends.
fn middle(gone: &[&str], came: &[&str], start: usize, steps: &mut Vec<Step>) {
    let (height, width) = (gone.len(), came.len() + 1);
    let (mut one, mut other) = (0, 0);
    if gone.len().saturating_mul(came.len()) <= MOST_PAIRS {
        // How many lines the rest of the two has in common, from each pair on. The shorter one has at most 2,000.
        let mut common = vec![0_u16; (height + 1) * width];
        for line in (0..height).rev() {
            for with in (0..came.len()).rev() {
                common[line * width + with] = if gone[line] == came[with] {
                    common[(line + 1) * width + with + 1] + 1
                } else {
                    common[(line + 1) * width + with].max(common[line * width + with + 1])
                };
            }
        }
        while one < gone.len() && other < came.len() {
            if gone[one] == came[other] {
                steps.push(Step::Same(start + one, start + other));
                one += 1;
                other += 1;
            } else if common[(one + 1) * width + other] >= common[one * width + other + 1] {
                steps.push(Step::Gone(start + one));
                one += 1;
            } else {
                steps.push(Step::New(start + other));
                other += 1;
            }
        }
    }
    steps.extend((one..gone.len()).map(|at| Step::Gone(start + at)));
    steps.extend((other..came.len()).map(|at| Step::New(start + at)));
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::{Room, Shown, Text, between};

    fn shown(old: &str, new: &str) -> Shown {
        let (one, other) = (
            Text::new(old, old.as_bytes()),
            Text::new(new, new.as_bytes()),
        );
        between(&one, &other, &mut Room::default())
    }

    /// The lines as `git diff` would write them, with their numbers.
    fn drawn(old: &str, new: &str) -> Vec<String> {
        let number = |line: Option<usize>| line.map_or("-".to_owned(), |line| line.to_string());
        let lines = shown(old, new).lines;
        let lines = lines.iter().map(|line| {
            let place = format!("{} {}", number(line.old), number(line.now));
            format!("{}{place} {}", line.sign, line.text)
        });
        lines.collect()
    }

    #[test]
    fn a_change_has_three_equal_lines_around_it_and_a_mark_in_between() {
        let old: String = (1..=30).map(|line| format!("{line}\n")).collect();
        let new = old.replace("\n10\n", "\nδέκα\n").replace("\n25\n", "\n");
        let lines = drawn(&old, &new);
        assert_eq!(lines[..3], [" 7 7 7", " 8 8 8", " 9 9 9"]);
        assert_eq!(lines[3..5], ["-10 - 10", "+- 10 δέκα"]);
        assert_eq!(lines[7..9], [" 13 13 13", "~- - "]);
        assert_eq!(
            lines[9..],
            [
                " 22 22 22",
                " 23 23 23",
                " 24 24 24",
                "-25 - 25",
                " 26 25 26",
                " 27 26 27",
                " 28 27 28"
            ]
        );
        let found = shown(&old, &new);
        assert_eq!((found.added, found.removed, found.missing), (1, 2, 0));
    }

    #[test]
    fn lines_that_stay_between_two_changes_are_not_gone() {
        assert_eq!(
            drawn("a\nb\nc\n", "x\nb\ny\nc\n"),
            ["-1 - a", "+- 1 x", " 2 2 b", "+- 3 y", " 3 4 c"]
        );
        assert_eq!(drawn("", "a\n"), ["+- 1 a"]);
        assert_eq!(drawn("a\n", ""), ["-1 - a"]);
        assert_eq!(drawn("a\n", "a\n"), [""; 0]);
    }

    #[test]
    fn what_nobody_sees_is_written_out() {
        assert_eq!(
            drawn("a", "a\n"),
            ["-1 - a [without the end of the line]", "+- 1 a"]
        );
        assert_eq!(drawn("a\n", "a\r\n"), ["-1 - a", "+- 1 a\\u{d}"]);
        // The ends of the whole file are no news.
        assert_eq!(
            drawn("a\r\nb\r\n", "a\r\nc\r\n"),
            [" 1 1 a", "-2 - b", "+- 2 c"]
        );
        assert_eq!(drawn("", "\tif x:\u{202e}\n"), ["+- 1 \tif x:\\u{202e}"]);
        // Nor does the last line lose its end unseen in such a file, and a file that had no such ends gets none unseen.
        assert_eq!(
            drawn("a\r\n", "a"),
            ["-1 - a", "+- 1 a [without the end of the line]"]
        );
        assert_eq!(drawn("", "#!/bin/sh\r\n"), ["+- 1 #!/bin/sh\\u{d}"]);
        assert_eq!(drawn("a", "a\r\n"), ["-1 - a", "+- 1 a\\u{d}"]);
        // Half of such an end is no end: without its number these two lines would look the same.
        assert_eq!(drawn("a\r\n", "a\r"), ["-1 - a", "+- 1 a\\u{d}"]);
    }

    #[test]
    fn the_room_is_for_the_whole_question() {
        let text = |count: usize| "x\n".repeat(count);
        let mut room = Room::default();
        let (none, some, more) = (String::new(), text(1_999), text(3));
        let empty = Text::new(&none, none.as_bytes());
        let first = between(&empty, &Text::new(&some, some.as_bytes()), &mut room);
        assert_eq!((first.lines.len(), first.missing), (1_999, 0));
        let second = between(&empty, &Text::new(&more, more.as_bytes()), &mut room);
        assert_eq!(
            (second.lines.len(), second.added, second.missing),
            (1, 3, 2)
        );
        // Of long lines there is room for fewer.
        let wide = format!("{}\n", "x".repeat(1_999)).repeat(200);
        let long = between(
            &empty,
            &Text::new(&wide, wide.as_bytes()),
            &mut Room::default(),
        );
        assert_eq!((long.lines.len(), long.missing, long.partial), (131, 69, 0));
        let longer = shown("", &"x".repeat(2_001));
        assert_eq!((longer.missing, longer.partial), (0, 1));
    }

    #[test]
    fn a_large_change_is_shown_as_gone_and_new() {
        let numbers = |from: usize| (from..from + 2_100).map(|line| format!("{line}\n"));
        let (old, new): (String, String) = (numbers(0).collect(), numbers(1).collect());
        let found = shown(&format!("a\n{old}"), &format!("b\n{new}"));
        assert_eq!((found.added, found.removed), (2_101, 2_101));
    }

    #[test]
    fn a_secret_is_covered_at_its_place() {
        let (old, new) = ("a\nkey\nb\n", "a\nkey\nc\n");
        let clean = |text: &str| text.replace("key", "***").into_bytes();
        let (one, other) = (clean(old), clean(new));
        let found = between(
            &Text::new(old, &one),
            &Text::new(new, &other),
            &mut Room::default(),
        );
        let texts: Vec<&str> = found.lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(texts, ["a", "***", "b", "c"]);
        assert_eq!(found.partial, 1);
    }
}
