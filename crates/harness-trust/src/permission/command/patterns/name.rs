//! One name of a path as a pattern, and what it can stand for.

use crate::text::{Class, fold, read_class};
use unicode_normalization::UnicodeNormalization;

pub(super) const SIGNS: [char; 6] = ['*', '?', '[', '{', '(', '\\'];
/// What can stand before a group.
const GROUPS: [char; 5] = ['@', '!', '+', '?', '*'];
/// So many names can stand in the braces of one word. More is for a person.
const MOST_OPENED: usize = 256;

/// The names that the braces and the groups of a word stand for, or nothing when they are too many. A name with a group stays beside those that
/// the group spells, because `+(a|b)` is `aba` too.
pub(super) fn spelled(text: &str) -> Option<Vec<String>> {
    let mut done = Vec::new();
    let mut waiting: Vec<(String, bool)> =
        opened(text)?.into_iter().map(|one| (one, true)).collect();
    while let Some((text, is_first)) = waiting.pop() {
        // The first group with no other one in it.
        let end = text.find(')');
        let group = end.and_then(|end| Some((text[..end].rfind('(')?, end)));
        if let Some((start, end)) = group {
            let (before, inside, after) = (&text[..start], &text[start + 1..end], &text[end + 1..]);
            let sign = before.chars().last().filter(|sign| GROUPS.contains(sign));
            let before = sign.map_or(before, |_| &before[..start - 1]);
            // `!(a)` is everything but this, and `?(a)` and `*(a)` can be nothing at all.
            let inside = if sign == Some('!') { "*" } else { inside };
            let none = matches!(sign, Some('?' | '*')).then_some("");
            let names = inside.split('|').chain(none);
            waiting.extend(names.map(|one| (format!("{before}{one}{after}"), false)));
        }
        if is_first || group.is_none() {
            done.push(text);
        }
        if waiting.len() + done.len() > MOST_OPENED {
            return None;
        }
    }
    Some(done)
}

/// The names that the braces of a word stand for, or nothing when they are too many. `{1..3}` becomes a star.
fn opened(text: &str) -> Option<Vec<String>> {
    let mut waiting = vec![text.to_owned()];
    let mut done = Vec::new();
    while let Some(text) = waiting.pop() {
        // The first pair with no other one in it.
        let mut from = 0;
        let pair = text.match_indices('}').find_map(|(end, _)| {
            let start = text[from..end].rfind('{').map(|at| from + at);
            from = end + 1;
            start.map(|start| (start, end))
        });
        let Some((start, end)) = pair else {
            done.push(text);
            continue;
        };
        let (before, inside, after) = (&text[..start], &text[start + 1..end], &text[end + 1..]);
        let is_row = !inside.contains(',') && inside.contains("..");
        let inside = if is_row { "*" } else { inside };
        waiting.extend(inside.split(',').map(|one| format!("{before}{one}{after}")));
        if waiting.len() + done.len() > MOST_OPENED {
            return None;
        }
    }
    Some(done)
}

#[derive(Debug)]
enum Sign {
    /// Any letters, also none.
    Star,
    /// One letter that nobody knows.
    Any,
    One(char),
    Class(Class),
}

/// One name of a path, as a pattern.
#[derive(Debug)]
pub(in crate::permission::command) struct Name {
    signs: Vec<Sign>,
    /// `**`, which stands for any number of folders.
    pub(super) is_deep: bool,
    /// Which signs tell this name from others: the letters before its ending, or those of the ending when a star is before it. The dot of a hidden
    /// name counts too.
    telling: Vec<bool>,
}

