//! Every line with its weight, and the choice of the lines that fit into the room. The heaviest come first, and of equal ones the
//! first ones: later errors often follow from them. What stays out leaves a mark with its numbers, and it is counted by its kind.

use super::letters::{digits, shortened};
use super::lines::Lines;
use super::{Filtered, Format, LeftOut};
use std::borrow::Cow;

/// What a line is worth. Names come before places, places before differences, and all of them before explanations: when the
/// room is small, somebody who reads ten names helps themselves better than somebody who reads one long story.
pub(super) mod weight {
    /// How many checks passed and failed, how many errors there are.
    pub(in crate::filters) const TOTAL: u8 = 100;
    /// The name of a failing check.
    pub(in crate::filters) const NAME: u8 = 97;
    /// An error with its code, or the place of a failure.
    pub(in crate::filters) const FAULT: u8 = 95;
    /// What was expected and what came.
    pub(in crate::filters) const DIFFERENCE: u8 = 93;
    /// Where and with what it began and ended.
    pub(in crate::filters) const EDGE: u8 = 80;
    pub(in crate::filters) const DETAIL: u8 = 70;
    pub(in crate::filters) const CODE: u8 = 45;
    pub(in crate::filters) const WARNING: u8 = 40;
    /// From here on down a line gets only a small part of the room.
    pub(in crate::filters) const LIGHT: u8 = 29;
    pub(in crate::filters) const PRINTED: u8 = 25;
    pub(in crate::filters) const PLAIN: u8 = 10;
    pub(in crate::filters) const FAINT: u8 = 3;
    /// Never shown when something is taken out at all.
    pub(in crate::filters) const NOISE: u8 = 0;
}

/// What a line is, for the count of what is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Kind {
    File,
    Failure,
    Error,
    Warning,
    Detail,
    Code,
    Printed,
    Changed,
    Unchanged,
    Generated,
    Frame,
    Passed,
    Step,
    Repeated,
    Other,
}

impl Kind {
    const ALL: [Self; 15] = [
        Self::File,
        Self::Failure,
        Self::Error,
        Self::Warning,
        Self::Detail,
        Self::Code,
        Self::Printed,
        Self::Changed,
        Self::Unchanged,
        Self::Generated,
        Self::Frame,
        Self::Passed,
        Self::Step,
        Self::Repeated,
        Self::Other,
    ];

    const fn name(self) -> &'static str {
        match self {
            Self::File => "files",
            Self::Failure => "lines about failures",
            Self::Error => "errors",
            Self::Warning => "warnings",
            Self::Detail => "details",
            Self::Code => "lines of code",
            Self::Printed => "printed lines",
            Self::Changed => "changed lines",
            Self::Unchanged => "unchanged lines",
            Self::Generated => "lines of generated files",
            Self::Frame => "stack frames",
            Self::Passed => "passed tests",
            Self::Step => "steps",
            Self::Repeated => "repeated lines",
            Self::Other => "other lines",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Mark {
    pub(super) weight: u8,
    pub(super) kind: Kind,
}

/// Up to this size an output stays as it is: a mark and a handle would cost as much as they save.
const SMALL: usize = 2_000;
/// Something is taken out only when it saves at least one byte in so many.
const LEAST_SHARE: usize = 10;
/// The part of the room for lines that say little.
const LIGHT_SHARE: usize = 4;
const LONGEST_LINE: usize = 500;
/// The first lines say what ran, and the last ones how it went.
const FIRST: usize = 2;
const LAST: usize = 3;

#[derive(Debug)]
pub(super) struct Sheet<'a> {
    pub(super) lines: &'a Lines<'a>,
    marks: Vec<Mark>,
}

impl<'a> Sheet<'a> {
    pub(super) fn new(lines: &'a Lines<'a>) -> Self {
        let plain = Mark {
            weight: weight::PLAIN,
            kind: Kind::Other,
        };
        Self {
            lines,
            marks: vec![plain; lines.len()],
        }
    }

    pub(super) fn len(&self) -> usize {
        self.marks.len()
    }

    pub(super) fn mark(&self, at: usize) -> Mark {
        self.marks.get(at).copied().unwrap_or(Mark {
            weight: weight::NOISE,
            kind: Kind::Other,
        })
    }

    pub(super) fn set(&mut self, at: usize, weight: u8, kind: Kind) {
        if let Some(mark) = self.marks.get_mut(at) {
            *mark = Mark { weight, kind };
        }
    }

    pub(super) fn keep_edges(&mut self) {
        let len = self.len();
        let last = len.saturating_sub(LAST)..len;
        for at in (0..FIRST.min(len)).chain(last) {
            if let Some(mark) = self.marks.get_mut(at)
                && !matches!(mark.kind, Kind::Passed | Kind::Step)
            {
                mark.weight = mark.weight.max(weight::EDGE);
            }
        }
    }

