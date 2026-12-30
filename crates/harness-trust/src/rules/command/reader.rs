//! The words, operators and redirections of a shell text.

use super::folders::{moves_to, union};
use super::unwrap::unwrap;
use super::{Folders, Input, MAX_DEPTH, MAX_PARTS, MAX_TEXT, Part, Script};
use crate::paths::Access;

/// Words that change what the words after them mean. The commands behind them are still read.
const CONTROL: [&str; 19] = [
    "if", "then", "elif", "else", "fi", "for", "select", "case", "esac", "while", "until", "do",
    "done", "function", "coproc", "[[", "]]", "repeat", "foreach",
];
/// Behind these zsh reads each `a=b` as an assignment, like one in front of a command.
const DECLARERS: [&str; 7] = [
    "export", "declare", "typeset", "readonly", "local", "integer", "float",
];
/// Reads a text and adds its parts, with all wrappers opened.
pub(super) fn read(text: &str, folders: Folders, depth: usize, script: &mut Script) {
    if text.len() > MAX_TEXT || depth > MAX_DEPTH {
        script.doubt("the command is too long or too deeply nested to be read");
        return;
    }
    let mut reader = Reader {
        text: text.chars().collect(),
        at: 0,
        depth,
        folders,
        moved: None,
        joined: false,
        groups: 0,
        is_command_place: false,
        parts: Vec::new(),
        documents: Vec::new(),
        waiting: Vec::new(),
        script,
    };
    reader.list(None);
    let Reader {
        parts, documents, ..
    } = reader;
    for (mut part, document) in parts {
        if let Some(input) = document.and_then(|number| documents.get(number).cloned().flatten()) {
            part.input = Some(input);
        }
        unwrap(part, depth, script);
    }
}

/// What ends a command.
enum Stop {
    End,
    Close,
    And,
    Or,
    Pipe,
    Other,
}

/// A `<<` whose text begins on the next line.
struct Document {
    number: usize,
    end: String,
    quoted: bool,
    tabs: bool,
}

pub(super) struct Reader<'a> {
    pub(super) text: Vec<char>,
    pub(super) at: usize,
    pub(super) depth: usize,
    pub(super) folders: Folders,
    /// Where a `cd` that was just read leads.
    moved: Option<Folders>,
    /// The last operator needs another command after it.
    joined: bool,
    /// How many `{` are open in this list.
    groups: usize,
    /// The next word would be the program.
    pub(super) is_command_place: bool,
    parts: Vec<(Part, Option<usize>)>,
    documents: Vec<Option<Input>>,
    waiting: Vec<Document>,
    pub(super) script: &'a mut Script,
}

