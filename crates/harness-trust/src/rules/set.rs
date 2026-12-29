//! Rule files: their form, the examples that they must pass, and their verdict on one command or path.

use super::command::{Part, read_shell};
use super::matching::{LINES, Names, fits_exactly, fits_loosely};
use super::ring3::ring3_reason;
use crate::error::{Code, Result, TrustError, io_error};
use crate::paths::Access;
use crate::text::{Star, fold, glob_matches};
use nix::fcntl::OFlag;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

mod sandbox;
mod tools;

pub use crate::text::Pattern;
pub use tools::ServerCall;
use tools::{ToolForm, ToolRule, tool_rule};

const BUILT_IN: &str = include_str!("../../../../defaults/permissions/default.toml");
const MAX_FILE: u64 = 1 << 20;

/// What a rule says. The strictest one wins, so the order of the variants matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Allow,
    Ask,
    Deny,
}

/// The rule that decided.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hit {
    pub verdict: Verdict,
    pub rule_id: String,
    pub reason: String,
    /// The author of the rule says that the command changes nothing, so it also fits a run that only plans.
    pub reads_only: bool,
    /// It changes something that runs by itself later. Only a person can answer (Ring 2B, plan §6.1).
    pub ring_2b: bool,
    /// The owner has written the rule. A question of it is a question to the owner.
    pub by_owner: bool,
}

