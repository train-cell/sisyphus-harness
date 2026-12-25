//! What a word with the signs of a pattern can mean, before an automatic review may answer for it (plan §6.2). The shell or the program behind it
//! looks for the files, so quotes around a pattern change nothing.
//!
//! The letters of the pattern are compared with the names that a rule or a ring protects: `AGENT?.md` is for a person, whether the file is there or
//! not. A star says nothing about the letters that it stands for, so where no other sign speaks of the name (`docs/*.md`) the files that are there
//! are asked about. What a program finds by itself in a folder that the word names, nobody looks at here, as with `cp -r docs out`.

use super::looks::{Answer, for_a_person};
use super::{Judge, Touch};
use crate::paths::{CheckedPath, ring0_names};
use crate::permission::Decision;
use crate::rules::command::{Part, Word};
use crate::text::{Class, fold, read_class};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

const SIGNS: [char; 6] = ['*', '?', '[', '{', '(', '\\'];
/// So many names can stand in the braces of one word, and so many files are looked at for the stars of a whole command. More is for a person.
const MOST_OPENED: usize = 256;
const MOST_LISTED: usize = 32_768;

/// The names that a rule or a ring protects, as patterns below a folder.
pub(super) type Kept = Vec<(PathBuf, Vec<Vec<Name>>)>;

impl Judge<'_> {
    /// Why a review may not answer for this word: it can mean a file whose plain name is refused or for a person.
    pub(super) fn means(&self, part: &Part, word: &Word) -> Answer {
        if !word.text.contains(SIGNS) {
            return Ok(());
        }
        let names = opened(&word.text)
            .ok_or_else(|| self.person("it has more names in braces than anybody compares"))?;
        for name in names {
            unless_for_a_person(self.named(part, &name, Touch::Changes))?;
            if !name.contains(SIGNS) {
                continue;
            }
            for place in self.places_of(part, &name)? {
                // An error too when it leads up behind a sign: no folder has this name.
                let found = self.found(&place)?;
                self.unless(
                    self.is_kept(&found.path),
                    "a pattern in it can mean a file that only a person changes, or one with keys; write the names of the files",
                )?;
                for file in self.there(&found)? {
                    // The walk has its own bound, so these do not count for the names that a command may have.
                    self.unless(
                        self.is_over(),
                        "it took too long to look at the files that it means",
                    )?;
                    let decision = self.look_at(part, &file.to_string_lossy(), Touch::Changes);
                    unless_for_a_person(decision)?;
                }
            }
        }
        Ok(())
    }

    fn is_kept(&self, path: &Path) -> bool {
        let kept = self.effects.kept.get_or_init(|| self.all_kept());
        kept.iter().any(|(top, kept)| {
            let below = path.strip_prefix(top).ok().and_then(Path::to_str);
            below.is_some_and(|below| {
                let below: Vec<Name> = below.split('/').map(Name::of).collect();
                kept.iter().any(|kept| can_mean(&below, kept))
            })
        })
    }

    fn all_kept(&self) -> Kept {
        let guard = &self.engine.guard;
        let hidden = guard.hidden_places().into_iter().filter_map(|place| {
            let below = place.strip_prefix(guard.root()).ok()?.to_str()?;
            Some(format!("{below}/**"))
        });
        let mut names: Vec<String> = hidden.chain(["**/.git/**".to_owned()]).collect();
        for set in &self.engine.rules {
            let kept = [set.unwritable(false), set.unreadable(true)].concat();
            names.extend(kept.into_iter().map(|(name, _)| name));
        }
        names.sort();
        names.dedup();
        let split = |name: &String| name.split('/').map(Name::of).collect();
        let read = |names: Vec<String>| names.iter().map(split).collect();
        let of_the_rules = (guard.root().to_path_buf(), read(names));
        let of_ring_0 = ring0_names(guard.root()).into_iter();
        std::iter::once(of_the_rules)
            .chain(of_ring_0.map(|(top, names)| (top, read(names))))
            .collect()
    }

    /// The files that are there now and that this pattern means. A star at the beginning of a name means no hidden file.
    fn there(&self, pattern: &CheckedPath) -> Result<Vec<PathBuf>, Decision> {
        let mut places = vec![self.engine.guard.root().to_path_buf()];
        let mut was_deep = false;
        for text in pattern.relative.split('/') {
            let name = Name::of(text);
            if name.is_deep {
                // A second one behind it says nothing new.
                if !was_deep {
                    self.add_all_below(&mut places)?;
                }
            } else if text.contains(SIGNS) {
                let mut next = Vec::new();
                for place in &places {
                    next.extend(self.listed(place, text.starts_with('*'), &name)?);
                }
                places = next;
            } else {
                places.iter_mut().for_each(|place| place.push(text));
            }
            was_deep = name.is_deep;
        }
        places.retain(|place| place.symlink_metadata().is_ok());
        Ok(places)
    }

    /// `**` stands for the folder itself too. A link counts as a file, so that no circle of links is walked. No tool looks for files in
    /// `node_modules`, and the plan of a review keeps it closed.
    fn add_all_below(&self, places: &mut Vec<PathBuf>) -> Answer {
        let given = places.len();
        let every = Name::of("*");
        let mut at = 0;
        while let Some(place) = places.get(at) {
            let is_folder = place.symlink_metadata().is_ok_and(|about| about.is_dir());
            if at < given || is_folder && !place.ends_with("node_modules") {
                let below = self.listed(place, true, &every)?;
                places.extend(below);
            }
            at += 1;
        }
        Ok(())
    }

    /// The files in one folder that this name means. A place that is no folder has none.
    fn listed(
        &self,
        folder: &Path,
        without_hidden: bool,
        name: &Name,
    ) -> Result<Vec<PathBuf>, Decision> {
        let count = || {
            let seen = &self.effects.listed;
            seen.set(seen.get() + 1);
            self.unless(
                seen.get() > MOST_LISTED,
                "a pattern in it means more files than anybody looks at",
            )
        };
        // To open a folder is work too, also when nothing is in it.
        count()?;
        let mut found = Vec::new();
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            count()?;
            let other = entry.file_name().to_string_lossy().into_owned();
            let is_meant = !(without_hidden && other.starts_with('.'));
            if is_meant && name.fits(&Name::plain(&other))[0] {
                found.push(entry.path());
            }
        }
        Ok(found)
    }
}

