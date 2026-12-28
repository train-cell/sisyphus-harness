//! Names as a disk compares them, and the glob patterns of rule files.

use unicode_normalization::UnicodeNormalization;

/// Characters that a Mac disk or a reader skips. `.g<U+200D>it` must not pass as another name than `.git`.
const fn is_skipped(character: char) -> bool {
    matches!(character,
        '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}' | '\u{feff}')
}

/// True for characters that no name of a file needs and that can fool a person or a terminal.
pub(crate) fn is_deceptive(character: char) -> bool {
    character.is_control() || matches!(character, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// One spelling for all names that a disk may treat as the same: composed letters, no difference of case, no
/// invisible marks. The case goes up and down again, so the final sigma and `ß` fold too.
#[must_use]
pub fn fold(name: &str) -> String {
    if name.is_ascii() {
        // The same for these, and nearly all names are such ones.
        return name.to_ascii_lowercase();
    }
    name.nfd()
        .filter(|character| !is_skipped(*character))
        // `ẞ` is no small letter and has no capital one, so it needs the first step.
        .flat_map(char::to_lowercase)
        .flat_map(char::to_uppercase)
        .flat_map(char::to_lowercase)
        .nfc()
        .collect()
}

/// The text of a program as Python reads its names: `ｅval` is `eval` there.
#[cfg(unix)]
pub(crate) fn plain(text: &str) -> String {
    text.nfkc().collect()
}

/// A pattern of file names with its exceptions.
pub type Pattern = (String, Vec<String>);

/// How far a `*` of a pattern reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Star {
    /// Over everything, as in the list of Ring 0.
    Everything,
    /// Within one name; `**` crosses folders. The form of rule files.
    OneName,
}

/// False when the text cannot fit, because a piece of plain letters of the pattern is not in it. It is much faster than the whole
/// comparison, and most names fit no pattern at all. Whatever stands after a set (`[a-z]`) is not looked at.
pub(crate) fn may_fit(pattern: &str, text: &str) -> bool {
    let plain = pattern.split('[').next().unwrap_or_default();
    let mut pieces = plain.split(['*', '?']);
    let first = pieces.next().unwrap_or_default();
    // `**/` also stands for no folder at all, and then its `/` is not there.
    text.starts_with(first)
        && pieces.all(|piece| text.contains(piece.strip_prefix('/').unwrap_or(piece)))
}

/// True when the whole text fits the pattern (`*`, `?`, `[a-z]`, `[!a]`).
#[must_use]
pub fn glob_matches(pattern: &str, text: &str, star: Star) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    // `reached[i]` says that the pattern so far fits the first `i` characters. It grows only with the product
    // of both lengths, so no pattern can make it slow.
    let mut reached = vec![false; text.len() + 1];
    reached[0] = true;
    let mut at = 0;
    while at < pattern.len() {
        let mut next = vec![false; text.len() + 1];
        match pattern[at] {
            '*' => {
                let double = pattern.get(at + 1) == Some(&'*');
                let crosses = double || star == Star::Everything;
                let mut open = false;
                for index in 0..=text.len() {
                    open = reached[index]
                        || (open && index > 0 && (crosses || text[index - 1] != '/'));
                    next[index] = open;
                }
                // `**/` also stands for no folder at all.
                if double && star == Star::OneName && pattern.get(at + 2) == Some(&'/') {
                    let mut after = vec![false; text.len() + 1];
                    for index in 0..=text.len() {
                        after[index] = reached[index]
                            || (index > 0 && next[index - 1] && text[index - 1] == '/');
                    }
                    next = after;
                    at += 1;
                }
                at += if double { 2 } else { 1 };
            }
            '[' => {
                let (class, end) = read_class(&pattern, at);
                step(&reached, &mut next, &text, star, |character| {
                    class.fits(character)
                });
                at = end;
            }
            '?' => {
                step(&reached, &mut next, &text, star, |_| true);
                at += 1;
            }
            literal => {
                for index in 1..=text.len() {
                    next[index] = reached[index - 1] && text[index - 1] == literal;
                }
                at += 1;
            }
        }
        reached = next;
    }
    reached[text.len()]
}

