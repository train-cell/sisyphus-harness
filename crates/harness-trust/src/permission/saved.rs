//! What git has of a project, so that a command which only a review has allowed loses nothing that is nowhere else (plan §6.2).
//!
//! A list of commands never knows everything that a program does. So this does not look at the command: a file whose content git does not have
//! stays as it is, and so do the folders whose files are started later (`FROZEN`). What git has can be written: formatters and code
//! generators need it, `git diff` shows it, and git brings it back, because no command changes `.git`.
//!
//! What git leaves out (`.gitignore`) can be written by a program too, because builds and tests keep their results there. When the text of the
//! command itself names such a file to change it, a person is asked, unless it lies in a folder that a build makes again.

use super::nested::{LONGEST_WALK, MOST_ENTRIES, nested};
use super::{Decision, Engine};
use crate::paths::{Access, spelled};
use crate::rules::{Verdict, is_cache, is_frozen, is_made_again};
use crate::sandbox::{End, Outcome, SandboxSpec};
use crate::text::fold;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// More files than this make a plan slow: a thousand of them cost a third of a second at each start.
const MOST_UNSAVED: usize = 1_000;
const MOST_OUTPUT: usize = 64 << 20;
const LONGEST: Duration = Duration::from_secs(30);

/// Asks git three times, with an empty name after each answer but the last: what has changed or is new or left out, what it has, and where its
/// other checkouts are. `$1` is the top of the checkout. No setting that would let git trust a file too easily counts, whoever has made it. No
/// program of the project says what is in a file or which file has changed, and only a `.gitignore` or git's own `info/exclude` leaves a file out:
/// the attributes come from an empty tree. Git reads its own `info/attributes` all the same, so with a filter in there it gives no answer. A git
/// that does not know one of these words gives none either.
///
/// The index remembers which files were the same when somebody looked, and then a filter could answer. So git gets a copy of it that remembers
/// nothing, and reads every file.
const QUESTION: &str = r#"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1 GIT_OPTIONAL_LOCKS=0
top=$1
empty=$(/usr/bin/git hash-object -t tree /dev/null) && own=$(/usr/bin/git rev-parse --git-path info/attributes) || exit
if /usr/bin/grep -qs filter "$own"; then
  echo "a filter in .git/info/attributes can say anything" >&2
  exit 1
fi
ask() {
  /usr/bin/git --work-tree="$top" --attr-source="$empty" -c core.untrackedCache=false -c core.checkStat=default -c core.trustctime=true \
    -c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.excludesFile=/dev/null -c core.attributesFile=/dev/null "$@"
}
(
  ask ls-files -s -z --full-name > "$TMPDIR/has" && export GIT_INDEX_FILE="$TMPDIR/index" && ask update-index -z --index-info < "$TMPDIR/has" &&
    ask status --porcelain=v1 -z --untracked-files=all --ignored=matching --no-renames --ignore-submodules=all -- .
) &&
  printf '\0' && ask ls-files -v -s -z --full-name && printf '\0' && ask worktree list --porcelain -z
"#;

const HALF: &str = "git gives half an answer";
/// The mode of an entry that is another checkout.
const CHECKOUT: &str = "160000 ";

/// Takes the names of one answer from the front, with the empty one behind them.
fn answer_of<'a>(rest: &mut &'a str) -> Result<Vec<&'a str>, String> {
    let mut names = Vec::new();
    loop {
        let (name, more) = rest.split_once('\0').ok_or(HALF)?;
        *rest = more;
        if name.is_empty() {
            return Ok(names);
        }
        names.push(name);
    }
}

/// What a command touches, as far as its text says it. All of it are places as the disk has them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Touched {
    /// It changes what is there.
    pub rewrites: Vec<PathBuf>,
    /// It changes what fits a pattern in these folders.
    pub patterns: Vec<PathBuf>,
    /// It throws away what is there, because a build makes it again.
    pub clears: Vec<PathBuf>,
}