fn unless_for_a_person(decision: Option<Decision>) -> Answer {
    let decision = decision.filter(|decision| !decision.review_may_answer());
    decision.map_or(Ok(()), |decision| Err(for_a_person(decision)))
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
pub(super) struct Name {
    signs: Vec<Sign>,
    /// `**`, which stands for any number of folders.
    is_deep: bool,
    /// Which signs tell this name from others: the letters before its ending, or those of the ending when a star is before it. The dot of a hidden
    /// name counts too.
    telling: Vec<bool>,
}

impl Name {
    fn of(text: &str) -> Self {
        let letters: Vec<char> = text.nfc().collect();
        let mut signs = Vec::new();
        let mut at = 0;
        while at < letters.len() {
            let next = letters.get(at + 1);
            match letters[at] {
                // `@(a|b)`, `!(a)`, `(a|b)`: a tool can read any of them.
                '(' => at = behind_group(&letters, at, &mut signs),
                '@' | '!' | '+' | '?' | '*' if next == Some(&'(') => {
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
                            (Sign::Class(class), end)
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
        signs.dedup_by(|one, other| matches!((one, other), (Sign::Star, Sign::Star)));
        let is_deep = text.len() > 1 && text.chars().all(|letter| letter == '*');
        let telling = telling(&signs);
        Self {
            signs,
            is_deep,
            telling,
        }
    }

    /// The name of a file that is there.
    fn plain(text: &str) -> Self {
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
    fn fits(&self, other: &Self) -> [bool; 2] {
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

/// The place behind a class with a name in it, like `[a[:digit:]]`. Nothing for every other class.
fn behind_named_class(letters: &[char], start: usize) -> Option<usize> {
    let mut is_named = false;
    let mut at = start + 1;
    while at < letters.len() {
        if letters[at..].starts_with(&['[', ':']) {
            let end = letters[at..].windows(2).position(|two| two == [':', ']'])?;
            at += end + 2;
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
/// `**/tasks.json` with `.vscode/tasks.json`, but not `src/**`.
fn can_mean(pattern: &[Name], kept: &[Name]) -> bool {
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
    for name in kept {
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
            ("(a", "**/.env"),
            ("[[:a", "**/.env"),
        ] {
            assert!(!can_mean(&path(pattern), &path(kept)), "{pattern} {kept}");
        }
    }
}
