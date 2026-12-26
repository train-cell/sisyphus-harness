//! Patterns of file names in the two forms that a sandbox needs: a regular expression for the macOS profile, and a check for
//! a walk through a folder.

use crate::rules::Pattern;
use crate::text::{Star, fold, glob_matches, may_fit};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

/// A larger project than this is not searched.
const MAX_ENTRIES: usize = 500_000;

/// How a pattern is meant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Reach {
    /// For a refusal: any case, accents in both forms, and everything below a folder that fits.
    Wide,
    /// The same for the folder alone, and not for what is below it.
    Folder,
    /// For an exception: exactly these files, in small and capital letters as written.
    Narrow,
}

/// What a Mac disk takes for two or three plain letters, in small ones. All characters have been tried: besides these there are only two that
/// it takes for one letter.
const JOINED: [(&str, char); 9] = [
    ("ss", 'ß'),
    ("ss", 'ẞ'),
    ("ff", 'ﬀ'),
    ("fi", 'ﬁ'),
    ("fl", 'ﬂ'),
    ("ffi", 'ﬃ'),
    ("ffl", 'ﬄ'),
    ("st", 'ﬅ'),
    ("st", 'ﬆ'),
];

fn escaped(text: &str) -> String {
    let mut out = String::new();
    for character in text.chars() {
        if character.is_ascii()
            && !character.is_ascii_alphanumeric()
            && !matches!(character, '/' | '_' | ' ')
        {
            // A set of one character means itself, and needs no backslash in the profile. `^` alone cannot stand there.
            if character == '^' {
                out.push_str("\\^");
            } else {
                out.push_str(&format!("[{character}]"));
            }
        } else {
            out.push(character);
        }
    }
    out
}

/// One character in every spelling that a disk may keep.
fn spellings(character: char) -> String {
    let text = character.to_string();
    let mut forms: BTreeSet<String> = BTreeSet::new();
    let mut cased = vec![
        text.clone(),
        text.to_uppercase(),
        text.to_lowercase(),
        text.to_uppercase().to_lowercase(),
    ];
    if cased.iter().any(|form| form == "σ" || form == "ς") {
        cased.extend(["σ".to_owned(), "ς".to_owned()]);
    }
    for form in cased {
        forms.insert(form.nfc().collect());
        forms.insert(form.nfd().collect());
    }
    // The long s and the sign of Kelvin.
    match character {
        's' | 'S' => forms.insert("ſ".to_owned()),
        'k' | 'K' => forms.insert("\u{212a}".to_owned()),
        _ => false,
    };
    if forms.len() == 1 {
        return escaped(&text);
    }
    let forms: Vec<String> = forms.iter().map(|form| escaped(form)).collect();
    format!("({})", forms.join("|"))
}

/// The characters that a disk takes for the first two or three of these letters, and how many letters each of them is.
fn joined(text: &[char]) -> impl Iterator<Item = (usize, char)> + '_ {
    let begins = move |letters: &str| {
        let mut both = letters.chars().zip(text);
        text.len() >= letters.len() && both.all(|(one, other)| one == other.to_ascii_lowercase())
    };
    let fitting = JOINED.iter().filter(move |(letters, _)| begins(letters));
    fitting.map(|(letters, one)| (letters.len(), *one))
}

/// Some letters in every way to write them.
fn ways_to_write(text: &[char]) -> Vec<String> {
    let [first, rest @ ..] = text else {
        return vec![String::new()];
    };
    let starts = joined(text).map(|(len, one)| (one.to_string(), &text[len..]));
    std::iter::once((spellings(*first), rest))
        .chain(starts)
        .flat_map(|(start, rest)| {
            let rest = ways_to_write(rest).into_iter();
            rest.map(move |rest| format!("{start}{rest}"))
        })
        .collect()
}