/// What git has of one project.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Saved {
    root: PathBuf,
    /// Files and folders whose content git does not have, as the disk spells them.
    unsaved: Vec<PathBuf>,
    /// Those of them that count when a command goes through a whole folder: nobody misses a `.DS_Store`, and what no command can read none can
    /// change. The plan holds these too.
    missed: Vec<PathBuf>,
    /// What git leaves out and no build makes again, and other checkouts. Whoever goes through a whole folder does not mean them, but whoever
    /// names one does.
    apart: Vec<PathBuf>,
    /// Those that it has, below the top of the checkout.
    tracked: Vec<PathBuf>,
    /// Folders with a new or changed list of what git leaves out. For all that is in them nobody knows whether a build has made it, or whether
    /// somebody has only written its name down.
    relisted: Vec<PathBuf>,
}

fn is_at_or_below(place: &str, folder: &str) -> bool {
    place
        .strip_prefix(folder)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/') || folder.is_empty())
}

fn folded(path: &Path) -> String {
    fold(&path.to_string_lossy())
}

/// Finds names of git on the disk. Git writes small and capital letters and accents as it has seen them first, and the disk can have them
/// otherwise. The plan is about the names of the disk.
#[derive(Default)]
struct Names {
    folders: HashMap<PathBuf, HashMap<String, Vec<PathBuf>>>,
    found: Vec<PathBuf>,
}

impl Names {
    /// A name that is not there has nothing to lose. A link counts itself, and not what it leads to.
    fn find(&mut self, root: &Path, place: &Path) -> Result<(), String> {
        const UNREAD: &str = "a folder cannot be read";
        let (Some(folder), Some(name)) = (place.parent(), place.file_name()) else {
            return Err("git names no file".to_owned());
        };
        if !folder.is_dir() {
            return Ok(());
        }
        let folder = spelled(folder).map_err(|_| UNREAD)?;
        if !folder.starts_with(root) {
            return Err("git speaks about another folder".to_owned());
        }
        if !self.folders.contains_key(&folder) {
            let mut names: HashMap<String, Vec<PathBuf>> = HashMap::new();
            for entry in folder.read_dir().map_err(|_| UNREAD)? {
                let path = entry.map_err(|_| UNREAD)?.path();
                let name = path.file_name().map(|name| fold(&name.to_string_lossy()));
                names
                    .entry(name.unwrap_or_default())
                    .or_default()
                    .push(path);
            }
            self.folders.insert(folder.clone(), names);
        }
        let there = self.folders.get(&folder);
        let same = there.and_then(|names| names.get(&fold(&name.to_string_lossy())));
        for path in same.into_iter().flatten() {
            let is_plain =
                |text: &str| !text.contains(|c: char| c.is_control() || c == '"' || c == '\\');
            if !path.to_str().is_some_and(is_plain) {
                return Err("a new or changed file has a name that no plan can hold".to_owned());
            }
            if cfg!(not(target_os = "macos")) && path.is_symlink() {
                return Err("a link is new or changed, and nothing holds it here".to_owned());
            }
            self.found.push(path.clone());
        }
        if self.found.len() > MOST_UNSAVED {
            return Err(format!("more than {MOST_UNSAVED} files are new or changed"));
        }
        Ok(())
    }
}

impl Saved {
    /// For a look at a command that does not start: nothing was read, so nothing is held.
    #[must_use]
    pub fn not_read() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn unsaved(&self) -> &[PathBuf] {
        &self.unsaved
    }

