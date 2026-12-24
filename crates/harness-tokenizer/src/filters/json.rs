//! JSON keeps its shape: long lists and large objects show their first parts and those that say what is wrong, and long texts lose
//! their middle. Numbers and names are copied as they were written, never read and written again.

use super::letters::shortened;
use super::signs::{Level, level};
use super::{Filtered, Format, LeftOut};
use serde::de::IgnoredAny;
use std::fmt::Write as _;

/// The tree of a larger text could take more memory than the process has.
const MOST_BYTES: usize = 16 << 20;
/// Deeper trees are cut like any other text.
const DEEPEST: usize = 100;
/// A list or an object of up to so many bytes stands in one line.
const ONE_LINE: usize = 100;
/// How much is shown, from much to little: elements of one list, members of one object, bytes of one text.
const STEPS: [(usize, usize, usize); 10] = [
    (100, 200, 1_000),
    (50, 100, 500),
    (20, 60, 300),
    (10, 40, 200),
    (6, 30, 150),
    (4, 20, 120),
    (3, 15, 80),
    (3, 10, 60),
    (2, 6, 50),
    (1, 4, 40),
];

enum Node<'a> {
    /// A number, a word or a text with its quotes, as it stands there.
    Leaf(&'a str),
    List(Vec<Item<'a>>),
    Object(Vec<(&'a str, Item<'a>)>),
}

struct Item<'a> {
    node: Node<'a>,
    /// It speaks of an error, by its name or by something in it.
    is_trouble: bool,
}

/// A text that is JSON, read once for every room.
pub(super) struct Tree<'a> {
    text: &'a str,
    root: Item<'a>,
    all: u64,
}

pub(super) fn tree(text: &str) -> Option<Tree<'_>> {
    let text = text.trim();
    if text.len() > MOST_BYTES || !text.starts_with(['{', '[']) {
        return None;
    }
    // The reader below trusts its text, so the text is checked before.
    serde_json::from_str::<IgnoredAny>(text).ok()?;
    let mut reader = Reader {
        text,
        at: 0,
        all: 0,
    };
    let root = reader.item(0)?;
    let all = reader.all;
    Some(Tree { text, root, all })
}

impl Tree<'_> {
    /// Nothing, when not even the least of it fits.
    pub(super) fn packed(&self, room: usize) -> Option<Filtered> {
        let all = self.all;
        STEPS.iter().find_map(|(list, object, letters)| {
            let mut page = Page {
                out: String::new(),
                room,
                list: *list,
                object: *object,
                letters: *letters,
                shown: 0,
            };
            page.item(&self.root, 0).then(|| Filtered {
                format: Format::Json,
                // With other spaces it is not the text that somebody looks for in a file.
                is_whole: page.out == self.text,
                lines: all,
                shown: page.shown,
                left_out: if page.shown == all {
                    Vec::new()
                } else {
                    vec![LeftOut {
                        what: "elements".to_owned(),
                        count: all - page.shown,
                    }]
                },
                text: page.out,
            })
        })
    }
}

/// Reads a text that is known to be JSON.
struct Reader<'a> {
    text: &'a str,
    at: usize,
    all: u64,
}

impl<'a> Reader<'a> {
    fn peek(&mut self) -> Option<u8> {
        let bytes = self.text.as_bytes();
        while bytes.get(self.at).is_some_and(u8::is_ascii_whitespace) {
            self.at += 1;
        }
        bytes.get(self.at).copied()
    }

    fn item(&mut self, depth: usize) -> Option<Item<'a>> {
        if depth > DEEPEST {
            return None;
        }
        match self.peek()? {
            b'[' => {
                let mut items = Vec::new();
                self.each(b']', |reader| {
                    items.push(reader.item(depth + 1)?);
                    Some(())
                })?;
                let is_trouble = items.iter().any(|item| item.is_trouble);
                let node = Node::List(items);
                Some(Item { node, is_trouble })
            }
            b'{' => {
                let mut members = Vec::new();
                let mut is_trouble = false;
                self.each(b'}', |reader| {
                    reader.peek()?;
                    let name = reader.string()?;
                    reader.peek().filter(|sign| *sign == b':')?;
                    reader.at += 1;
                    let mut item = reader.item(depth + 1)?;
                    item.is_trouble = item.is_trouble || speaks_of_trouble(name, &item.node);
                    is_trouble = is_trouble || item.is_trouble;
                    members.push((name, item));
                    Some(())
                })?;
                let node = Node::Object(members);
                Some(Item { node, is_trouble })
            }
            sign => {
                let leaf = if sign == b'"' {
                    self.string()?
                } else {
                    self.word()
                };
                let node = Node::Leaf(leaf);
                let is_trouble = sign == b'"' && level(leaf) == Level::Error;
                Some(Item { node, is_trouble })
            }
        }
    }

    fn each(&mut self, end: u8, mut one: impl FnMut(&mut Self) -> Option<()>) -> Option<()> {
        self.at += 1;
        while self.peek()? != end {
            one(self)?;
            self.all += 1;
            if self.peek()? == b',' {
                self.at += 1;
            }
        }
        self.at += 1;
        Some(())
    }

    fn string(&mut self) -> Option<&'a str> {
        let start = self.at;
        let bytes = self.text.as_bytes();
        self.at += 1;
        while *bytes.get(self.at)? != b'"' {
            self.at += if bytes[self.at] == b'\\' { 2 } else { 1 };
        }
        self.at += 1;
        self.text.get(start..self.at)
    }

    fn word(&mut self) -> &'a str {
        let rest = &self.text[self.at..];
        let is_end = |sign: char| matches!(sign, ',' | ']' | '}') || sign.is_ascii_whitespace();
        let word = &rest[..rest.find(is_end).unwrap_or(rest.len())];
        // A word is never empty in a text that is JSON. One more byte keeps the reader moving in any case.
        self.at += word.len().max(1);
        word
    }
}