impl Name {
    pub(super) fn of(text: &str) -> Self {
        let letters: Vec<char> = text.nfc().collect();
        let mut signs = Vec::new();
        let mut at = 0;
        while at < letters.len() {
            let next = letters.get(at + 1);
            match letters[at] {
                // `@(a|b)`, `!(a)`, `(a|b)`: a tool can read any of them.
                '(' => at = behind_group(&letters, at, &mut signs),
                sign if GROUPS.contains(&sign) && next == Some(&'(') => {
                    at = behind_group(&letters, at + 1, &mut signs);
                }
                '*' => {
                    signs.push(Sign::Star);
                    at += 1;
                }
                '?' => {
                    signs.push(Sign::Any);
                    at += 1;
                }
                '[' => {
                    let (sign, end) = match behind_named_class(&letters, at) {
                        Some(end) => (Sign::Any, end),
                        None => {
                            let (class, end) = read_class(&letters, at);
                            let is_clear = class.is_clear();
                            (
                                if is_clear {
                                    Sign::Class(class)
                                } else {
                                    Sign::Any
                                },
                                end,
                            )
                        }
                    };
                    signs.push(sign);
                    at = end;
                }
                '\\' => at += 1,
                letter => {
                    signs.extend(fold(&letter.to_string()).chars().map(Sign::One));
                    at += 1;
                }
            }
        }
        without_double_stars(&mut signs);
        let is_deep = text.len() > 1 && text.chars().all(|letter| letter == '*');
        let telling = telling(&signs);
        Self {
            signs,
            is_deep,
            telling,
        }
    }

    /// The same with each accent as a letter of its own, as a disk can keep it, and any letters for each unknown one. A shell can count those
    /// letters, or the bytes. So this fits every file that is not in plain letters and that a shell can mean.
    pub(super) fn loose(&self) -> Self {
        let mut signs = Vec::new();
        for sign in &self.signs {
            match sign {
                Sign::One(letter) => signs.extend(letter.nfd().map(Sign::One)),
                _ => signs.push(Sign::Star),
            }
        }
        without_double_stars(&mut signs);
        Self {
            telling: vec![false; signs.len()],
            signs,
            is_deep: self.is_deep,
        }
    }

    /// The name of a file that is there.
    pub(super) fn plain(text: &str) -> Self {
        let signs: Vec<Sign> = fold(text).chars().map(Sign::One).collect();
        let telling = vec![false; signs.len()];
        Self {
            signs,
            is_deep: false,
            telling,
        }
    }

    /// Whether one name fits both patterns, and whether one does where a sign of this one stands for a telling letter of the other one. A star tells
    /// nothing.
    pub(super) fn fits(&self, other: &Self) -> [bool; 2] {
        let mine = &self.signs;
        // `reached[i]`: the first `i` signs of this pattern can stand for the other one so far, without and with a telling letter.
        let mut reached = vec![[false; 2]; mine.len() + 1];
        reached[0][0] = true;
        let over_stars = |reached: &mut Vec<[bool; 2]>| {
            for (at, sign) in mine.iter().enumerate() {
                if matches!(sign, Sign::Star) {
                    for told in 0..2 {
                        reached[at + 1][told] |= reached[at][told];
                    }
                }
            }
        };
        over_stars(&mut reached);
        for (sign, tells) in other.signs.iter().zip(&other.telling) {
            let mut next = vec![[false; 2]; mine.len() + 1];
            for (at, told) in (0..=mine.len()).flat_map(|at| [(at, 0), (at, 1)]) {
                if matches!(sign, Sign::Star) {
                    // It can stand for all that comes, so for each part of it.
                    next[at][told] = reached[at][told] || at > 0 && next[at - 1][told];
                    continue;
                }
                let Some(own) = mine.get(at).filter(|_| reached[at][told]) else {
                    continue;
                };
                if matches!(own, Sign::Star) {
                    next[at][told] = true;
                } else if own.can_be(sign) {
                    let is_dot = |sign: &Sign| matches!(sign, Sign::One('.'));
                    // An unknown letter at the place of the dot of a hidden name does not speak of it.
                    let is_told = *tells && (is_dot(own) || !is_dot(sign));
                    next[at + 1][usize::from(is_told || told == 1)] = true;
                }
            }
            over_stars(&mut next);
            reached = next;
        }
        let [without, with] = reached[mine.len()];
        [without || with, with]
    }
}

impl Sign {
    fn can_be(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::One(one), Self::One(other)) => one == other,
            (Self::Class(class), Self::One(letter)) => {
                // The other one is folded: small letters, and one sigma for both.
                let mut large = letter.to_uppercase();
                class.fits(*letter)
                    || large.any(|letter| class.fits(letter))
                    || *letter == 'σ' && class.fits('ς')
            }
            _ => true,
        }
    }
}