fn step(
    reached: &[bool],
    next: &mut [bool],
    text: &[char],
    star: Star,
    fits: impl Fn(char) -> bool,
) {
    for index in 1..=text.len() {
        let character = text[index - 1];
        let crosses = star == Star::Everything || character != '/';
        next[index] = reached[index - 1] && crosses && fits(character);
    }
}

#[derive(Debug)]
pub(crate) struct Class {
    negated: bool,
    /// It is negated with `^` and not with `!`.
    has_caret: bool,
    ranges: Vec<(char, char)>,
}

impl Class {
    pub(crate) fn fits(&self, character: char) -> bool {
        let inside = self
            .ranges
            .iter()
            .any(|(low, high)| (*low..=*high).contains(&character));
        inside != self.negated
    }

    /// Whether every shell means the same letters by it. Some sort them like a dictionary, so `[a-Z]` is any letter for them, and for some a `^`
    /// at the beginning is a letter like others.
    pub(crate) fn is_clear(&self) -> bool {
        let is_row = |low: &char, high: &char| {
            let kinds: [fn(&char) -> bool; 3] = [
                char::is_ascii_digit,
                char::is_ascii_lowercase,
                char::is_ascii_uppercase,
            ];
            low <= high && kinds.iter().any(|is_one| is_one(low) && is_one(high))
        };
        let mut ranges = self.ranges.iter();
        !self.has_caret && ranges.all(|(low, high)| low == high || is_row(low, high))
    }
}

