//! Reads one file with the grammar of its language. The tree is walked without recursion, and only down to a fixed depth: a hostile
//! file can be nested deeper than the stack is long.
//!
//! No node is ever asked for its parent or its neighbours: the library looks for them from the top each time, so a long list would take
//! as many steps as the square of its length. The walk knows them already (`Level`).

pub(crate) mod go;
pub(crate) mod python;
pub(crate) mod rust;
pub(crate) mod typescript;

use crate::facts::{Facts, GapKind, Import, Kind, Language, Symbol, Use, Via};
use std::collections::HashSet;
use std::ops::ControlFlow;
use std::time::{Duration, Instant};
use tree_sitter::{Node, ParseOptions, ParseState, Parser, Point, Tree};

/// Larger files are made by programs, as a rule.
pub(crate) const MOST_BYTES: usize = 1 << 20;
/// No code that a person wrote is nested so deep.
const MOST_DEPTH: usize = 400;
/// A file that takes longer is left out. An ordinary one takes some milliseconds.
const MOST_TIME: Duration = Duration::from_secs(5);
/// A name before a dot is kept up to this length. It is only compared with names.
const MOST_BEFORE: usize = 120;

struct Scope {
    depth: usize,
    symbol: u32,
}

/// The children of one node, as far as the walk has come.
struct Level<'a> {
    parent: Option<Node<'a>>,
    /// The neighbour right before the present node, and the one before that.
    before: [Option<Node<'a>>; 2],
    /// Rust: an attribute before the present node makes it a test.
    is_marked: bool,
    /// Rust: an attribute before the present node names the file of the module.
    placed_at: Option<&'a str>,
    /// Rust, inside of a macro: where the path `a::b.c` begins that leads to the present word.
    path_start: usize,
}

pub(crate) struct Reader<'a> {
    source: &'a str,
    path: &'a str,
    levels: Vec<Level<'a>>,
    /// The part that the present node plays in its parent.
    part: &'a str,
    scopes: Vec<Scope>,
    /// Go: the name by which the present method calls the value to which it belongs.
    own: &'a str,
    seen: HashSet<Use>,
    facts: Facts,
}

pub(crate) fn read(path: &str, language: Language, source: &str) -> Facts {
    read_within(MOST_TIME, path, language, source)
}

fn read_within(most: Duration, path: &str, language: Language, source: &str) -> Facts {
    let mut parser = Parser::new();
    let grammar = (language.rules().grammar)(path);
    // Nothing of such a file is known, so it may have any name: more than a mistake in the grammar, beside which the rest is read.
    let unread = || Facts {
        gaps: vec![(GapKind::Unreadable, 0)],
        ..Facts::default()
    };
    if parser.set_language(&grammar.into()).is_err() {
        return unread();
    }
    let begun = Instant::now();
    let mut goes_on = |_: &ParseState| {
        if begun.elapsed() < most {
            ControlFlow::Continue(())
        } else {
            ControlFlow::Break(())
        }
    };
    let options = ParseOptions::new().progress_callback(&mut goes_on);
    let mut rest = |at: usize, _: Point| source.as_bytes().get(at..).unwrap_or_default();
    let Some(tree) = parser.parse_with_options(&mut rest, None, Some(options)) else {
        return unread();
    };
    walk(&tree, path, language, source)
}

fn walk<'a>(tree: &'a Tree, path: &'a str, language: Language, source: &'a str) -> Facts {
    let enter = language.rules().enter;
    let mut reader = Reader {
        source,
        path,
        levels: vec![Level::below(None)],
        part: "",
        scopes: Vec::new(),
        own: "",
        seen: HashSet::new(),
        facts: Facts::default(),
    };
    let mut cursor = tree.walk();
    loop {
        let node = cursor.node();
        reader.part = cursor.field_name().unwrap_or_default();
        if node.is_error() || node.is_missing() {
            reader.gap(GapKind::Syntax, node);
        }
        let is_deep = reader.levels.len() > MOST_DEPTH;
        if is_deep && node.child_count() > 0 {
            reader.gap(GapKind::Syntax, node);
        }
        let goes_in = node.is_named() && enter(&mut reader, node);
        if goes_in && !is_deep && cursor.goto_first_child() {
            reader.levels.push(Level::below(Some(node)));
            continue;
        }
        loop {
            reader.leave();
            if let Some(level) = reader.levels.last_mut() {
                level.before = [Some(cursor.node()), level.before[0]];
            }
            if cursor.goto_next_sibling() {
                break;
            }
            if !cursor.goto_parent() {
                reader.facts.gaps.dedup();
                return reader.facts;
            }
            reader.levels.pop();
        }
    }
}

impl<'a> Level<'a> {
    const fn below(parent: Option<Node<'a>>) -> Self {
        Self {
            parent,
            before: [None, None],
            is_marked: false,
            placed_at: None,
            path_start: 0,
        }
    }
}

/// A name in a text: letters, digits and `_`, and no digit at the beginning.
fn is_word(text: &str) -> bool {
    !text.starts_with(|first: char| first.is_numeric())
        && !text.is_empty()
        && text.chars().all(|one| one.is_alphanumeric() || one == '_')
}