    /// Why a review may not answer for a command that touches these places.
    fn forbids(&self, touched: &Touched) -> Option<String> {
        let name = |path: &Path| {
            let below = path.strip_prefix(&self.root).unwrap_or(path);
            below.to_string_lossy().into_owned()
        };
        let meets = |place: &Path, mut all: std::slice::Iter<'_, PathBuf>| {
            let place = folded(place);
            let found = all.find(|one| {
                let one = folded(one);
                is_at_or_below(&one, &place) || is_at_or_below(&place, &one)
            });
            found.map(|path| name(path))
        };
        let is_in = |place: &Path| {
            let mut apart = self.apart.iter();
            let is_there = apart.any(|one| is_at_or_below(&folded(place), &folded(one)));
            is_there.then(|| name(place))
        };
        let mut rewrites = touched.rewrites.iter();
        let found = rewrites.find_map(|place| meets(place, self.missed.iter()).or(is_in(place)));
        if let Some(name) = found {
            return Some(format!(
                "it changes {name}, and git does not have what is in it now"
            ));
        }
        let mut clears = touched.clears.iter();
        if clears.any(|place| meets(place, self.relisted.iter()).is_some()) {
            let why = "a .gitignore is new or changed, so nobody knows what a build makes again";
            return Some(why.to_owned());
        }
        let mut clears = touched.clears.iter();
        let found = clears.find_map(|place| {
            meets(place, self.unsaved.iter()).or_else(|| meets(place, self.tracked.iter()))
        });
        found.map(|name| format!("it throws away {name}, and no build makes that again"))
    }

    /// What the plan of a command that touches these places holds, or why a review may not answer for it.
    fn held_for(mut self, touched: &Touched) -> Result<Self, String> {
        if let Some(why) = self.forbids(touched) {
            return Err(why);
        }
        // Nobody says which names a pattern means. So whatever git leaves out there stays as it is.
        let mut names = Names::default();
        for path in &self.apart {
            let place = folded(path);
            let mut patterns = touched.patterns.iter();
            if patterns.any(|folder| is_at_or_below(&place, &folded(folder))) {
                names.find(&self.root, path)?;
            }
        }
        // `SandboxSpec::frozen` holds these, but for the results that tools keep in them.
        let is_loose = |path: &PathBuf| {
            let below = path.strip_prefix(&self.root).unwrap_or(path);
            !is_frozen(&below.to_string_lossy())
        };
        names.found.retain(is_loose);
        self.unsaved.append(&mut names.found);
        Ok(self)
    }
}

impl Decision {
    /// The same decision with what git has of the project, or the reason why nobody knows. A review answers only for what loses nothing.
    #[must_use]
    pub fn with_saved(self, saved: Result<Saved, String>) -> Self {
        if !self.review_may_answer() {
            return self;
        }
        let saved = saved
            .map_err(|why| format!("nobody knows what git has of the project: {why}"))
            .and_then(|saved| saved.held_for(&self.touched));
        match saved {
            Ok(saved) => Self {
                saved: Some(Box::new(saved)),
                ..self
            },
            Err(why) => {
                let question = Self::ask_person("core:unsaved", &why, None);
                Self {
                    started: self.started,
                    ..question
                }
            }
        }
    }
}

impl Engine {
    /// The question to git, for the sandbox. `top` is the folder with the `.git`, `shared` its data that lies elsewhere (`git_folders`), and
    /// `around` what git needs of the checkout outside of the project.
    #[must_use]
    pub fn saved_spec(
        &self,
        top: &Path,
        shared: Vec<PathBuf>,
        around: Vec<PathBuf>,
    ) -> SandboxSpec {
        let top = top.to_string_lossy().into_owned();
        let argv = ["/bin/sh", "-c", QUESTION, "sh", &top].map(str::to_owned);
        let mut spec = self.reader_spec(argv.to_vec(), ".");
        spec.git = shared;
        spec.tools = around;
        spec.limits.wall = LONGEST;
        spec.limits.output_bytes = MOST_OUTPUT;
        spec
    }

