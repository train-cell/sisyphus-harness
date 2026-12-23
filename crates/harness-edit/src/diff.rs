//! What an edit changed, as a short patch for the person and the model.

use crate::change::Change;
use crate::text::Text;
use std::fmt::Write as _;

/// So many lines before and after a change are shown.
const AROUND: usize = 1;
/// A longer diff is cut, and says so.
const MOST_LINES: usize = 200;
const MOST_LETTERS: usize = 400;

fn shown(line: &[u8]) -> String {
    let text = String::from_utf8_lossy(line);
    match text.char_indices().nth(MOST_LETTERS) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.into_owned(),
    }
}

/// `changes` are in the order of the file and trimmed.
pub(crate) fn unified(text: &Text<'_>, changes: &[Change]) -> String {
    let count = text.lines.len();
    let mut rows: Vec<String> = Vec::new();
    // How much further down a line stands in the new file.
    let mut moved = 0_isize;
    let mut at = 0;
    while at < changes.len() {
        // Changes whose surroundings touch are one hunk.
        let mut last = at;
        while last + 1 < changes.len() && changes[last + 1].from <= changes[last].to + 2 * AROUND {
            last += 1;
        }
        let from = changes[at].from.saturating_sub(AROUND);
        let to = (changes[last].to + AROUND).min(count);
        let header = rows.len();
        rows.push(String::new());
        let (mut old, mut new) = (0, 0);
        let mut place = from;
        let kept = |rows: &mut Vec<String>, until: usize, place: &mut usize| {
            for line in *place..until {
                rows.push(format!(" {}", shown(text.content(line))));
            }
            let lines = until - *place;
            *place = until;
            lines
        };
        for change in &changes[at..=last] {
            let same = kept(&mut rows, change.from, &mut place);
            for line in change.from..change.to {
                rows.push(format!("-{}", shown(text.content(line))));
            }
            rows.extend(change.new.iter().map(|line| format!("+{}", shown(line))));
            old += same + change.to - change.from;
            new += same + change.new.len();
            place = change.to;
        }
        let same = kept(&mut rows, to, &mut place);
        (old, new) = (old + same, new + same);
        let first = |lines: usize, from: isize| if lines == 0 { from } else { from + 1 };
        let start = from.cast_signed();
        rows[header] = format!(
            "@@ -{},{old} +{},{new} @@",
            first(old, start),
            first(new, start + moved)
        );
        moved += new.cast_signed() - old.cast_signed();
        at = last + 1;
    }
    let more = rows.len().saturating_sub(MOST_LINES);
    let mut all = String::new();
    for row in rows.iter().take(MOST_LINES) {
        // Writing into a String cannot fail.
        let _ = writeln!(all, "{row}");
    }
    if more > 0 {
        let _ = writeln!(all, "… {more} more lines");
    }
    all
}