fn line_of(node: Node<'_>) -> u32 {
    u32::try_from(node.start_position().row + 1).unwrap_or(u32::MAX)
}

impl<'a> Reader<'a> {
    fn text(&self, node: Node<'_>) -> &'a str {
        self.source.get(node.byte_range()).unwrap_or_default()
    }

    fn field(&self, node: Node<'_>, name: &str) -> Option<&'a str> {
        node.child_by_field_name(name).map(|node| self.text(node))
    }

    /// A node around the present one. 0 is its parent.
    fn above(&self, steps: usize) -> Option<Node<'a>> {
        self.levels.iter().rev().nth(steps)?.parent
    }

    /// The kind of the node in which the present one stands.
    fn parent(&self) -> &'a str {
        self.above(0).map_or("", |parent| parent.kind())
    }

    /// True for the name in `name(…)`. Whoever sees the call has kept it.
    fn is_called(&self) -> bool {
        match self.parent() {
            "call" | "call_expression" | "generic_function" => self.part == "function",
            "new_expression" => self.part == "constructor",
            _ => false,
        }
    }

    fn local(&mut self, node: Node<'_>) {
        self.facts.locals.insert(self.text(node).to_owned());
    }

    /// The scopes that began at this node or below it have ended.
    fn leave(&mut self) {
        while self
            .scopes
            .last()
            .is_some_and(|scope| scope.depth >= self.levels.len())
        {
            self.scopes.pop();
        }
    }

    fn within(&self) -> Option<&Symbol> {
        let scope = self.scopes.last()?;
        self.facts.symbols.get(scope.symbol as usize)
    }

    /// The names of everything around the present node, with a dot between them in every language.
    fn container(&self) -> String {
        self.within().map_or_else(String::new, |symbol| {
            if symbol.container.is_empty() {
                symbol.name.clone()
            } else {
                format!("{}.{}", symbol.container, symbol.name)
            }
        })
    }

    /// Keeps a symbol and says where in the list it is. With `is_scope` everything below the node belongs to it.
    fn define(
        &mut self,
        node: Node<'_>,
        name: &str,
        kind: Kind,
        container: String,
        is_scope: bool,
    ) -> u32 {
        let last = u32::try_from(node.end_position().row + 1).unwrap_or(u32::MAX);
        let place = u32::try_from(self.facts.symbols.len()).unwrap_or(u32::MAX);
        self.facts.symbols.push(Symbol {
            name: name.to_owned(),
            kind,
            container,
            first_line: line_of(node),
            last_line: last,
            is_title: false,
        });
        if is_scope {
            self.scopes.push(Scope {
                depth: self.levels.len(),
                symbol: place,
            });
        }
        place
    }

    /// Keeps the use of a name. The same name twice in one function is one use.
    fn uses(&mut self, node: Node<'_>, name: &str, before: &str, is_call: bool) {
        self.uses_via(Via::Name, node, name, before, is_call);
    }

    fn uses_via(&mut self, via: Via, node: Node<'_>, name: &str, before: &str, is_call: bool) {
        if name.is_empty() {
            return;
        }
        let before = before.trim();
        let mut one = Use {
            from: self.scopes.last().map(|scope| scope.symbol),
            name: name.to_owned(),
            before: if before.len() > MOST_BEFORE {
                "?".to_owned()
            } else {
                before.to_owned()
            },
            via,
            line: 0,
            is_call,
        };
        if self.seen.insert(one.clone()) {
            one.line = line_of(node);
            self.facts.uses.push(one);
        }
    }

    /// Keeps what a type is made from, by its last name.
    fn base(&mut self, own: u32, base: Node<'_>) {
        let text = self.text(base);
        let bare = text.split(['<', '[', '(']).next().unwrap_or(text);
        let name = bare.rsplit(['.', ':']).next().unwrap_or(bare).trim();
        if is_word(name) {
            self.facts.bases.push((own, name.to_owned()));
        }
    }

    fn import(&mut self, local: &str, name: &str, module: &str) {
        self.facts.imports.push(Import {
            local: local.to_owned(),
            name: name.to_owned(),
            module: module.to_owned(),
        });
    }

    fn gap(&mut self, kind: GapKind, node: Node<'_>) {
        self.facts.gaps.push((kind, line_of(node)));
    }
}

#[cfg(test)]
mod tests {
    use super::{MOST_TIME, read_within};
    use crate::facts::{GapKind, Language};
    use std::time::Duration;

    #[test]
    fn a_file_that_takes_too_long_is_unreadable_and_not_only_wrong_at_one_place() {
        let source = "def helper():\n    return [1, 2, 3]\n\n".repeat(2_000);
        let whole = read_within(MOST_TIME, "a.py", Language::Python, &source);
        assert!(whole.gaps.is_empty() && !whole.symbols.is_empty());
        let none = read_within(Duration::ZERO, "a.py", Language::Python, &source);
        assert_eq!(none.gaps, [(GapKind::Unreadable, 0)]);
        assert!(none.symbols.is_empty());
    }
}