/// The class that begins at `start`, and the place after it. A `[` without its end stands for itself.
pub(crate) fn read_class(pattern: &[char], start: usize) -> (Class, usize) {
    let mut at = start + 1;
    let negated = matches!(pattern.get(at), Some('!' | '^'));
    let has_caret = pattern.get(at) == Some(&'^');
    if negated {
        at += 1;
    }
    let first = at;
    let mut ranges = Vec::new();
    while let Some(&character) = pattern.get(at) {
        if character == ']' && at > first {
            let class = Class {
                negated,
                has_caret,
                ranges,
            };
            return (class, at + 1);
        }
        match (pattern.get(at + 1), pattern.get(at + 2)) {
            (Some('-'), Some(&high)) if high != ']' => {
                ranges.push((character, high));
                at += 3;
            }
            _ => {
                ranges.push((character, character));
                at += 1;
            }
        }
    }
    let itself = Class {
        negated: false,
        has_caret: false,
        ranges: vec![('[', '[')],
    };
    (itself, start + 1)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn names_that_a_disk_treats_as_one_fold_to_one_text() {
        assert_eq!(fold(".GIT"), ".git");
        assert_eq!(fold(".g\u{200d}it"), ".git");
        // Greek: capitals, final sigma, and letters with a separate accent.
        assert_eq!(fold("ΦΆΚΕΛΟΣ"), fold("φάκελος"));
        assert_eq!(fold("φα\u{301}κελος"), fold("φάκελος"));
        assert_eq!(fold("STRASSE"), fold("straße"));
        // A Mac disk takes each of these for plain letters.
        for (one, plain) in [
            ("ß", "ss"),
            ("ẞ", "ss"),
            ("ſ", "s"),
            ("\u{212a}", "k"),
            ("ﬀ", "ff"),
            ("ﬁ", "fi"),
            ("ﬂ", "fl"),
            ("ﬃ", "ffi"),
            ("ﬄ", "ffl"),
            ("ﬅ", "st"),
            ("ﬆ", "st"),
        ] {
            assert_eq!(fold(one), plain, "{one}");
        }
        assert_ne!(fold("φακελος"), fold("φάκελος"));
        assert_ne!(fold("git"), fold(".git"));
    }

    /// Asks the disk itself, with a real file for each letter that has another spelling. What it takes for one name has to fold to one text.
    #[cfg(target_os = "macos")]
    #[test]
    fn whatever_this_disk_takes_for_one_name_folds_to_one_text() {
        use std::os::unix::fs::MetadataExt;
        let folder = tempfile::tempdir().unwrap();
        let number = |name: &str| {
            let meta = std::fs::symlink_metadata(folder.path().join(name));
            meta.ok().map(|meta| meta.ino())
        };
        let (mut wrong, mut same) = (Vec::new(), 0);
        // Behind the last one there is no letter with two spellings.
        for letter in ('\u{80}'..='\u{2fa1f}').map(String::from) {
            let capital = letter.to_uppercase();
            let small = letter.to_lowercase();
            let mut others = vec![capital.to_lowercase(), small.to_uppercase(), fold(&letter)];
            others.extend([
                letter.nfd().collect(),
                letter.nfkc().collect(),
                letter.nfkd().collect(),
            ]);
            others.extend([capital, small]);
            others.extend(others.clone().iter().map(|other| fold(other)));
            others.sort();
            others.dedup();
            others.retain(|other| *other != letter && !other.contains('/'));
            if others.is_empty() {
                continue;
            }
            let name = format!("α{letter}b");
            // This disk refuses a number that is no letter yet.
            if std::fs::write(folder.path().join(&name), "").is_err() {
                continue;
            }
            for other in others {
                let other = format!("α{other}b");
                if number(&other) != number(&name) {
                    continue;
                }
                same += 1;
                if fold(&other) != fold(&name) {
                    wrong.push(format!(
                        "{} {}",
                        name.escape_unicode(),
                        other.escape_unicode()
                    ));
                }
            }
            std::fs::remove_file(folder.path().join(&name)).unwrap();
        }
        assert!(same > 10_000, "the disk took only {same} for the same");
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn plain_letters_fold_the_short_way_to_the_same_text() {
        for letter in (0..=127_u8).map(char::from) {
            let name = format!("a{letter}B");
            let long: String = format!("{name}ά")
                .nfd()
                .filter(|character| !is_skipped(*character))
                .flat_map(char::to_uppercase)
                .flat_map(char::to_lowercase)
                .nfc()
                .collect();
            assert_eq!(format!("{}ά", fold(&name)), long, "{name:?}");
        }
    }

    /// A few of these pieces in a row. Single letters by chance would hardly ever fit.
    fn made_of(pieces: &'static [&'static str]) -> impl Strategy<Value = String> {
        prop::collection::vec(prop::sample::select(pieces), 0..6).prop_map(|all| all.concat())
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(4_000))]
        #[test]
        fn nothing_that_fits_is_left_out_by_the_quick_look(
            pattern in made_of(&["**/", "**", "*", "?", "/**", "a", "b.a", "/", "[ab]", "[!a]", "["]),
            text in made_of(&["a", "b.a", "/", "b", "[", "a/"]),
        ) {
            for star in [Star::Everything, Star::OneName] {
                prop_assert!(!glob_matches(&pattern, &text, star) || may_fit(&pattern, &text));
            }
        }
    }

    #[test]
    fn a_star_stays_in_one_name_and_two_stars_cross_folders() {
        let fits = |pattern: &str, text: &str| glob_matches(pattern, text, Star::OneName);
        assert!(fits("src/*.rs", "src/lib.rs"));
        assert!(!fits("src/*.rs", "src/a/lib.rs"));
        assert!(fits("src/**", "src/a/lib.rs"));
        assert!(!fits("src/**", "src2/a"));
        assert!(fits("**/.env", ".env"));
        assert!(fits("**/.env", "a/b/.env"));
        assert!(!fits("**/.env", "a/b.env"));
        assert!(fits("έγγραφα/*.md", "έγγραφα/σημείωση.md"));
        assert!(!fits("a?c", "a/c"));
        assert!(fits("[a-c]x", "bx") && !fits("[!a-c]x", "bx"));
        assert!(fits("[x", "[x"));
        assert!(!fits("", "a") && fits("", ""));
    }

    #[test]
    fn a_star_of_ring0_crosses_folders_like_the_python_check() {
        let fits = |pattern: &str, text: &str| glob_matches(pattern, text, Star::Everything);
        assert!(fits("crates/*/x", "crates/a/b/x"));
        assert!(fits("*/.cargo/*", "a/b/.cargo/config.toml"));
        assert!(!fits("crates/*", "crate/a"));
    }

    #[test]
    fn a_pattern_of_many_stars_stays_fast() {
        let pattern = "*a".repeat(200);
        let text = "a".repeat(4000);
        let start = std::time::Instant::now();
        assert!(glob_matches(&pattern, &text, Star::OneName));
        assert!(!glob_matches(&pattern, &"b".repeat(4000), Star::OneName));
        assert!(start.elapsed().as_secs() < 5);
    }
}