fn without_double_stars(signs: &mut Vec<Sign>) {
    signs.dedup_by(|one, other| matches!((one, other), (Sign::Star, Sign::Star)));
}

/// The place behind a class with a name in it, like `[a[:digit:]]`, `[[.a.]]` or `[[=a=]]`. Nothing for every other class.
fn behind_named_class(letters: &[char], start: usize) -> Option<usize> {
    let mut is_named = false;
    let mut at = start + 1;
    while at < letters.len() {
        let sign = letters.get(at + 1).copied().unwrap_or_default();
        if letters[at] == '[' && [':', '.', '='].contains(&sign) {
            // The name has a letter at least, also in `[...]`, which is about the dot.
            let behind = letters.get(at + 3..)?;
            let length = behind.windows(2).position(|two| two == [sign, ']'])?;
            at += 3 + length + 2;
            is_named = true;
        } else if letters[at] == ']' && at > start + 1 {
            return is_named.then_some(at + 1);
        } else {
            at += 1;
        }
    }
    None
}

/// The place behind the group that begins here. What is in it can be anything.
fn behind_group(letters: &[char], start: usize, signs: &mut Vec<Sign>) -> usize {
    signs.push(Sign::Star);
    let mut depth = 0;
    for (at, letter) in letters.iter().enumerate().skip(start) {
        match letter {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return at + 1;
        }
    }
    letters.len()
}

fn telling(signs: &[Sign]) -> Vec<bool> {
    let is_dot = |sign: &Sign| matches!(sign, Sign::One('.'));
    let is_letter = |sign: &Sign| matches!(sign, Sign::One(letter) if letter.is_alphanumeric());
    let ending = signs.iter().rposition(is_dot).filter(|at| *at > 0);
    let ending = ending.unwrap_or(signs.len());
    let is_named = signs[..ending].iter().any(is_letter);
    let tells = |(at, sign): (usize, &Sign)| {
        (at == 0 && is_dot(sign)) || (is_letter(sign) && (at < ending) == is_named)
    };
    signs.iter().enumerate().map(tells).collect()
}

