//! The words of a shell text: quotes, escapes, variables and substitutions.

use super::reader::{Reader, read};
use super::{MAX_DEPTH, Word};

/// A word as it was read, with what matters for its place in the command.
pub(super) struct Read {
    pub word: Word,
    /// Nothing in it was quoted, so it can be a reserved word or an assignment.
    pub bare: bool,
    /// The name before an unquoted `=`.
    pub variable: Option<String>,
    /// Another `=` begins its value, or stands behind a `:` in it: `a==ls`, `a=b:=ls`. When the word is an assignment, one of the shells puts the
    /// path of a program there.
    pub names_program: bool,
}

impl Reader<'_> {
    /// Reads the substitutions in a text that the shell expands. True when there is nothing to expand.
    pub(super) fn expand(&mut self, body: &str) -> bool {
        let text = std::mem::replace(&mut self.text, body.chars().collect());
        let at = std::mem::replace(&mut self.at, 0);
        let mut word = Word::fixed("");
        while let Some(character) = self.peek() {
            match character {
                '\\' => {
                    self.at += 2;
                    word.fixed = false;
                }
                '$' => self.dollar(&mut word, true),
                '`' => self.backquote(&mut word, false),
                _ => self.at += 1,
            }
        }
        self.text = text;
        self.at = at;
        word.fixed
    }

    /// One word, up to a blank or an operator.
    pub(super) fn word(&mut self) -> Read {
        let mut word = Word::fixed("");
        let (mut bare, mut variable) = (true, None);
        // Behind a `[` that is a sign each quoted letter can be one that it takes away: the `-` of `[a"-"z]`.
        let mut in_class = false;
        // A sign of a pattern without quotes, and a `$'` or `$"`, whose text only some shells read.
        let (mut has_sign, mut has_letters) = (false, false);
        let (mut value_at, mut names_program) = (None, false);
        while let Some(character) = self.peek() {
            let before = word.text.len();
            if matches!(character, '\\' | '\'' | '"') {
                word.masked |= in_class;
            }
            match character {
                ' ' | '\t' | '\n' | ';' | '&' | '|' | '(' | ')' => break,
                '\r' if self.next_is(1, '\n') => break,
                '<' | '>' if self.next_is(1, '(') => {
                    self.at += 2;
                    self.substitution(Self::inner_list);
                    word.text.push_str("$()");
                    word.fixed = false;
                }
                '<' | '>' => break,
                '\\' => {
                    self.at += 1;
                    match self.peek() {
                        None => self.doubt("it ends in the middle of a word"),
                        Some('\n') => self.at += 1,
                        Some(escaped) => {
                            word.text.push(escaped);
                            word.masked |= is_sign(escaped);
                            bare = false;
                            self.at += 1;
                        }
                    }
                }
                '\'' => {
                    bare = false;
                    self.single(&mut word);
                    word.masked |= word.text[before..].contains(is_sign);
                }
                '"' => {
                    bare = false;
                    self.double(&mut word);
                    word.masked |= word.text[before..].contains(is_sign);
                }
                '$' => {
                    word.masked |= self.next_is(1, '\'') || self.next_is(1, '"');
                    has_letters |= self.next_is(1, '\'') || self.next_is(1, '"');
                    self.dollar(&mut word, false);
                }
                '`' => self.backquote(&mut word, false),
                '{' if self.next_is(1, '}') => {
                    word.text.push_str("{}");
                    self.at += 2;
                }
                '*' | '?' | '[' | '{' | '}' => {
                    // One of the shells ends a group at any `}`.
                    word.fixed = false;
                    in_class |= character == '[';
                    has_sign |= !matches!(character, '{' | '}');
                    self.keep(&mut word, character);
                }
                '~' if word.text.is_empty() && bare => {
                    self.keep(&mut word, character);
                    let ends = [' ', '\t', '\n', '/', ';', '&', '|', '<', '>', ')'];
                    if self.peek().is_none_or(|next| ends.contains(&next)) {
                        word.home = true;
                    } else {
                        word.fixed = false;
                    }
                }
                // In a word like `a=~`, `a=b:~` or `""~` some shells put the home folder here, and others do not.
                '~' if word.text.is_empty() || word.text.ends_with(['=', ':']) => {
                    self.keep(&mut word, character);
                    word.fixed = false;
                }
                '=' => {
                    if word.text.is_empty() {
                        // One of the shells puts the path of a program here.
                        word.fixed = false;
                    }
                    names_program |= value_at
                        .is_some_and(|start| word.text.len() == start || word.text.ends_with(':'));
                    let name = word.text.trim_end_matches('+');
                    if bare && variable.is_none() && is_name(name) {
                        variable = Some(name.to_owned());
                        value_at = Some(word.text.len() + 1);
                    }
                    self.keep(&mut word, character);
                }
                found => {
                    if found.is_control() {
                        self.doubt("it has control characters");
                    }
                    self.keep(&mut word, found);
                }
            }
        }
        if has_sign && (has_letters || !bare && word.text.contains('[')) {
            // `["]"a]` is another pattern than `[]a]`, and the text of the word does not say which one it was.
            self.doubt("a quote stands in a pattern for files");
        }
        if bare && matches!(word.text.as_str(), "[" | "{" | "}") {
            word.fixed = word.text == "[" || self.is_command_place;
        }
        Read {
            word,
            bare,
            variable,
            names_program,
        }
    }

    fn keep(&mut self, word: &mut Word, character: char) {
        word.text.push(character);
        self.at += 1;
    }

    fn single(&mut self, word: &mut Word) {
        self.at += 1;
        while let Some(character) = self.peek() {
            self.at += 1;
            if character == '\'' {
                return;
            }
            if character == '\0' {
                self.doubt("it has control characters");
            }
            word.text.push(character);
        }
        self.doubt("a quote is not closed");
    }

    fn double(&mut self, word: &mut Word) {
        self.at += 1;
        while let Some(character) = self.peek() {
            match character {
                '"' => {
                    self.at += 1;
                    return;
                }
                '\\' => {
                    self.at += 1;
                    match self.peek() {
                        Some('\n') => self.at += 1,
                        Some(escaped @ ('$' | '`' | '"' | '\\')) => self.keep(word, escaped),
                        _ => word.text.push('\\'),
                    }
                }
                '$' => self.dollar(word, true),
                '`' => self.backquote(word, true),
                other => {
                    if other == '\0' {
                        self.doubt("it has control characters");
                    }
                    self.keep(word, other);
                }
            }
        }
        self.doubt("a quote is not closed");
    }

    /// Everything that begins with `$`.
    fn dollar(&mut self, word: &mut Word, quoted: bool) {
        self.at += 1;
        match self.peek() {
            Some('(') => {
                if self.next_is(1, '(') {
                    self.doubt("it calculates");
                }
                self.at += 1;
                self.substitution(Self::inner_list);
                word.text.push_str("$()");
            }
            Some('{') => {
                self.at += 1;
                self.braces(quoted);
                word.text.push_str("${}");
            }
            Some('\'') if !quoted => {
                self.at += 1;
                self.escaped_quote(word);
            }
            Some('"') if !quoted => self.double(word),
            Some('[') => {
                self.doubt("it calculates");
                word.text.push('$');
            }
            Some(first) if first.is_alphanumeric() || "_@*#?$!-".contains(first) => {
                word.text.push('$');
                self.keep(word, first);
                while first.is_alphabetic() || first == '_' {
                    match self.peek() {
                        Some(next) if next.is_alphanumeric() || next == '_' => {
                            self.keep(word, next)
                        }
                        _ => break,
                    }
                }
            }
            Some('\\') if self.next_is(1, '\n') => {
                // A shell takes the end of the line away first, and then the sign belongs to what follows.
                self.doubt("a line ends in the middle of a word");
                word.text.push('$');
            }
            next => {
                word.text.push('$');
                // A `$` before other signs means something in one of the shells.
                let plain = [
                    ' ', '\t', '\n', '"', ';', '&', '|', ')', '<', '>', '/', '.', ',', ':',
                ];
                if next.is_none_or(|next| plain.contains(&next)) {
                    return;
                }
            }
        }
        word.fixed = false;
    }

    /// The inside of `$'...'`, where a backslash can stand for any character. Not every shell knows this form, so the word
    /// is not fixed, but its text is what most of them would see.
    fn escaped_quote(&mut self, word: &mut Word) {
        while let Some(character) = self.peek() {
            self.at += 1;
            match character {
                '\'' => return,
                '\\' => {
                    let Some(kind) = self.peek() else { break };
                    self.at += 1;
                    let decoded = match kind {
                        'x' => self.number(16, 2),
                        'u' => self.number(16, 4),
                        'U' => self.number(16, 8),
                        '0'..='7' => {
                            self.at -= 1;
                            self.number(8, 3)
                        }
                        'n' | 't' | 'r' | 'f' | 'v' => Some(' '),
                        other => Some(other),
                    };
                    word.text.extend(decoded);
                }
                other => word.text.push(other),
            }
        }
        self.doubt("a quote is not closed");
    }

    /// The character with the number that stands here.
    fn number(&mut self, base: u32, longest: usize) -> Option<char> {
        let mut number = 0;
        for _ in 0..longest {
            let Some(digit) = self.peek().and_then(|found| found.to_digit(base)) else {
                break;
            };
            number = number * base + digit;
            self.at += 1;
        }
        char::from_u32(number)
    }

    /// The inside of `${...}`. It can hold quotes and substitutions. When it stands in quotes itself, shells do not agree about the
    /// quotes in it: for some a `'` is a letter there.
    fn braces(&mut self, quoted: bool) {
        self.depth += 1;
        let mut unused = Word::fixed("");
        while let Some(character) = self.peek() {
            match character {
                _ if self.depth > MAX_DEPTH => {
                    self.at = self.text.len();
                }
                '}' => {
                    self.at += 1;
                    self.depth -= 1;
                    return;
                }
                '\\' => self.at += 2,
                '\'' | '"' if quoted => {
                    self.doubt("a quote stands in an expansion that is quoted itself");
                    self.at += 1;
                }
                '\'' => self.single(&mut unused),
                '"' => self.double(&mut unused),
                '$' => self.dollar(&mut unused, quoted),
                '`' => self.backquote(&mut unused, quoted),
                _ => self.at += 1,
            }
        }
        self.depth -= 1;
        self.doubt("a bracket is not closed");
    }

    /// `` `...` ``: a backslash protects itself, the sign and `$`, and a quote when it stands in quotes.
    fn backquote(&mut self, word: &mut Word, quoted: bool) {
        self.substitution(|own| own.backquoted(quoted));
        word.text.push_str("$()");
        word.fixed = false;
    }

    fn backquoted(&mut self, quoted: bool) {
        self.at += 1;
        let mut inner = String::new();
        loop {
            match self.peek() {
                None => {
                    self.doubt("a substitution is not closed");
                    break;
                }
                Some('`') => {
                    self.at += 1;
                    break;
                }
                Some('\\') => {
                    self.at += 1;
                    match self.peek() {
                        Some(escaped @ ('\\' | '`' | '$')) => {
                            inner.push(escaped);
                            self.at += 1;
                        }
                        Some('"') if quoted => {
                            inner.push('"');
                            self.at += 1;
                        }
                        _ => inner.push('\\'),
                    }
                }
                Some(character) => {
                    inner.push(character);
                    self.at += 1;
                }
            }
        }
        read(&inner, self.folders.clone(), self.depth + 1, self.script);
    }
}

/// What a shell reads as a sign of a pattern when nothing protects it.
fn is_sign(letter: char) -> bool {
    matches!(letter, '*' | '?' | '[' | ']' | '\\')
}

fn is_name(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_')
        && text
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "_[]".contains(character))
}
