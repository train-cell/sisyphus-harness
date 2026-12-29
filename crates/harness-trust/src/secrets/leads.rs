//! Whether a word of a program leads into a folder where a model can write. No sandbox is around a program that prints a key or gets one, so whoever
//! chooses what it runs has the key.
//!
//! Only the program knows what its words mean. So this looks at each piece that can be a place, and it says yes too often rather than too rarely.

use std::ffi::OsString;
use std::fs;
use std::iter::once;
use std::path::{Component, Path, PathBuf};

/// After so many links the system gives up.
const MOST_LINKS: usize = 40;
/// What stands between the places of a list.
const BETWEEN: [char; 3] = [':', ',', ';'];

/// Whether a word, or a piece of it, names a place in one of these folders or a way that goes through one. The folders are real ones, and `from` is
/// where the program starts.
pub(crate) fn leads_into(word: &str, from: &Path, folders: &[PathBuf]) -> bool {
    pieces(word).any(|piece| goes_through(&from.join(piece), folders))
}

/// `PATH` and its like have `:` between their folders and other lists `,` or `;`, an option has a value behind its `=`, and a variable such as
/// `NODE_OPTIONS` holds several words. A folder can have each of these signs in its name, so whatever begins behind one is also looked at up to the
/// end.
fn pieces(word: &str) -> impl Iterator<Item = &str> {
    let is_sign = |sign: char| BETWEEN.contains(&sign) || sign == '=' || sign.is_whitespace();
    let begins = word
        .match_indices(is_sign)
        .map(|(at, sign)| &word[at + sign.len()..]);
    once(word)
        .chain(begins)
        // `-I/a/folder`
        .flat_map(|rest| {
            let joined = rest.starts_with('-').then(|| rest.find('/')).flatten();
            [Some(rest), joined.map(|at| &rest[at..])]
        })
        .flatten()
        .flat_map(|rest| {
            let ends = BETWEEN.map(|sign| rest.split(sign).next());
            [Some(rest), rest.split(char::is_whitespace).next()]
                .into_iter()
                .chain(ends)
        })
        .flatten()
}

/// Goes the way as the system does, step by step. A link counts where it stands, because whoever can write there can turn it. A step that is not there
/// yet can be made later, so the way goes on behind it.
fn goes_through(way: &Path, folders: &[PathBuf]) -> bool {
    let mut here = PathBuf::from("/");
    let mut left = steps(way);
    let mut links = 0;
    while let Some(step) = left.pop() {
        if step == ".." {
            here.pop();
        } else {
            let next = here.join(step);
            match fs::read_link(&next) {
                Ok(target) if links < MOST_LINKS => {
                    links += 1;
                    if target.is_absolute() {
                        here = PathBuf::from("/");
                    }
                    left.extend(steps(&target));
                }
                // A disk can take a name in more than one spelling.
                _ => here = next.canonicalize().unwrap_or(next),
            }
        }
        if folders.iter().any(|folder| here.starts_with(folder)) {
            return true;
        }
    }
    false
}

/// The steps of a way, the last one first.
fn steps(way: &Path) -> Vec<OsString> {
    way.components()
        .rev()
        .filter(|step| matches!(step, Component::Normal(_) | Component::ParentDir))
        .map(|step| step.as_os_str().to_owned())
        .collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn each_piece_of_a_word_is_looked_at_and_each_step_of_its_way() {
        let all = tempfile::tempdir().unwrap();
        let all = all.path().canonicalize().unwrap();
        // Signs that stand between the pieces of a list can be in the name of a folder too.
        for name in ["Project", "a:b", "with space", "x=y", "c,d;e"] {
            let folder = all.join(name);
            fs::create_dir_all(folder.join("bin")).unwrap();
            symlink("/usr", folder.join("out")).unwrap();
            let (into, via) = (all.join(format!("into {name}")), format!("via {name}"));
            symlink(&folder, &into).unwrap();
            symlink(folder.join("out"), all.join(&via)).unwrap();
            let start = all.join("home/not/made");
            let leads = |word: &str| leads_into(word, &start, std::slice::from_ref(&folder));
            let text = folder.to_str().unwrap();
            for word in [
                text.to_owned(),
                format!("{text}/bin"),
                format!("{text}/later/on"),
                format!("{text}/out/bin"),
                // A model could make a link of a step in it.
                format!("{text}/.."),
                into.to_str().unwrap().to_owned(),
                all.join(&via).to_str().unwrap().to_owned(),
                format!("../../../{name}/bin"),
                format!("/usr/bin:{text}/bin:/bin"),
                format!("{text}/bin:/usr/bin"),
                format!("PATH={text}/bin:/usr/bin"),
                format!("--x=/usr/lib:{text}/bin"),
                format!("--allow-read=/usr,{text}/bin"),
                format!("--x=/usr;{text}/bin"),
                format!("--quiet --require {text}/x.js --more"),
                format!("exec node {text}/x.js"),
                format!("-I{text}/lib"),
                format!("file://{text}/x.mjs"),
            ] {
                assert!(leads(&word), "{word}");
            }
            // The folder itself, with the sign of a list right behind it.
            for sign in [':', ',', ';'] {
                assert!(
                    name.contains(sign) || leads(&format!("--x={text}{sign}/usr")),
                    "{sign}"
                );
            }
            assert!(name.contains(' ') || leads(&format!("--root {text} --more")));
            for word in [
                "",
                ":",
                "-y",
                "bin",
                "/",
                "..",
                "/usr/bin:/bin",
                "https://example.com/bin",
                "@me/tool@1.0.0",
                &format!("{text}-2/bin"),
            ] {
                assert!(!leads(word), "{word}");
            }
            if folder.join("BIN").exists() {
                let other = all.join(name.to_uppercase());
                assert!(leads(other.join("bin").to_str().unwrap()), "{other:?}");
            }
        }
        // A link that leads to itself ends the look, and so does one of the system.
        symlink(all.join("round"), all.join("round")).unwrap();
        let round = all.join("round/x");
        assert!(!leads_into(
            round.to_str().unwrap(),
            Path::new("/"),
            &[all.join("Project")]
        ));
    }
}
