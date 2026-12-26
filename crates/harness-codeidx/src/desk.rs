//! The program `harness-code`: questions about the code of one project, one JSON object on each line, and one answer on each line.
//!
//! ```text
//! {"op": "impact", "symbols": ["Vault.remember"], "hops": 2}
//! {"ok": {"callers": […], "tests": […], "is_complete": false, "gaps": […], …}}
//! ```
//!
//! It reads files that anybody could have written, with parsers that are not written in Rust. So the kernel starts it in the sandbox: it can
//! read the project, change nothing and reach nobody. The index lives as long as the program, and each question first reads what has
//! changed since the last one.

use crate::changes::Watch;
use crate::index::{Earlier, look};
use crate::{Asked, Graph, Impact, Index, Language, Symbol, Updated, files_of, languages};
use harness_edit::{Edit, EditError};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{BufRead, Read as _, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Instant;

/// A larger file is not edited by lines.
const MOST_BYTES: u64 = 8 << 20;
/// A question holds an edit at most.
const MOST_LINE: u64 = 24 << 20;
const MOST_LINES: usize = 2_000;
/// The kernel gives an answer on one line of 4 MiB at most.
const MOST_SAID: usize = (4 << 20) - (64 << 10);
const MOST_FOUND: usize = 200;
const MOST_GAPS: usize = 20;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Question {
    /// Lines of a file with their anchors.
    Lines {
        path: String,
        from: usize,
        count: usize,
    },
    /// What an edit would make of a file. Nothing is written.
    Edit {
        path: String,
        base_sha256: String,
        edits: Vec<Edit>,
    },
    Graph {},
    /// What has changed since an earlier answer.
    Changes {
        #[serde(default)]
        since: Option<String>,
    },
    Impact {
        #[serde(default)]
        paths: Vec<String>,
        #[serde(default)]
        symbols: Vec<String>,
        hops: u8,
        /// The question is about the project as it was while these files had these texts.
        #[serde(default)]
        before: Vec<Earlier>,
    },
    Search {
        text: String,
        limit: usize,
    },
}

struct Refusal {
    code: &'static str,
    message: String,
}

impl Refusal {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<EditError> for Refusal {
    fn from(error: EditError) -> Self {
        Self::new(error.code.as_str(), error.message)
    }
}

type Answer = Result<Value, Refusal>;

/// The endings of all files that are read.
fn endings() -> Vec<&'static str> {
    languages()
        .flat_map(|(_, endings, _)| endings)
        .copied()
        .collect()
}

/// Answers about one project.
pub struct Desk {
    root: PathBuf,
    index: Index,
    watch: Watch,
}

impl Desk {
    /// `root` is a real path.
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            index: Index::new(),
            watch: Watch::default(),
        }
    }

    /// Answers every line until the input ends.
    pub fn serve(
        &mut self,
        mut input: impl BufRead,
        mut output: impl Write,
    ) -> std::io::Result<()> {
        loop {
            let mut line = Vec::new();
            input
                .by_ref()
                .take(MOST_LINE)
                .read_until(b'\n', &mut line)?;
            if line.is_empty() {
                return Ok(());
            }
            if line.len() as u64 == MOST_LINE {
                return Err(std::io::Error::other("the question is too long"));
            }
            writeln!(output, "{}", self.answer(&line))?;
            output.flush()?;
        }
    }

    /// The answer to one question.
    pub fn answer(&mut self, line: &[u8]) -> Value {
        let question = serde_json::from_slice(line)
            .map_err(|error| Refusal::new("ERR_CODE_QUESTION", error.to_string()));
        let answer = question.and_then(|question| self.decide(question));
        let is_short = |value: &Value| value.to_string().len() <= MOST_SAID;
        let answer = answer.and_then(|value| {
            let text = "the answer is longer than one answer may be. Ask for less, or change one place at a time";
            is_short(&value)
                .then_some(value)
                .ok_or_else(|| Refusal::new("ERR_EDIT_TOO_LARGE", text))
        });
        match answer {
            Ok(value) => json!({"ok": value}),
            Err(refusal) => json!({"error": {"code": refusal.code, "message": refusal.message}}),
        }
    }

    /// Lines with their anchors, as many as fit into an answer. Whoever wants more asks for them from there on.
    fn lines(&self, path: &str, from: usize, count: usize) -> Answer {
        let mut found = harness_edit::read(&self.bytes(path)?, from, count.min(MOST_LINES))?;
        let mut length = 0;
        let fits = found.lines.iter().take_while(|line| {
            length += serde_json::to_string(line).map_or(0, |text| text.len() + 1);
            length < MOST_SAID - 1_000
        });
        // One line that is too long alone is refused with every other answer that is.
        let count = fits.count().max(1);
        found.lines.truncate(count);
        value(&found)
    }

    fn decide(&mut self, question: Question) -> Answer {
        match question {
            Question::Lines { path, from, count } => self.lines(&path, from, count),
            Question::Edit {
                path,
                base_sha256,
                edits,
            } => self.edit(&path, &base_sha256, &edits),
            Question::Graph {} => {
                let begin = Instant::now();
                let done = self.refresh()?;
                let gaps = self.index.gaps();
                Ok(json!({
                    "files": self.index.len(),
                    "read": done.read,
                    "removed": done.removed,
                    "is_complete": gaps.is_empty(),
                    "gap_count": gaps.len(),
                    "gaps": gaps.iter().take(MOST_GAPS).collect::<Vec<_>>(),
                    "duration_ms": u64::try_from(begin.elapsed().as_millis()).unwrap_or(u64::MAX),
                }))
            }
            Question::Changes { since } => {
                let files = self.files()?;
                value(&self.watch.look(&self.root, &files, since.as_deref()))
            }
            Question::Impact {
                paths,
                symbols,
                hops,
                before,
            } => self.impact(paths, symbols, hops, &before),
            Question::Search { text, limit } => {
                self.refresh()?;
                let found = Graph::of(&self.index).search(&text, limit.min(MOST_FOUND));
                let found: Vec<Value> = found.iter().map(hit).collect();
                Ok(json!({"found": found, "reads": endings()}))
            }
        }
    }

    /// Reads what has changed since the last question.
    fn refresh(&mut self) -> Result<Updated, Refusal> {
        let files = self.files()?;
        Ok(self.index.update(&self.root, &files))
    }

    fn files(&self) -> Result<Vec<String>, Refusal> {
        files_of(&self.root).map_err(|error| Refusal::new("ERR_CODE_INDEX", error.to_string()))
    }

    fn impact(
        &mut self,
        paths: Vec<String>,
        symbols: Vec<String>,
        hops: u8,
        before: &[Earlier],
    ) -> Answer {
        if !(1..=2).contains(&hops) {
            return Err(Refusal::new("ERR_CODE_QUESTION", "hops is 1 or 2"));
        }
        self.refresh()?;
        let unread = paths.iter().find(|path| {
            Language::of(path)
                .or_else(|| Language::inside(path))
                .is_none()
                && look(&self.root, path).is_some()
        });
        let unread = unread.map(|path| {
            let reads = endings().join(", ");
            let text = format!("{path} is in no language that the index reads. It reads {reads}");
            Refusal::new("ERR_CODE_LANGUAGE", text)
        });
        let files = paths.into_iter().map(Asked::File);
        let asked: Vec<Asked> = files
            .chain(symbols.into_iter().map(Asked::Symbol))
            .collect();
        let found = self
            .index
            .as_before(before, |index| Graph::of(index).impact(&asked, hops));
        let Some(impact) = found else {
            let text = "the index has nothing of this name. Search for a part of it";
            return Err(unread.unwrap_or_else(|| Refusal::new("ERR_CODE_UNKNOWN", text)));
        };
        let Impact {
            asked,
            callers,
            tests,
            more_test_files,
            is_complete,
            gaps,
            gap_count,
            is_cut,
        } = impact;
        let asked: Vec<Value> = asked
            .iter()
            .map(|(path, symbol)| json!({"path": path, "symbol": symbol}))
            .collect();
        Ok(json!({
            "asked": asked,
            "callers": value(&callers)?,
            "tests": value(&tests)?,
            "more_test_files": more_test_files,
            "is_complete": is_complete,
            "gaps": value(&gaps)?,
            "gap_count": gap_count,
            "is_cut": is_cut,
        }))
    }

    fn edit(&self, path: &str, base: &str, edits: &[Edit]) -> Answer {
        let before = self.bytes(path)?;
        let made = harness_edit::apply(&before, base, edits)?;
        // The one piece of the file that is another one now, so that whoever writes it does not need the whole file from here. It has whole
        // lines: one that begins in the middle of a line could begin inside a secret, which the kernel would not know any more.
        let [old, all] = [&before, &made.bytes].map(|bytes| lines_of(bytes));
        let above = same(old.iter(), all.iter());
        let below = same(old[above..].iter().rev(), all[above..].iter().rev());
        let length = |lines: &[&[u8]]| lines.iter().map(|line| line.len()).sum::<usize>();
        let at = length(&old[..above]);
        let new = all[above..all.len() - below].concat();
        Ok(json!({
            "before_sha256": base,
            "after_sha256": made.sha256,
            "at": at,
            "remove": length(&old[above..old.len() - below]),
            "insert_hex": hex(&new),
            "diff": made.diff,
            "added": made.added,
            "removed": made.removed,
            "near": value(&made.near)?,
            "remarks": made.remarks,
        }))
    }

    /// A file below the project. The kernel has judged its path, and the sandbox holds what is closed; this only keeps mistakes away.
    fn bytes(&self, path: &str) -> Result<Vec<u8>, Refusal> {
        let relative = Path::new(path);
        let is_plain = !path.is_empty()
            && relative
                .components()
                .all(|part| matches!(part, Component::Normal(_)));
        let place = self.root.join(relative);
        if !is_plain || !fs::symlink_metadata(&place).is_ok_and(|meta| meta.is_file()) {
            let text = "the path is no ordinary file of the project";
            return Err(Refusal::new("ERR_EDIT_IO", text));
        }
        let failed = |error: std::io::Error| Refusal::new("ERR_EDIT_IO", error.kind().to_string());
        let mut bytes = Vec::new();
        File::open(&place)
            .and_then(|file| file.take(MOST_BYTES + 1).read_to_end(&mut bytes))
            .map_err(failed)?;
        if bytes.len() as u64 > MOST_BYTES {
            let text = format!("the file has more than {MOST_BYTES} bytes");
            return Err(Refusal::new("ERR_EDIT_TOO_LARGE", text));
        }
        Ok(bytes)
    }
}

fn value(value: &impl serde::Serialize) -> Answer {
    serde_json::to_value(value)
        .map_err(|_| Refusal::new("ERR_CODE_INDEX", "the answer has no text"))
}

fn hit((path, symbol): &(String, Symbol)) -> Value {
    json!({"path": path, "symbol": symbol.whole_name(), "kind": symbol.kind, "line": symbol.first_line})
}

/// Each line with its end.
fn lines_of(bytes: &[u8]) -> Vec<&[u8]> {
    bytes.split_inclusive(|byte| *byte == b'\n').collect()
}

/// How many lines are the same from here on.
fn same<'a>(
    one: impl Iterator<Item = &'a &'a [u8]>,
    other: impl Iterator<Item = &'a &'a [u8]>,
) -> usize {
    one.zip(other)
        .take_while(|(one, other)| one == other)
        .count()
}

fn hex(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // intentionally ignored: writing to a String cannot fail.
        let _ = write!(text, "{byte:02x}");
    }
    text
}