/// A plain piece of a pattern in every spelling that a disk takes for it.
fn plain(text: &[char]) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < text.len() {
        // Letters that can be joined in more than one way stay together: `ffi`.
        let (mut look, mut end) = (at, at + 1);
        while look < end {
            end = joined(&text[look..]).fold(end, |end, (len, _)| end.max(look + len));
            look += 1;
        }
        out.push_str(&match end - at {
            1 => spellings(text[at]),
            // There are too many ways to write so many of them, and no file that anybody misses has such a name.
            7.. => "[^/]+".to_owned(),
            _ => format!("({})", ways_to_write(&text[at..end]).join("|")),
        });
        at = end;
    }
    out
}

/// The pattern as a regular expression for real paths below `root`. The answer is nothing for an exception that cannot be
/// written exactly, so then there is no exception.
pub(super) fn regex(root: &Path, pattern: &str, star: Star, reach: Reach) -> Option<String> {
    let mut out = format!("^{}/", escaped(root.to_str()?));
    let apart = |one: char| match JOINED.iter().find(|(_, joined)| *joined == one) {
        Some((letters, _)) if reach != Reach::Narrow => letters.chars().collect(),
        _ => vec![one],
    };
    let composed: Vec<char> = pattern.nfc().flat_map(apart).collect();
    let mut at = 0;
    while at < composed.len() {
        let character = composed[at];
        at += 1;
        match character {
            '*' => {
                let double = composed.get(at) == Some(&'*');
                if double {
                    at += 1;
                }
                if double && composed.get(at) == Some(&'/') {
                    at += 1;
                    out.push_str("(.*/)?");
                } else if double || star == Star::Everything {
                    out.push_str(".*");
                } else {
                    out.push_str("[^/]*");
                }
            }
            // One character can have up to four bytes.
            '?' if reach != Reach::Narrow => out.push_str("[^/][^/]?[^/]?[^/]?"),
            '[' if reach != Reach::Narrow => {
                while at < composed.len() && composed[at] != ']' {
                    at += 1;
                }
                at += 1;
                out.push_str("[^/][^/]?[^/]?[^/]?");
            }
            '?' | '[' => return None,
            _ if reach != Reach::Narrow => {
                let len = composed[at..]
                    .iter()
                    .take_while(|one| !"*?[".contains(**one));
                let end = at + len.count();
                out.push_str(&plain(&composed[at - 1..end]));
                at = end;
            }
            one => out.push_str(&escaped(&one.to_string())),
        }
    }
    out.push_str(if reach == Reach::Wide { "(/.*)?$" } else { "$" });
    Some(out)
}

/// The folders that a pattern names on its way: for `**/.ssh/**` it is `**/.ssh`. To move one of them would give its files
/// other paths, so they stay where they are.
pub(super) fn folders_of(pattern: &str) -> Vec<String> {
    let parts: Vec<&str> = pattern.split('/').collect();
    (1..parts.len())
        .map(|end| &parts[..end])
        .filter(|parts| parts.last().is_some_and(|last| !last.contains("**")))
        .map(|parts| parts.join("/"))
        .collect()
}

/// A pattern that fits the folder too when everything in it is meant: whoever makes `.husky` anew makes what is in it.
pub(super) fn with_folder((pattern, unless): &Pattern) -> Pattern {
    let whole = pattern
        .strip_suffix("/**")
        .filter(|whole| !whole.is_empty() && !whole.ends_with("**"))
        .unwrap_or(pattern);
    (whole.to_owned(), unless.clone())
}

/// The folders on the way to a pattern, by a name without `*`. A link or a moved folder with such a name brings everything that it holds.
pub(super) fn ways(patterns: &[Pattern]) -> Vec<Pattern> {
    let folders = |(pattern, unless): &Pattern| {
        let folders = folders_of(pattern).into_iter();
        let unless = unless.clone();
        folders.map(move |folder| (folder, unless.clone()))
    };
    let is_plain = |(folder, _): &Pattern| {
        let last = folder.rsplit('/').next().unwrap_or_default();
        !last.contains(['*', '?', '['])
    };
    let mut found: Vec<Pattern> = patterns.iter().flat_map(folders).filter(is_plain).collect();
    found.sort();
    found.dedup();
    found
}

/// Patterns in the spelling in which names are compared. A project can have a hundred thousand files, so this is made once for all of them.
pub(super) struct Folded(Vec<Pattern>);