/// Whether a path fits both patterns, and the first one speaks of a name in the second one before a star stands for one: `.vscode/*` and
/// `**/tasks.json` with `.vscode/tasks.json`, but not `src/**`. What comes behind `apps/**` can be anywhere in there, so `apps` says nothing of it.
pub(super) fn can_mean(pattern: &[Name], kept: &[Name]) -> bool {
    // `reached[i]`: the first `i` names of the pattern can stand for the other one so far, before and after a name of it was told.
    let mut reached = vec![[false; 2]; pattern.len() + 1];
    reached[0][0] = true;
    let over_folders = |reached: &mut Vec<[bool; 2]>| {
        for (at, name) in pattern.iter().enumerate() {
            for told in 0..2 {
                reached[at + 1][told] |= name.is_deep && reached[at][told];
            }
        }
    };
    over_folders(&mut reached);
    for (nth, name) in kept.iter().enumerate() {
        let is_named = name.telling.contains(&true);
        let mut next = vec![[false; 2]; pattern.len() + 1];
        for (at, told) in (0..=pattern.len()).flat_map(|at| [(at, 0), (at, 1)]) {
            if name.is_deep {
                // It can stand for all that comes, so for each part of it.
                next[at][told] = reached[at][told] || at > 0 && next[at - 1][told];
                continue;
            }
            if !reached[at][told] {
                continue;
            }
            let Some(own) = pattern.get(at) else { continue };
            let is_free = told == 1 || !is_named;
            if own.is_deep {
                next[at][told] |= is_free;
            } else {
                let [fits, tells] = own.fits(name);
                next[at + 1][told] |= fits && is_free;
                next[at + 1][1] |= tells;
            }
        }
        if name.is_deep && nth + 1 < kept.len() {
            next = next.iter().map(|[no, yes]| [*no || *yes, false]).collect();
        }
        over_folders(&mut next);
        reached = next;
    }
    reached[pattern.len()].contains(&true)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    fn path(text: &str) -> Vec<Name> {
        text.split('/').map(Name::of).collect()
    }

    #[test]
    fn braces_are_opened_from_the_inside_and_not_without_an_end() {
        let all = |text: &str| {
            let mut names = opened(text).unwrap();
            names.sort();
            names.dedup();
            names
        };
        assert_eq!(all("a.{md,x}"), ["a.md", "a.x"]);
        assert_eq!(all("{a,{β,c}d}/x"), ["a/x", "cd/x", "βd/x"]);
        assert_eq!(all("a{,b}}{"), ["ab}{", "a}{"]);
        assert_eq!(all("a{b}c{1..3}"), ["abc*"]);
        assert_eq!(all("a"), ["a"]);
        assert_eq!(opened(&"{a,b}".repeat(8)).unwrap().len(), 256);
        assert_eq!(opened(&"{a,b}".repeat(9)), None);
    }

    #[test]
    fn a_pattern_means_a_name_only_when_its_own_letters_say_so() {
        for (pattern, kept) in [
            ("AGENT?.md", "**/AGENTS.md"),
            ("a/b/agent[s].md", "**/AGENTS.md"),
            ("a*", "**/AGENTS.md"),
            ("**/a*", "**/AGENTS.md"),
            ("agent[a-z].md", "**/AGENTS.md"),
            ("AGENT[A-Z].md", "**/AGENTS.md"),
            ("AGENT[[:upper:]].*", "**/AGENTS.md"),
            ("AGENTS.@(md|x)", "**/AGENTS.md"),
            ("ΟΔΗΓΌ?.md", "**/οδηγός.md"),
            ("οδηγό[ς].md", "**/οδηγός.md"),
            ("a.pe?", "**/*.pem"),
            ("*.p*", "**/*.pem"),
            ("?env", "**/.env"),
            (".*", "**/.env.*"),
            (".hus?y", "**/.husky/**"),
            (".hus?y/a/b", "**/.husky/**"),
            (".vscode/*", "**/.vscode/tasks.json"),
            (".github/**", "**/.github/workflows/**"),
            ("**/.github/*/x", "**/.github/workflows/**"),
            ("s*.json", "**/service-account*.json"),
            ("apps/a/b/Carg?.toml", "apps/**/Cargo.toml"),
            ("app?/**/Cargo.toml", "apps/**/Cargo.toml"),
            ("apps/a/tauri.*.json", "apps/**/tauri*.conf.json*"),
            ("apps/*/src/*/*/a.ts", "apps/**/src/bin/harness-kernel/**"),
        ] {
            assert!(can_mean(&path(pattern), &path(kept)), "{pattern} {kept}");
        }
        for (pattern, kept) in [
            ("*.md", "**/AGENTS.md"),
            ("*", "**/AGENTS.md"),
            ("**", "**/AGENTS.md"),
            ("c*.md", "**/AGENTS.md"),
            ("AGENTS?.md", "**/AGENTS.md"),
            ("AGENT?.md/x", "**/AGENTS.md"),
            ("AGENT[0-9].md", "**/AGENTS.md"),
            ("cart*", "**/*.pem"),
            ("cart.*", "**/*.pem"),
            ("src/**/*.ts", "**/.env.*"),
            ("src/[a-m]*.ts", "**/.env.*"),
            ("src/**/*.ts", "**/.husky/**"),
            ("**/tasks.json", "**/.vscode/tasks.json"),
            ("apps/*/actions/*.ts", "**/.github/actions/**"),
            (".github/*.yml", "**/.github/workflows/**"),
            ("apps/**/*.ts", "apps/**/src/bin/harness-kernel/**"),
            ("apps/*/a.ts", "apps/**/src/bin/harness-kernel/**"),
            ("apps/a/*.json", "apps/**/tauri*.conf.json*"),
            ("(a", "**/.env"),
            ("[[:a", "**/.env"),
        ] {
            assert!(!can_mean(&path(pattern), &path(kept)), "{pattern} {kept}");
        }
    }
}