impl Hit {
    /// How strict it is: the verdict, then a question for a person only, then an allowance that does not say that it only reads, then the
    /// rule of the owner. So each rule counts as if it were alone, and the place of a rule in a file says nothing.
    fn strictness(&self) -> (Verdict, bool, bool, bool) {
        (self.verdict, self.ring_2b, !self.reads_only, self.by_owner)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileForm {
    version: u32,
    policy_version: String,
    #[serde(default)]
    command: Vec<CommandForm>,
    #[serde(default)]
    path: Vec<PathForm>,
    #[serde(default)]
    tool: Vec<ToolForm>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum NameForm {
    One(String),
    Any(Vec<String>),
}

impl NameForm {
    fn into_names(self) -> Vec<String> {
        match self {
            Self::One(name) => vec![name],
            Self::Any(names) => names,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommandForm {
    id: String,
    decision: Verdict,
    prefix: Vec<NameForm>,
    #[serde(default)]
    unless: Vec<String>,
    #[serde(default)]
    reads_only: bool,
    /// Its words may be patterns for files (`*.md`).
    #[serde(default)]
    patterns: bool,
    /// So many words the command has at most, with its own name.
    #[serde(default)]
    most_words: Option<usize>,
    #[serde(default)]
    ring_2b: bool,
    reason: String,
    #[serde(rename = "match")]
    fits: Vec<String>,
    not_match: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum AccessForm {
    Read,
    Write,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathForm {
    id: String,
    decision: Verdict,
    globs: Vec<String>,
    #[serde(default)]
    unless: Vec<String>,
    /// Both when it is left out.
    #[serde(default)]
    access: Vec<AccessForm>,
    /// It does not hold for writing where package managers unpack.
    #[serde(default)]
    packages: bool,
    #[serde(default)]
    ring_2b: bool,
    reason: String,
    #[serde(rename = "match")]
    fits: Vec<String>,
    not_match: Vec<String>,
}

#[derive(Debug, Clone)]
struct CommandRule {
    hit: Hit,
    prefix: Vec<Names>,
    unless: Vec<String>,
    patterns: bool,
    most_words: Option<usize>,
}

#[derive(Debug, Clone)]
struct PathRule {
    hit: Hit,
    globs: Vec<String>,
    unless: Vec<String>,
    access: Vec<Access>,
    packages: bool,
    compared: Compared,
}

/// The patterns in the forms that are compared, made once: a command can name thousands of paths.
#[derive(Debug, Clone, Default)]
struct Compared {
    exact: Vec<String>,
    folded: Vec<String>,
    unless_exact: Vec<String>,
    unless_folded: Vec<String>,
    /// The exceptions for writing.
    unless_written: Vec<String>,
}

/// The rules of one file.
#[derive(Debug, Clone)]
pub struct RuleSet {
    policy_version: String,
    commands: Vec<CommandRule>,
    paths: Vec<PathRule>,
    tools: Vec<ToolRule>,
    /// The text that the rules came from. A change of it is a change of the policy.
    text: String,
    /// The file that they came from.
    file: Option<PathBuf>,
}

fn invalid(message: impl Into<String>) -> TrustError {
    TrustError::new(Code::RulesInvalid, message)
}

static COMPILED: LazyLock<Result<RuleSet>> = LazyLock::new(|| RuleSet::parse(BUILT_IN));

impl RuleSet {
    /// The rules that come with the product, `defaults/permissions/default.toml`.
    ///
    /// # Panics
    /// When the compiled file is refused. A test loads it, so no build with such a file passes.
    #[must_use]
    pub fn built_in() -> &'static Self {
        match &*COMPILED {
            Ok(set) => set,
            Err(error) => panic!("the built-in rules are refused: {error}"),
        }
    }

    /// Reads a rule file of the user. It must belong to the user or the system, and nobody else may write it.
    pub fn load(path: &Path) -> Result<Self> {
        let unread = |error: std::io::Error| match error.kind() {
            std::io::ErrorKind::NotFound => {
                TrustError::new(Code::NotFound, "there is no rule file")
            }
            _ => io_error(Code::RulesInvalid, "the rule file cannot be read", &error),
        };
        let file = OpenOptions::new()
            .read(true)
            .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
            .open(path)
            .map_err(unread)?;
        let meta = file.metadata().map_err(unread)?;
        let owners = [0, nix::unistd::getuid().as_raw()];
        if !meta.is_file() || !owners.contains(&meta.uid()) || meta.mode() & 0o022 != 0 {
            return Err(invalid("others can change the rule file"));
        }
        let mut text = String::new();
        file.take(MAX_FILE + 1)
            .read_to_string(&mut text)
            .map_err(unread)?;
        if text.len() as u64 > MAX_FILE {
            return Err(invalid("the rule file is too large"));
        }
        let mut set = Self::parse(&text)?;
        set.file = Some(path.canonicalize().map_err(unread)?);
        let hits = set.commands.iter_mut().map(|rule| &mut rule.hit);
        let hits = hits.chain(set.paths.iter_mut().map(|rule| &mut rule.hit));
        for hit in hits.chain(set.tools.iter_mut().map(|rule| &mut rule.hit)) {
            hit.by_owner = true;
        }
        Ok(set)
    }

    /// Reads rules and runs every example in them. One example that comes out differently refuses the file.
    pub fn parse(text: &str) -> Result<Self> {
        let file: FileForm = toml::from_str(text).map_err(|error| {
            invalid(format!("the rule file cannot be read: {}", error.message()))
        })?;
        if file.version != 1 {
            return Err(invalid("only version 1 of rule files is known"));
        }
        let version = serde_json::Value::String(file.policy_version.clone());
        if harness_protocol::validate("SemVer", &version).is_err() {
            return Err(invalid("policy_version must look like 1.0.0"));
        }
        let mut set = Self {
            policy_version: file.policy_version,
            commands: Vec::new(),
            paths: Vec::new(),
            tools: Vec::new(),
            text: text.to_owned(),
            file: None,
        };
        let mut known = HashSet::new();
        for form in file.command {
            check_head(
                &form.id,
                &form.reason,
                &form.fits,
                &form.not_match,
                &mut known,
            )?;
            set.commands.push(command_rule(form)?);
        }
        for form in file.path {
            check_head(
                &form.id,
                &form.reason,
                &form.fits,
                &form.not_match,
                &mut known,
            )?;
            set.paths.push(path_rule(form)?);
        }
        for form in file.tool {
            check_head(
                &form.id,
                &form.reason,
                &form.fits,
                &form.not_match,
                &mut known,
            )?;
            set.tools.push(tool_rule(form)?);
        }
        Ok(set)
    }

    #[must_use]
    pub fn policy_version(&self) -> &str {
        &self.policy_version
    }

    /// The text that the rules were read from.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// The file that the rules came from, or nothing for the built-in ones.
    #[must_use]
    pub fn file(&self) -> Option<&Path> {
        self.file.as_deref()
    }

    /// The strictest rule that fits one part of a command.
    #[must_use]
    pub fn judge_command(&self, part: &Part) -> Option<Hit> {
        strictest(
            self.commands
                .iter()
                .filter(|rule| rule.fits(part))
                .map(|rule| rule.hit.clone()),
        )
    }

    /// The strictest rule that means this call of a tool of a server.
    #[must_use]
    pub fn judge_tool(&self, call: &ServerCall) -> Option<Hit> {
        strictest(self.tools.iter().filter_map(|rule| rule.judge(call)))
    }

    /// The strictest rule that fits a path of the project.
    #[must_use]
    pub fn judge_path(&self, relative: &str, access: Access) -> Option<Hit> {
        strictest(
            self.paths
                .iter()
                .filter(|rule| rule.fits(relative, access))
                .map(|rule| rule.hit.clone()),
        )
    }
}

/// The strictest of all rules that fit, in one file or in several. The first of equally strict ones gives its name and its reason.
/// This is the only place that compares rules.
pub fn strictest(hits: impl IntoIterator<Item = Hit>) -> Option<Hit> {
    hits.into_iter().reduce(|best, hit| {
        if hit.strictness() > best.strictness() {
            hit
        } else {
            best
        }
    })
}

fn check_head<Example>(
    id: &str,
    reason: &str,
    fits: &[Example],
    fits_not: &[Example],
    known: &mut HashSet<String>,
) -> Result<()> {
    let is_plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if id.is_empty() || id.len() > 64 || !id.chars().all(is_plain) {
        return Err(invalid(format!(
            "{id:?} is no name for a rule; use small letters, digits and -"
        )));
    }
    if !known.insert(id.to_owned()) {
        return Err(invalid(format!("two rules have the name {id}")));
    }
    if reason.trim().is_empty() {
        return Err(invalid(format!("rule {id} gives no reason")));
    }
    if fits.is_empty() || fits_not.is_empty() {
        return Err(invalid(format!(
            "rule {id} needs an example in match and in not_match"
        )));
    }
    Ok(())
}

fn wrong_example(id: &str, example: &str, member: &str) -> TrustError {
    TrustError::new(
        Code::RulesExample,
        format!("rule {id}: the example {example:?} in {member} comes out differently"),
    )
}

/// `ring_2b` says who answers a question. With another decision it would say nothing, and its author would not know.
fn check_ring_2b(id: &str, decision: Verdict, ring_2b: bool) -> Result<()> {
    if ring_2b && decision != Verdict::Ask {
        return Err(invalid(format!(
            "rule {id}: ring_2b goes with the decision ask"
        )));
    }
    Ok(())
}

fn command_rule(form: CommandForm) -> Result<CommandRule> {
    let id = form.id;
    check_ring_2b(&id, form.decision, form.ring_2b)?;
    let is_allowance = form.decision == Verdict::Allow;
    if !is_allowance && (form.reads_only || !form.unless.is_empty()) {
        return Err(invalid(format!(
            "rule {id}: only an allowance can have unless or reads_only"
        )));
    }
    // Nobody has written the names that a pattern finds, so a command that takes them may change nothing.
    if form.patterns && !(is_allowance && form.reads_only) {
        return Err(invalid(format!(
            "rule {id}: patterns goes only with an allowance that has reads_only"
        )));
    }
    let is_short = |most: usize| most < form.prefix.len();
    if form
        .most_words
        .is_some_and(|most| !is_allowance || is_short(most))
    {
        return Err(invalid(format!(
            "rule {id}: most_words goes only with an allowance, and counts at least its prefix"
        )));
    }
    if form
        .unless
        .iter()
        .any(|option| option.len() < 2 || !option.starts_with('-'))
    {
        return Err(invalid(format!(
            "rule {id}: unless holds options that begin with -"
        )));
    }
    let prefix: Vec<Names> = form.prefix.into_iter().map(NameForm::into_names).collect();
    let has_empty = |names: &Names| names.is_empty() || names.iter().any(String::is_empty);
    if prefix.is_empty() || prefix.iter().any(has_empty) {
        return Err(invalid(format!("rule {id} has an empty prefix")));
    }
    let has_lines = |names: &Names| names.iter().any(|name| name == LINES);
    if !is_allowance && prefix.iter().any(has_lines) {
        return Err(invalid(format!(
            "rule {id}: {LINES} goes only with an allowance"
        )));
    }
    let rule = CommandRule {
        hit: Hit {
            verdict: form.decision,
            rule_id: id.clone(),
            reason: form.reason,
            reads_only: form.reads_only,
            ring_2b: form.ring_2b,
            by_owner: false,
        },
        prefix,
        unless: form.unless,
        patterns: form.patterns,
        most_words: form.most_words,
    };
    for example in &form.fits {
        let script = read_shell(example);
        if is_allowance && script.parts.iter().any(|part| ring3_reason(part).is_some()) {
            return Err(invalid(format!(
                "rule {id}: no rule can allow {example:?}, only a person"
            )));
        }
        // An allowance speaks for the whole line, a refusal for any part of it.
        let is_right = if is_allowance {
            script.doubts.is_empty()
                && script
                    .parts
                    .iter()
                    .filter(|part| !part.wrapper)
                    .all(|part| rule.fits(part))
        } else {
            script.parts.iter().any(|part| rule.fits(part))
        };
        if !is_right {
            return Err(wrong_example(&id, example, "match"));
        }
    }
    for example in &form.not_match {
        if read_shell(example).parts.iter().any(|part| rule.fits(part)) {
            return Err(wrong_example(&id, example, "not_match"));
        }
    }
    Ok(rule)
}

fn path_rule(form: PathForm) -> Result<PathRule> {
    let id = form.id;
    let is_place = |glob: &String| {
        !glob.is_empty()
            && !glob.starts_with(['/', '~'])
            && !glob.split('/').any(|part| part == "..")
    };
    if form.globs.is_empty() || !form.globs.iter().chain(&form.unless).all(is_place) {
        return Err(invalid(format!(
            "rule {id}: a pattern names a place in the project"
        )));
    }
    check_ring_2b(&id, form.decision, form.ring_2b)?;
    if form.packages && form.decision == Verdict::Allow {
        return Err(invalid(format!(
            "rule {id}: packages narrows a question or a refusal"
        )));
    }
    let access = match form.access.as_slice() {
        [] => vec![Access::Read, Access::Write],
        some => some
            .iter()
            .map(|form| match form {
                AccessForm::Read => Access::Read,
                AccessForm::Write => Access::Write,
            })
            .collect(),
    };
    let mut rule = PathRule {
        hit: Hit {
            verdict: form.decision,
            rule_id: id.clone(),
            reason: form.reason,
            reads_only: false,
            ring_2b: form.ring_2b,
            by_owner: false,
        },
        globs: form.globs,
        unless: form.unless,
        access,
        packages: form.packages,
        compared: Compared::default(),
    };
    rule.compared = Compared::of(&rule);
    let fits = |path: &String| rule.access.iter().all(|access| rule.fits(path, *access));
    if let Some(example) = form.fits.iter().find(|path| !fits(path)) {
        return Err(wrong_example(&id, example, "match"));
    }
    if let Some(example) = form.not_match.iter().find(|path| fits(path)) {
        return Err(wrong_example(&id, example, "not_match"));
    }
    Ok(rule)
}

impl CommandRule {
    fn fits(&self, part: &Part) -> bool {
        match self.hit.verdict {
            Verdict::Allow => {
                self.most_words.is_none_or(|most| part.words.len() <= most)
                    && fits_exactly(&self.prefix, &self.unless, self.patterns, part)
            }
            Verdict::Ask | Verdict::Deny => fits_loosely(&self.prefix, part),
        }
    }
}

impl Compared {
    fn of(rule: &PathRule) -> Self {
        let exact = |list: &[String]| list.iter().map(|glob| glob.nfc().collect()).collect();
        let folded = |list: &[String]| list.iter().map(|glob| fold(glob)).collect();
        Self {
            exact: exact(&rule.globs),
            folded: folded(&rule.globs),
            unless_exact: exact(&rule.unless),
            unless_folded: folded(&rule.unless),
            unless_written: exact(&rule.may_be_written()),
        }
    }
}

impl PathRule {
    fn fits(&self, relative: &str, access: Access) -> bool {
        // A refusal ignores case and accents that are written apart, as a disk may do. An allowance is exact, and so are
        // the exceptions of a refusal.
        if !self.access.contains(&access) {
            return false;
        }
        let any = |globs: &[String], path: &str| {
            globs
                .iter()
                .any(|glob| glob_matches(glob, path, Star::OneName))
        };
        let (forms, folded) = (&self.compared, fold(relative));
        let exact = || relative.nfc().collect::<String>();
        if self.hit.verdict == Verdict::Allow {
            return any(&forms.exact, &exact()) && !any(&forms.unless_folded, &folded);
        }
        let unless = if access == Access::Write {
            &forms.unless_written
        } else {
            &forms.unless_exact
        };
        any(&forms.folded, &folded) && !any(unless, &exact())
    }
}