impl Folded {
    pub(super) fn of<'a>(patterns: impl IntoIterator<Item = &'a Pattern>) -> Self {
        let composed = |exception: &String| exception.nfc().collect();
        let all = patterns
            .into_iter()
            .map(|(pattern, unless)| (fold(pattern), unless.iter().map(composed).collect()));
        Self(all.collect())
    }

    /// True when a path of a project is one of these files.
    pub(super) fn fits(&self, relative: &str) -> bool {
        let folded = fold(relative);
        let is_open = |unless: &[String]| {
            let composed: String = relative.nfc().collect();
            let fits = |exception: &String| glob_matches(exception, &composed, Star::OneName);
            unless.iter().any(fits)
        };
        self.0.iter().any(|(pattern, unless)| {
            may_fit(pattern, &folded)
                && glob_matches(pattern, &folded, Star::OneName)
                && !is_open(unless)
        })
    }
}

/// The files and folders below `root` that fit, found by walking through it. Links are not followed. The answer is nothing
/// when the folder is too large or cannot be read, because then a file could be missed.
pub(crate) fn closed_in(root: &Path, patterns: &[Pattern]) -> Option<Vec<PathBuf>> {
    let patterns = Folded::of(patterns);
    let mut found = Vec::new();
    let mut waiting = vec![root.to_path_buf()];
    let mut seen = 0;
    while let Some(folder) = waiting.pop() {
        for entry in std::fs::read_dir(&folder).ok()? {
            let entry = entry.ok()?;
            seen += 1;
            if seen > MAX_ENTRIES {
                return None;
            }
            let path = entry.path();
            let relative = path.strip_prefix(root).ok()?.to_str()?;
            if patterns.fits(relative) {
                found.push(path);
            } else if entry.file_type().ok()?.is_dir() {
                waiting.push(path);
            }
        }
    }
    found.sort();
    Some(found)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use proptest::prelude::*;
    use regex::bytes::RegexBuilder;

    fn fits(expression: &str, path: &str) -> bool {
        RegexBuilder::new(expression)
            .unicode(false)
            .build()
            .unwrap()
            .is_match(path.as_bytes())
    }

    fn name() -> impl Strategy<Value = String> {
        let pieces = vec![
            "a",
            "B",
            ".env",
            ".ENV",
            "κ",
            "Σ",
            "ς",
            "ά",
            "α\u{301}",
            "Ά",
            "x.pem",
            " ",
            "(",
            "+",
            "ß",
            "ẞ",
            "s",
            "S",
            "ſ",
            "t",
            "f",
            "FI",
            "k",
            "\u{212a}",
            "ﬀ",
            "ﬁ",
            "ﬃ",
            "ﬆ",
            "^",
            "$",
            "]",
            "|",
        ];
        prop::collection::vec(prop::sample::select(pieces), 1..4).prop_map(|parts| parts.concat())
    }

    #[test]
    fn a_pattern_says_the_same_in_both_forms() {
        let root = Path::new("/a.b/(x)");
        let wide = |pattern: &str| regex(root, pattern, Star::OneName, Reach::Wide).unwrap();
        assert!(
            fits(&wide("**/.env"), "/a.b/(x)/.ENV") && fits(&wide("**/.env"), "/a.b/(x)/c/.env/d")
        );
        assert!(
            !fits(&wide("**/.env"), "/a.b/(x)/xenv") && !fits(&wide("**/.env"), "/aXb/(x)/.env")
        );
        assert!(fits(&wide("κωδικός.txt"), "/a.b/(x)/ΚΩΔΙΚΟ\u{301}Σ.TXT"));
        assert_eq!(regex(root, "a?", Star::OneName, Reach::Narrow), None);
        assert_eq!(folders_of("**/.docker/config.json"), ["**/.docker"]);
        assert_eq!(folders_of("**/.ssh/**"), ["**/.ssh"]);
        assert_eq!(
            folders_of("python/tests/x/**"),
            ["python", "python/tests", "python/tests/x"]
        );
        assert_eq!(folders_of("**/.env"), Vec::<String>::new());
    }

    /// Every way to write a name that a Mac disk takes for the same one.
    fn written(name: &str) -> Vec<String> {
        let Some(first) = name.chars().next() else {
            return vec![String::new()];
        };
        let (small, large) = (first.to_string(), first.to_uppercase().to_string());
        let mut starts = vec![(small, 1), (large, 1)];
        starts.extend(
            [("s", 'ſ'), ("k", '\u{212a}')]
                .iter()
                .chain(&JOINED)
                .filter(|(letters, _)| name.starts_with(letters))
                .map(|(letters, one)| (one.to_string(), letters.len())),
        );
        let after = |(start, len): (String, usize)| {
            let rest = written(&name[len..]);
            rest.into_iter().map(move |rest| format!("{start}{rest}"))
        };
        starts.into_iter().flat_map(after).collect()
    }

    #[test]
    fn a_pattern_covers_every_way_to_write_its_letters() {
        let root = Path::new("/r");
        for name in ["conftest", "harness-k", "office", "misst", "fflsss"] {
            for pattern in [
                name.to_owned(),
                name.to_uppercase(),
                name.replace("ss", "ß"),
            ] {
                let wide = regex(root, &pattern, Star::OneName, Reach::Wide).unwrap();
                let wide = RegexBuilder::new(&wide).unicode(false).build().unwrap();
                for path in written(name) {
                    assert_eq!(fold(&path), name);
                    assert!(
                        wide.is_match(format!("/r/{path}").as_bytes()),
                        "{pattern}: {path}"
                    );
                }
                assert!(!wide.is_match(format!("/r/{}", &name[1..]).as_bytes()));
            }
        }
        // Nobody waits for all ways to write such a name.
        let long = "s".repeat(200);
        let wide = regex(root, &long, Star::OneName, Reach::Wide).unwrap();
        assert!(fits(&wide, &format!("/r/{}", "ß".repeat(100))));
    }

    /// Whoever makes `.husky` or `.github` anew brings what is in it. A name with `*` could be any folder and is no such one.
    #[test]
    fn a_pattern_names_the_folders_that_bring_its_files() {
        let pattern = |text: &str| (text.to_owned(), vec!["x/**".to_owned()]);
        for (text, whole) in [
            ("**/.husky/**", "**/.husky"),
            ("**/a.md", "**/a.md"),
            ("**", "**"),
            ("**/**", "**/**"),
            ("a/*", "a/*"),
        ] {
            assert_eq!(with_folder(&pattern(text)), pattern(whole), "{text}");
        }
        let patterns = [
            "**/.github/workflows/**",
            "**/.github/a.yml",
            "docs/*/b/c.md",
            "**/d.md",
        ]
        .map(pattern);
        let names = ["**/.github", "**/.github/workflows", "docs", "docs/*/b"];
        assert_eq!(ways(&patterns), names.map(pattern));
        let root = Path::new("/a");
        let folder = regex(root, "**/.husky", Star::OneName, Reach::Folder).unwrap();
        assert!(fits(&folder, "/a/b/.Husky") && !fits(&folder, "/a/b/.husky/c"));
    }

    proptest! {
        /// A refusal in the profile covers every path that the walk refuses, and an exception never covers more.
        #[test]
        fn the_profile_is_never_weaker_than_the_walk(
            path in prop::collection::vec(name(), 1..4),
            pattern in prop::collection::vec(prop_oneof![name(), Just("*".to_owned()), Just("**".to_owned()), Just("*.pem".to_owned())], 1..4),
        ) {
            let (path, pattern) = (path.join("/"), pattern.join("/"));
            let root = Path::new("/r");
            let full = format!("/r/{path}");
            let wide = regex(root, &pattern, Star::OneName, Reach::Wide).unwrap();
            if glob_matches(&fold(&pattern), &fold(&path), Star::OneName) {
                prop_assert!(fits(&wide, &full), "{pattern} {path} {wide}");
            }
            if let Some(narrow) = regex(root, &pattern, Star::OneName, Reach::Narrow)
                && fits(&narrow, &full)
            {
                prop_assert!(glob_matches(&fold(&pattern), &fold(&path), Star::OneName), "{pattern} {path} {narrow}");
            }
        }
    }
}