/// `"errorCount": 2`, `"status": "failed"`, `"messages": [...]`: a member that says that something is wrong.
fn speaks_of_trouble(name: &str, node: &Node<'_>) -> bool {
    let name = name.trim_matches('"').to_ascii_lowercase();
    let is_empty = match node {
        Node::Leaf(leaf) => matches!(*leaf, "null" | "false" | "0" | "\"\"" | "\"0\""),
        Node::List(items) => items.is_empty(),
        Node::Object(members) => members.is_empty(),
    };
    if is_empty {
        return false;
    }
    let says = ["error", "exception", "fail", "stderr", "stack"];
    if says.iter().any(|word| name.starts_with(word)) {
        return true;
    }
    let is_state = [
        "status",
        "state",
        "level",
        "outcome",
        "result",
        "conclusion",
        "severity",
    ];
    let Node::Leaf(leaf) = node else {
        return false;
    };
    let value = leaf.trim_matches('"').to_ascii_lowercase();
    let bad = [
        "error",
        "fail",
        "failed",
        "failure",
        "fatal",
        "critical",
        "broken",
        "timed_out",
    ];
    is_state.contains(&name.as_str()) && bad.contains(&value.as_str())
}

/// The answer as it grows. Each method says whether it still fits.
struct Page {
    out: String,
    room: usize,
    list: usize,
    object: usize,
    letters: usize,
    shown: u64,
}

impl Page {
    fn item(&mut self, item: &Item<'_>, depth: usize) -> bool {
        match &item.node {
            Node::Leaf(leaf) => {
                self.leaf(leaf);
                self.fits()
            }
            Node::List(items) => {
                let chosen = chosen(items, self.list, |item| item.is_trouble);
                self.group(('[', ']'), depth, items.len(), &chosen, |page, at| {
                    page.item(&items[at], depth + 1)
                })
            }
            Node::Object(members) => {
                let chosen = chosen(members, self.object, |(_, item)| item.is_trouble);
                self.group(('{', '}'), depth, members.len(), &chosen, |page, at| {
                    let (name, item) = &members[at];
                    page.leaf(name);
                    page.out.push_str(": ");
                    page.item(item, depth + 1)
                })
            }
        }
    }

    fn fits(&self) -> bool {
        self.out.len() <= self.room
    }

    fn leaf(&mut self, leaf: &str) {
        match shortened(leaf, self.letters) {
            Some(short) => self.out.push_str(&short),
            None => self.out.push_str(leaf),
        }
    }

    /// The parts of a list or an object: in one line when they are short, otherwise each in its own line.
    fn group(
        &mut self,
        (open, close): (char, char),
        depth: usize,
        all: usize,
        chosen: &[usize],
        mut one: impl FnMut(&mut Self, usize) -> bool,
    ) -> bool {
        self.out.push(open);
        let start = self.out.len();
        let mut breaks = Vec::with_capacity(chosen.len() + 1);
        let mut next = 0;
        let ends = chosen.iter().copied().chain(std::iter::once(all));
        for (nth, at) in ends.enumerate() {
            if at > next {
                breaks.push(self.out.len());
                let _ = write!(self.out, "[{} more]", at - next);
                if at < all {
                    self.out.push(',');
                }
            }
            if nth == chosen.len() {
                break;
            }
            breaks.push(self.out.len());
            self.shown += 1;
            if !one(self, at) {
                return false;
            }
            if at + 1 < all {
                self.out.push(',');
            }
            next = at + 1;
        }
        let is_short = self.out.len() - start <= ONE_LINE && !self.out[start..].contains('\n');
        self.space(start, &breaks, (!is_short).then_some(depth + 1));
        if !is_short {
            self.out.push('\n');
            self.out.extend(std::iter::repeat_n(' ', depth));
        }
        self.out.push(close);
        self.fits()
    }

    /// Puts a space, or a new line with `indent` spaces, before every part.
    fn space(&mut self, start: usize, breaks: &[usize], indent: Option<usize>) {
        let parts = self.out.split_off(start);
        let ends = breaks
            .iter()
            .skip(1)
            .copied()
            .chain(std::iter::once(start + parts.len()));
        for (nth, (from, to)) in breaks.iter().zip(ends).enumerate() {
            match indent {
                Some(size) => {
                    self.out.push('\n');
                    self.out.extend(std::iter::repeat_n(' ', size));
                }
                None if nth > 0 => self.out.push(' '),
                None => {}
            }
            self.out.push_str(&parts[from - start..to - start]);
        }
    }
}

/// Up to `most` places of a list or an object, in their order: the first one, then those that speak of trouble, then the next
/// ones.
fn chosen<Part>(items: &[Part], most: usize, is_trouble: impl Fn(&Part) -> bool) -> Vec<usize> {
    if items.len() <= most {
        return (0..items.len()).collect();
    }
    let trouble = (1..items.len()).filter(|at| is_trouble(&items[*at]));
    let mut places: Vec<usize> = std::iter::once(0).chain(trouble).take(most).collect();
    let mut next = 1;
    while places.len() < most {
        if !is_trouble(&items[next]) {
            places.push(next);
        }
        next += 1;
    }
    places.sort_unstable();
    places
}