    /// The lines that fit, in their order. When everything fits, only lines that say nothing are taken out: the output could be
    /// a file that somebody looks at, and then every other line counts.
    pub(super) fn packed(&self, format: Format, room: usize) -> Filtered {
        let whole = self.lines.text;
        let fits = whole.len() <= room;
        // A diff is the work itself, and in a log the numbers can be what somebody looks for.
        let is_work = matches!(format, Format::Diff | Format::Log);
        if fits && (is_work || whole.len() <= SMALL) {
            return self.as_whole(format);
        }
        let shown = if fits {
            let mut shown: Vec<bool> = self
                .marks
                .iter()
                .map(|mark| mark.weight > weight::FAINT)
                .collect();
            self.fill_small_gaps(format, &mut shown);
            shown
        } else {
            self.chosen(format, room)
        };
        let text = self.written(format, &shown);
        let is_all = shown.iter().all(|shown| *shown);
        let is_worth_it = !is_all && text.len() + whole.len() / LEAST_SHARE <= whole.len();
        if fits && !is_worth_it {
            return self.as_whole(format);
        }
        let mut out = [0_u64; Kind::ALL.len()];
        for (mark, _) in self.marks.iter().zip(&shown).filter(|(_, shown)| !**shown) {
            out[mark.kind as usize] += 1;
        }
        Filtered {
            format,
            is_whole: is_all && (0..self.len()).all(|at| self.lines.get(at).len() <= LONGEST_LINE),
            text,
            lines: self.len() as u64,
            shown: self.len() as u64 - out.iter().sum::<u64>(),
            left_out: Kind::ALL
                .into_iter()
                .zip(out)
                .filter(|(_, count)| *count > 0)
                .map(|(kind, count)| LeftOut {
                    what: kind.name().to_owned(),
                    count,
                })
                .collect(),
        }
    }

    fn as_whole(&self, format: Format) -> Filtered {
        let lines = self.len() as u64;
        Filtered {
            format,
            text: self.lines.text.to_owned(),
            is_whole: true,
            lines,
            shown: lines,
            left_out: Vec::new(),
        }
    }

    /// The room is given away weight after weight. One walk for each weight that occurs, so the time is in line with the size.
    fn chosen(&self, format: Format, room: usize) -> Vec<bool> {
        let len = self.len();
        let gap = self.longest_gap();
        let mut shown = vec![false; len];
        // Before the first line is chosen, everything is one gap.
        let mut used = gap;
        let mut occurs = [false; 256];
        for mark in &self.marks {
            occurs[usize::from(mark.weight)] = true;
        }
        for weight in (1..=u8::MAX)
            .rev()
            .filter(|weight| occurs[usize::from(*weight)])
        {
            let most = if weight <= weight::LIGHT {
                room / LIGHT_SHARE
            } else {
                room
            };
            for at in 0..len {
                if self.marks[at].weight != weight || used >= most {
                    continue;
                }
                let before = at == 0 || shown[at - 1];
                let after = at + 1 == len || shown[at + 1];
                let line = looks(self.lines.get(at), format).len() + 1;
                // A line in the middle of a gap makes two gaps of it, and the last line of a gap ends it.
                let (cost, saved) = match (before, after) {
                    (false, false) => (line + gap, 0),
                    (true, true) => (line, gap),
                    _ => (line, 0),
                };
                if used + cost <= most.max(saved) {
                    used = (used + cost).saturating_sub(saved);
                    shown[at] = true;
                }
            }
        }
        self.fill_small_gaps(format, &mut shown);
        shown
    }

    /// A gap whose mark is as long as its lines is no gap.
    fn fill_small_gaps(&self, format: Format, shown: &mut [bool]) {
        let mut at = 0;
        while at < shown.len() {
            if shown[at] {
                at += 1;
                continue;
            }
            let end = (at..shown.len())
                .find(|next| shown[*next])
                .unwrap_or(shown.len());
            let most = self.gap(at, end).len();
            let mut size = 0;
            for line in at..end {
                size += looks(self.lines.get(line), format).len() + 1;
                if size > most {
                    break;
                }
            }
            if size <= most {
                shown[at..end].fill(true);
            }
            at = end;
        }
    }

    fn written(&self, format: Format, shown: &[bool]) -> String {
        let mut parts: Vec<Cow<'_, str>> = Vec::new();
        let mut at = 0;
        while at < shown.len() {
            if shown[at] {
                parts.push(looks(self.lines.get(at), format));
                at += 1;
                continue;
            }
            let end = (at..shown.len())
                .find(|next| shown[*next])
                .unwrap_or(shown.len());
            parts.push(Cow::Owned(self.gap(at, end)));
            at = end;
        }
        parts.join("\n")
    }

    fn gap(&self, from: usize, to: usize) -> String {
        let (first, last) = (self.lines.number(from), self.lines.number(to - 1));
        if first == last {
            format!("[line {first} left out]")
        } else {
            format!("[lines {first}-{last} left out]")
        }
    }

    fn longest_gap(&self) -> usize {
        let last = self.lines.number(self.len().saturating_sub(1));
        "[lines - left out]\n".len() + 2 * digits(last as usize)
    }
}

/// A line as it is shown: a very long one without its middle, and a heading without most of its frame.
fn looks(line: &str, format: Format) -> Cow<'_, str> {
    let line = match format {
        Format::Diff | Format::Log => Cow::Borrowed(line),
        _ => without_frame(line.trim_end()),
    };
    match shortened(&line, LONGEST_LINE) {
        Some(short) => Cow::Owned(short),
        None => line,
    }
}

const FRAME_SIGNS: [char; 6] = ['=', '_', '-', '⎯', '━', '─'];
const LONGEST_FRAME: usize = 4;

/// `======== FAILURES ========` says no more than `==== FAILURES ====`.
fn without_frame(line: &str) -> Cow<'_, str> {
    let Some(sign) = line
        .chars()
        .next_back()
        .filter(|sign| FRAME_SIGNS.contains(sign))
    else {
        return Cow::Borrowed(line);
    };
    let most = LONGEST_FRAME * sign.len_utf8();
    let head = line.trim_start_matches(sign);
    let body = head.trim_end_matches(sign);
    let (before, after) = (line.len() - head.len(), head.len() - body.len());
    if before.max(after) <= most {
        return Cow::Borrowed(line);
    }
    let frame = |size: usize| sign.to_string().repeat(size.min(most) / sign.len_utf8());
    Cow::Owned(format!("{}{body}{}", frame(before), frame(after)))
}