impl Reader<'_> {
    pub(super) fn peek(&self) -> Option<char> {
        self.text.get(self.at).copied()
    }

    pub(super) fn next_is(&self, offset: usize, wanted: char) -> bool {
        self.text.get(self.at + offset) == Some(&wanted)
    }

    pub(super) fn doubt(&mut self, why: &'static str) {
        self.script.doubt(why);
    }

    /// Commands up to the end, or up to the bracket that closes them.
    fn list(&mut self, close: Option<char>) {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            self.doubt("the command is too long or too deeply nested to be read");
            self.at = self.text.len();
        }
        let groups = std::mem::take(&mut self.groups);
        let mut before = self.folders.clone();
        loop {
            let stop = self.command(close);
            let moved = self.moved.take();
            if let (Stop::And, Some(moved)) = (&stop, &moved) {
                // What follows runs only when the change worked.
                self.folders = moved.clone();
                continue;
            }
            if let Some(moved) = moved {
                self.folders = union(&self.folders, &moved);
            }
            match stop {
                Stop::And => continue,
                Stop::End => {
                    if close.is_some() {
                        self.doubt("a bracket is not closed");
                    }
                    if !self.waiting.is_empty() {
                        self.waiting.clear();
                        self.doubt("the text after << has no end");
                    }
                    break;
                }
                Stop::Close => break,
                Stop::Or | Stop::Pipe | Stop::Other => {}
            }
            // The commands before may have stopped at any point, so every folder on the way is possible.
            self.folders = union(&before, &self.folders);
            before = self.folders.clone();
        }
        if self.groups > 0 {
            self.doubt("a bracket is not closed");
        }
        self.groups = groups;
        self.folders = union(&before, &self.folders);
        self.depth -= 1;
    }

    /// Commands in brackets run in a shell of their own: a `cd` in it ends with it.
    pub(super) fn inner_list(&mut self) {
        let (folders, moved) = (self.folders.clone(), self.moved.take());
        self.list(Some(')'));
        self.folders = folders;
        self.moved = moved;
    }

    /// A substitution, with `inner` for what stands in it. A text after `<<` belongs either to it or to the line around it, and
    /// shells do not agree about one that would go over its end. Read wrongly, a command would look like such a text.
    pub(super) fn substitution(&mut self, inner: impl FnOnce(&mut Self)) {
        let outer = std::mem::take(&mut self.waiting);
        let start = self.at;
        inner(self);
        let is_cut = !std::mem::replace(&mut self.waiting, outer).is_empty();
        let end = self.at.min(self.text.len());
        if is_cut || (!self.waiting.is_empty() && self.text[start..end].contains(&'\n')) {
            self.doubt("the text after << has no end");
        }
    }

    /// One command with its redirections, up to the operator after it.
    fn command(&mut self, close: Option<char>) -> Stop {
        let mut part = Part {
            folders: self.folders.clone(),
            ..Part::default()
        };
        let mut document = None;
        let mut grouped = false;
        // The number of words before the first `&>`.
        let mut before_both = None;
        let mut declares = false;
        let stop = loop {
            let Some(character) = self.peek() else {
                break Stop::End;
            };
            let nothing = part.words.is_empty()
                && part.files.is_empty()
                && part.environment.is_empty()
                && !grouped;
            if nothing
                && (matches!(character, ';' | '|') || (character == '&' && !self.next_is(1, '>')))
            {
                self.doubt("an operator has no command before it");
            }
            match character {
                ' ' | '\t' => self.at += 1,
                '\\' if self.next_is(1, '\n') => self.at += 2,
                '\r' if self.next_is(1, '\n') => self.at += 1,
                '#' => {
                    while self.peek().is_some_and(|found| found != '\n') {
                        self.at += 1;
                    }
                }
                '\n' => {
                    self.at += 1;
                    self.read_documents();
                    break Stop::Other;
                }
                ';' => {
                    self.at += 1;
                    if matches!(self.peek(), Some(';' | '&')) {
                        self.at += 1;
                        self.doubt("it has a control structure");
                    }
                    break Stop::Other;
                }
                '&' if self.next_is(1, '&') => {
                    self.at += 2;
                    break Stop::And;
                }
                '&' if self.next_is(1, '>') => {
                    before_both.get_or_insert(part.words.len());
                    self.at += 1;
                    self.redirection(&mut part, &mut document);
                }
                '&' => {
                    self.at += 1;
                    break Stop::Other;
                }
                '|' => {
                    self.at += 1;
                    if matches!(self.peek(), Some('|')) {
                        self.at += 1;
                        break Stop::Or;
                    }
                    if self.peek() == Some('&') {
                        self.at += 1;
                    }
                    break Stop::Pipe;
                }
                '(' => {
                    if !part.words.is_empty() || !part.environment.is_empty() || grouped {
                        self.doubt("it has a function or an extended pattern");
                    }
                    if self.next_is(1, '(') {
                        self.doubt("it calculates");
                    }
                    self.at += 1;
                    grouped = true;
                    let before = self.parts.len() + self.script.parts.len();
                    self.inner_list();
                    if self.parts.len() + self.script.parts.len() == before {
                        self.doubt("a group has no command");
                    }
                }
                ')' => {
                    self.at += 1;
                    if close == Some(')') {
                        break Stop::Close;
                    }
                    self.doubt("a bracket closes nothing");
                }
                '<' | '>' if !self.next_is(1, '(') => self.redirection(&mut part, &mut document),
                _ => {
                    if grouped {
                        self.doubt("words follow a group of commands");
                    }
                    let was = part.words.len();
                    self.take_word(&mut part, &mut document, declares);
                    if part.words.len() > was {
                        declares |= DECLARERS.contains(&part.words[was].text.as_str());
                    }
                    // A closing brace ends a group like a bracket does.
                    grouped |= was == part.words.len() && self.text.get(self.at - 1) == Some(&'}');
                }
            }
        };
        if before_both.is_some_and(|count| part.words.len() > count) {
            // For some shells the command ends at the `&`, and these words are the next one.
            self.doubt("words follow &>, which shells do not read in the same way");
        }
        let ends = matches!(stop, Stop::End | Stop::Close);
        if ends && self.joined && part.words.is_empty() && part.files.is_empty() && !grouped {
            self.doubt("an operator has no command after it");
        }
        self.joined = match stop {
            Stop::And | Stop::Or | Stop::Pipe => true,
            Stop::End | Stop::Close => false,
            // An empty line keeps the operator before it waiting.
            Stop::Other => self.joined && part.words.is_empty(),
        };
        self.finish(part, document);
        stop
    }

    fn take_word(&mut self, part: &mut Part, document: &mut Option<usize>, declares: bool) {
        self.is_command_place = part.words.is_empty();
        let mut read = self.word();
        self.is_command_place = false;
        if read.names_program && (part.words.is_empty() || declares) {
            read.word.fixed = false;
        }
        let text = &read.word.text;
        let is_number = read.bare && !text.is_empty() && text.chars().all(|c| c.is_ascii_digit());
        if is_number && matches!(self.peek(), Some('<' | '>')) && !self.next_is(1, '(') {
            return self.redirection(part, document);
        }
        if part.words.is_empty() && read.bare && read.word.fixed {
            match text.as_str() {
                "{" => {
                    self.groups += 1;
                    // Something has to stand in the group.
                    self.joined = true;
                    return;
                }
                "}" => {
                    if self.groups == 0 || self.joined {
                        self.doubt("a bracket closes nothing");
                    }
                    self.groups = self.groups.saturating_sub(1);
                    return;
                }
                "!" => {
                    self.joined = true;
                    return;
                }
                word if CONTROL.contains(&word) => return self.doubt("it has a control structure"),
                _ => {}
            }
        }
        if let (true, Some(name)) = (part.words.is_empty(), read.variable) {
            if self.peek() == Some('(') {
                self.doubt("it sets a list");
            }
            part.environment.push(name);
            part.settings.push(read.word);
            return;
        }
        part.words.push(read.word);
    }

    fn finish(&mut self, part: Part, document: Option<usize>) {
        if part.words.is_empty() && !part.environment.is_empty() {
            self.doubt("it sets a variable for the commands after it");
        }
        if part.words.is_empty() && part.files.is_empty() {
            return;
        }
        self.moved = moves_to(&part);
        if self.parts.len() + self.script.parts.len() >= MAX_PARTS {
            return self.doubt("it has too many commands");
        }
        self.parts.push((part, document));
    }

    /// `<`, `>` and their relatives. The cursor stands on the first sign.
    fn redirection(&mut self, part: &mut Part, document: &mut Option<usize>) {
        let start = self.at;
        while matches!(self.peek(), Some('<' | '>')) && self.at < start + 3 {
            self.at += 1;
        }
        let sign: String = self.text[start..self.at].iter().collect();
        if sign == "<<" {
            return self.document(document);
        }
        let access = match sign.as_str() {
            "<" | "<<<" => Access::Read,
            ">" | ">>" | "<>" => Access::Write,
            _ => {
                self.doubt("it has a redirection that is not known");
                Access::Write
            }
        };
        let mut copies = false;
        match self.peek() {
            Some('&') => {
                self.at += 1;
                copies = true;
            }
            Some('|') if sign == ">" => self.at += 1,
            Some('|' | '!') => {
                self.doubt("shells do not agree about the sign after a redirection");
                self.at += 1;
            }
            _ => {}
        }
        self.blanks();
        let read = self.word();
        let text = &read.word.text;
        if text.is_empty() && read.bare {
            return self.doubt("a redirection has no file");
        }
        if sign == "<<<" {
            part.input = Some(Input {
                text: text.clone(),
                fixed: read.word.fixed,
            });
            return;
        }
        // `>&2`, `>&-` and `>&2-`.
        let number = text.strip_suffix('-').unwrap_or(text);
        let is_stream = read.bare && number.bytes().all(|byte| byte.is_ascii_digit());
        let is_name = read.bare
            && !text.starts_with(|sign: char| sign == '-' || sign.is_ascii_digit())
            && !text.contains(['$', '`']);
        if copies && !is_stream && !is_name {
            // One shell ends the sign at the `-`, and one reads the name twice, so that quotes in it protect nothing.
            self.doubt("the name after >& is not a plain one");
        }
        if !(copies && is_stream && read.word.fixed) {
            let is_first = part.files.iter().all(|(access, _)| *access == Access::Read);
            if access == Access::Write {
                part.adds = sign == ">>" && (is_first || part.adds);
            }
            part.files.push((access, read.word));
        }
    }

    fn blanks(&mut self) {
        while matches!(self.peek(), Some(' ' | '\t'))
            || (self.peek() == Some('\\') && self.next_is(1, '\n'))
        {
            self.at += if self.peek() == Some('\\') { 2 } else { 1 };
        }
    }

    /// The word after `<<`. Its text follows on the next line.
    fn document(&mut self, document: &mut Option<usize>) {
        let tabs = self.peek() == Some('-');
        if tabs {
            self.at += 1;
        }
        self.blanks();
        let read = self.word();
        // A return before the end of the line is a part of the word for a shell.
        let has_return = self.peek() == Some('\r');
        if has_return || !read.word.fixed || (read.bare && read.word.text.is_empty()) {
            self.doubt("the end of the text after << is not known");
        }
        let number = self.documents.len();
        self.documents.push(None);
        self.waiting.push(Document {
            number,
            end: read.word.text,
            quoted: !read.bare,
            tabs,
        });
        *document = Some(number);
    }

    /// The texts of all `<<` of the line that has just ended.
    fn read_documents(&mut self) {
        for document in std::mem::take(&mut self.waiting) {
            let mut body = String::new();
            // The lines so far that the shell joins with the next one, because each ends with a `\`.
            let mut joined: Option<String> = None;
            loop {
                if self.at >= self.text.len() {
                    self.doubt("the text after << has no end");
                    break;
                }
                let start = self.at;
                while self.peek().is_some_and(|found| found != '\n') {
                    self.at += 1;
                }
                let line: String = self.text[start..self.at].iter().collect();
                self.at += 1;
                let line = if document.tabs {
                    line.trim_start_matches('\t')
                } else {
                    &line
                };
                let is_end = line == document.end;
                if !document.quoted {
                    // Shells do not agree about an end that is made of two lines, or that stands after a `\`.
                    let is_open = (line.len() - line.trim_end_matches('\\').len()) % 2 == 1;
                    let own = &line[..line.len() - usize::from(is_open)];
                    if let Some(before) = &mut joined {
                        before.push_str(own);
                        if is_end || *before == document.end {
                            self.doubt("a line of the text after << is joined with its end");
                        }
                    }
                    joined = is_open.then(|| joined.unwrap_or_else(|| own.to_owned()));
                }
                if is_end {
                    break;
                }
                body.push_str(line);
                body.push('\n');
            }
            let fixed = document.quoted || self.expand(&body);
            self.documents[document.number] = Some(Input { text: body, fixed });
        }
        self.at = self.at.min(self.text.len());
    }
}