    /// The answer of git. An error says why it is none.
    pub fn saved(&self, top: &Path, answer: &Outcome) -> Result<Saved, String> {
        if answer.end != End::Exited(0) {
            let said = String::from_utf8_lossy(&answer.stderr);
            let first = said.lines().next().unwrap_or("it needs too long");
            let first: String = first
                .chars()
                .filter(|c| !c.is_control())
                .take(200)
                .collect();
            return Err(format!("git gives no answer: {first}"));
        }
        let text =
            |bytes| std::str::from_utf8(bytes).map_err(|_| "a name in it is no text".to_owned());
        let (said, complaints) = (text(&answer.stdout)?, text(&answer.stderr)?);
        let mut rest = said;
        let (changes, all) = (answer_of(&mut rest)?, answer_of(&mut rest)?);
        let mut unsaved = Vec::new();
        let mut left_out = Vec::new();
        let mut added = Vec::new();
        for item in changes {
            let (state, name) = item.split_at_checked(3).ok_or(HALF)?;
            let name = name.trim_end_matches('/');
            match state.as_bytes() {
                b"!! " => left_out.push(name),
                // What was added and not changed after it is in the data of git.
                [_, b' ', _] => added.push(name),
                _ => unsaved.push(name),
            }
        }
        let root = folded(self.guard.root());
        let has_none = |name: &&str| is_at_or_below(&root, &folded(&top.join(name)));
        if left_out.iter().any(has_none) {
            return Err("git leaves the whole project out".to_owned());
        }
        let mut tracked = Vec::new();
        let mut others = nested(self.guard.root(), MOST_ENTRIES, LONGEST_WALK)?;
        for item in all {
            let (state, item) = item.split_at_checked(2).ok_or(HALF)?;
            let (kind, name) = item.split_once('\t').ok_or(HALF)?;
            if kind.starts_with(CHECKOUT) {
                others.push(top.join(name));
            } else if state != "H " {
                // Somebody has told git not to look at it.
                unsaved.push(name);
            }
            tracked.push(top.join(name));
        }
        // The first one is this checkout, or the one that it belongs to.
        let mut places = rest
            .split('\0')
            .filter_map(|item| item.strip_prefix("worktree "));
        places.next().ok_or(HALF)?;
        let is_here =
            |path: &PathBuf| path.starts_with(self.guard.root()) && path != self.guard.root();
        // One that is not there any more has nothing to lose.
        others.extend(
            places
                .filter_map(|place| spelled(Path::new(place)).ok())
                .filter(is_here),
        );
        // What git may not read, no command reads or changes either. Whatever else it says is a reason to ask a person.
        for line in complaints.lines() {
            let name = line
                .strip_prefix("warning: could not open directory '")
                .and_then(|rest| rest.strip_suffix("': Operation not permitted"))
                .or_else(|| line.strip_suffix(": Operation not permitted"));
            unsaved.push(name.ok_or("git complains")?);
        }
        let mut relisted = Vec::new();
        for list in unsaved.iter().chain(&left_out).chain(&added) {
            let (folder, name) = list.rsplit_once('/').unwrap_or(("", list));
            // Tools put a list into their own folder.
            if fold(name) == ".gitignore" && !is_cache(folder) && !is_frozen(folder) {
                relisted.push(folder);
            }
        }
        let is_relisted = |name: &str| relisted.iter().any(|folder| is_at_or_below(name, folder));
        // Under such a list a folder with the name of a result can be one that somebody has only written down there.
        let is_held = |name: &&&str| is_relisted(name) && !is_frozen(name) && !is_cache(name);
        unsaved.extend(left_out.iter().filter(is_held));
        let is_apart = |name: &&&str| is_relisted(name) || !is_made_again(name);
        let apart = left_out.iter().filter(is_apart).map(|name| top.join(name));
        let apart = apart.chain(others.iter().cloned()).collect();
        // The top itself has an empty name, and its path no `/` at the end.
        let place = |folder: &&str| top.join(folder).components().collect();
        let relisted = relisted.iter().map(place).collect();
        let mut names = Names::default();
        for name in unsaved {
            names.find(self.guard.root(), &top.join(name.trim_end_matches('/')))?;
        }
        let is_missed = |path: &&PathBuf| {
            path.file_name() != Some(".DS_Store".as_ref())
                && self.judge_path(path, Access::Read, None).verdict != Verdict::Deny
        };
        let missed = names.found.iter().filter(is_missed).cloned().collect();
        for path in &others {
            names.find(self.guard.root(), path)?;
        }
        Ok(Saved {
            root: self.guard.root().to_path_buf(),
            missed,
            apart,
            unsaved: names.found,
            tracked,
            relisted,
        })
    }
}
