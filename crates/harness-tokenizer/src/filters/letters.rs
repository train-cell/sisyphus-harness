//! Where a text may be cut. An accent, an emoji of several signs and a flag are one letter for a reader: a cut inside of them
//! would show another letter than the one that was there (`ά` in two signs would become `α`).

use unicode_normalization::char::is_combining_mark;

/// Longer chains are no letters, and a text of nothing but accents must not be searched to its beginning.
const LONGEST_LETTER: usize = 32;
const JOINER: char = '\u{200d}';

fn is_flag_half(sign: char) -> bool {
    ('\u{1f1e6}'..='\u{1f1ff}').contains(&sign)
}

/// Whether `sign` belongs to the sign before it.
fn joins(before: char, sign: char) -> bool {
    sign == JOINER
        || before == JOINER
        || is_combining_mark(sign)
        || matches!(sign, '\u{fe00}'..='\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}' | '\u{e0020}'..='\u{e007f}')
}

/// The last place at or before `at` where no letter is cut.
pub(super) fn place_before(text: &str, at: usize) -> usize {
    if at >= text.len() {
        return text.len();
    }
    let mut place = text.floor_char_boundary(at);
    for _ in 0..LONGEST_LETTER {
        let Some(before) = text[..place].chars().next_back() else {
            return 0;
        };
        let Some(sign) = text[place..].chars().next() else {
            return place;
        };
        let halves = || {
            let flags = text[..place].chars().rev().take(LONGEST_LETTER);
            flags.take_while(|half| is_flag_half(*half)).count()
        };
        if !joins(before, sign) && !(is_flag_half(sign) && halves() % 2 == 1) {
            return place;
        }
        place -= before.len_utf8();
    }
    text.floor_char_boundary(at)
}

/// Beginning and end of a text within `most` bytes, with the number of letters between them. The end is a third, because the code
/// of an error often stands there.
pub(super) fn shortened(text: &str, most: usize) -> Option<String> {
    if text.len() <= most {
        return None;
    }
    // The mark with the largest number that can stand in it.
    let mark = " [ more letters] ".len() + digits(text.len());
    let room = most.saturating_sub(mark);
    let head = place_before(text, room - room / 3);
    let tail = after(text, text.len() - room / 3);
    let left = text[head..tail].chars().count();
    Some(format!(
        "{} [{left} more letters] {}",
        &text[..head],
        &text[tail..]
    ))
}

/// The first place at or after `at` where no letter is cut.
fn after(text: &str, at: usize) -> usize {
    let mut place = text.ceil_char_boundary(at);
    for _ in 0..LONGEST_LETTER {
        if place >= text.len() || place_before(text, place) == place {
            return place;
        }
        place = text.ceil_char_boundary(place + 1);
    }
    place
}

pub(super) fn digits(number: usize) -> usize {
    number.checked_ilog10().map_or(1, |tens| tens as usize + 1)
}
